import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { expandPath, warn } from "./utils.js";

/** Maximum age in milliseconds for a lock file before it's considered stale */
const STALE_LOCK_THRESHOLD_MS = 30_000; // 30 seconds

/**
 * Global set of currently held lock paths.
 * Used for cleanup during graceful shutdown.
 */
const activeLocks = new Map<string, { owner: string; pid: string }>();

/**
 * Get a copy of currently active lock paths.
 * Useful for debugging and shutdown cleanup.
 */
export function getActiveLocks(): string[] {
  return [...activeLocks.keys()];
}

/**
 * Release all currently held locks.
 * Called during graceful shutdown to prevent orphaned locks.
 * @returns Number of locks released
 */
export async function releaseAllLocks(): Promise<number> {
  let released = 0;
  for (const [lockPath, meta] of activeLocks) {
    try {
      // The UUID is the lock generation. A PID can be reused and is not an
      // ownership fence: if the UUID differs or is missing, leave the lock.
      if (await safeRemoveLockDir(lockPath, { expectedOwner: meta.owner })) released++;
    } catch {
      // Best effort - continue with other locks
    }
  }
  activeLocks.clear();
  return released;
}

function looksLikeLockDirPath(lockPath: string): boolean {
  return lockPath.endsWith(".lock.d");
}

async function safeRemoveLockDir(
  lockPath: string,
  options: { expectedOwner?: string; expectedPid?: string } = {},
): Promise<boolean> {
  if (!looksLikeLockDirPath(lockPath)) {
    warn(`[lock] Refusing to remove non-lock dir: ${lockPath}`);
    return false;
  }

  try {
    const stat = await fs.lstat(lockPath);
    if (!stat.isDirectory()) return false;
  } catch {
    return false;
  }

  if (options.expectedOwner) {
    try {
      const owner = await fs.readFile(`${lockPath}/owner`, "utf-8");
      if (owner.trim() !== options.expectedOwner) {
        warn(`[lock] Lock owner mismatch, not deleting: ${lockPath}`);
        return false;
      }
    } catch {
      return false;
    }
  }

  if (options.expectedPid) {
    try {
      const pid = await fs.readFile(`${lockPath}/pid`, "utf-8");
      if (pid.trim() !== options.expectedPid) {
        warn(`[lock] Lock PID mismatch, not deleting: ${lockPath}`);
        return false;
      }
    } catch {
      return false;
    }
  }

  try {
    await fs.rm(lockPath, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * Check if a lock dir is stale (older than threshold).
 */
async function isLockStale(
  lockPath: string,
  thresholdMs = STALE_LOCK_THRESHOLD_MS,
): Promise<boolean> {
  try {
    const stat = await fs.stat(lockPath);
    const ageMs = Date.now() - stat.mtimeMs;
    return ageMs > thresholdMs;
  } catch {
    return false;
  }
}

/**
 * Reclamation requires the exact recorded owner generation as well as a
 * well-formed PID. The directory age and parseInt(prefix) are not ownership.
 * A missing/corrupt owner marker is an unresolved lock, not a dead worker.
 */
async function readReclaimIdentity(lockPath: string): Promise<
  { pidText: string; pid: number; owner: string } | null
> {
  try {
    const pidText = (await fs.readFile(`${lockPath}/pid`, "utf-8")).trim();
    if (!/^[1-9]\d*$/.test(pidText)) return null;
    const pid = Number(pidText);
    if (!Number.isSafeInteger(pid)) return null;
    const owner = (await fs.readFile(`${lockPath}/owner`, "utf-8")).trim();
    if (!owner) return null;
    return { pidText, pid, owner };
  } catch {
    return null;
  }
}

/** Try to clean up a proven-stale lock; unknown provenance blocks recovery. */
async function tryRemoveStaleLock(
  lockPath: string,
  thresholdMs = STALE_LOCK_THRESHOLD_MS,
): Promise<boolean> {
  if (!(await isLockStale(lockPath, thresholdMs))) return false;
  if (activeLocks.has(lockPath)) return false;
  const identity = await readReclaimIdentity(lockPath);
  if (!identity) {
    warn(`[lock] Stale lock PID/owner is unverified; preserving: ${lockPath}`);
    return false;
  }
  if (pidIsRunning(identity.pid)) return false;
  if (await safeRemoveLockDir(lockPath, {
    expectedPid: identity.pidText,
    expectedOwner: identity.owner,
  })) {
    warn(`[lock] Removed stale lock: ${lockPath}`);
    return true;
  }
  return false;
}

function pidIsRunning(pid: number): boolean {
  if (!Number.isFinite(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: any) {
    // Only ESRCH proves absence. EPERM, EACCES and unknown platform errors
    // mean the process may still own the lock: refuse unsafe reclamation.
    return err?.code !== "ESRCH";
  }
}

/**
 * Try to clean up an abandoned lock dir using its pid file.
 * This is important when a process exits abruptly (e.g. process.exit inside a locked operation),
 * leaving a fresh-but-orphaned lock that would otherwise block for the stale threshold duration.
 */
async function tryRemoveAbandonedLock(lockPath: string): Promise<boolean> {
  const identity = await readReclaimIdentity(lockPath);
  if (!identity || pidIsRunning(identity.pid)) return false;
  if (!(await safeRemoveLockDir(lockPath, {
    expectedPid: identity.pidText,
    expectedOwner: identity.owner,
  }))) return false;
  warn(`[lock] Removed abandoned lock (dead PID ${identity.pid}): ${lockPath}`);
  return true;
}

/**
 * Robust file lock mechanism using atomic mkdir.
 * Uses a .lock directory next to the target file.
 */
export async function withLock<T>(
  targetPath: string,
  operation: () => Promise<T>,
  options: { retries?: number; delay?: number; staleLockThresholdMs?: number; signal?: AbortSignal } = {},
): Promise<T> {
  const maxRetries = options.retries ?? 20;
  const retryDelay = options.delay ?? 100;
  const staleThreshold = options.staleLockThresholdMs ?? STALE_LOCK_THRESHOLD_MS;
  const expandedTargetPath = typeof targetPath === "string" ? expandPath(targetPath) : "";
  if (!expandedTargetPath) {
    throw new Error("withLock targetPath must be a non-empty path");
  }
  // Use .lock.d to clearly indicate directory
  const lockPath = `${expandedTargetPath}.lock.d`;
  const pid = process.pid.toString();
  const owner = crypto.randomUUID();
  // A distinct owner generation observed during the same admission attempt
  // is a possible takeover, even when its PID was reused or is unverifiable.
  // This attempt may wait for ordinary release but must not reclaim generation B.
  let observedOwner: string | undefined;

  for (let i = 0; i < maxRetries; i++) {
    // Cancellation only governs admission. Once operation() starts, its real
    // promise owns the lock until it settles, even if its caller stops waiting.
    options.signal?.throwIfAborted();
    // Acquire lock dir (mkdir is atomic)
    try {
      await fs.mkdir(lockPath);
    } catch (err: any) {
      if (err?.code === "EEXIST") {
        const current = await readReclaimIdentity(lockPath);
        if (current) {
          if (observedOwner && observedOwner !== current.owner) {
            warn(`[lock] Owner generation changed while waiting; refusing reclaim: ${lockPath}`);
            await waitForRetry(retryDelay, options.signal);
            continue;
          }
          observedOwner = current.owner;
        }
        if (await tryRemoveAbandonedLock(lockPath)) {
          continue;
        }
        if (await tryRemoveStaleLock(lockPath, staleThreshold)) {
          continue;
        }
        await waitForRetry(retryDelay, options.signal);
        continue;
      }
      if (err?.code === "ENOENT") {
        // Parent path missing; create with platform-safe dirname
        const dir = path.dirname(lockPath);
        await fs.mkdir(dir, { recursive: true });
        continue;
      }
      throw err;
    }

    // Track this lock for graceful shutdown cleanup
    activeLocks.set(lockPath, { owner, pid });

    // Refuse to run under a lock that cannot prove its owner generation.
    // Missing PID/owner metadata used to be silently accepted, leaving a
    // live directory vulnerable to later unqualified cleanup.
    try {
      await fs.writeFile(`${lockPath}/pid`, pid);
      await fs.writeFile(`${lockPath}/owner`, owner);
    } catch (err) {
      activeLocks.delete(lockPath);
      await fs.rm(lockPath, { recursive: true, force: true }).catch(() => {});
      throw err;
    }

    // Start heartbeat to keep lock fresh during long operations
    const heartbeat = setInterval(async () => {
      try {
        const now = new Date();
        await fs.utimes(lockPath, now, now);
      } catch (err: any) {
        if (err?.code === "ENOENT") {
          warn(`[lock] Heartbeat failed: Lock directory ${lockPath} disappeared (stolen/deleted?)`);
        }
      }
    }, 10000); // 10 seconds < 30s threshold
    if (typeof (heartbeat as any).unref === "function") {
      (heartbeat as any).unref();
    }

    try {
      // Abort may have arrived while mkdir/metadata writes were in flight.
      // Release our newly acquired lock without starting cancelled work.
      options.signal?.throwIfAborted();
      return await operation();
    } finally {
      clearInterval(heartbeat);

      // Remove from tracking before releasing
      activeLocks.delete(lockPath);

      // Refuse to remove an independently acquired generation, even when
      // it reports the same PID as this lock. Only the original UUID qualifies.
      if (!(await safeRemoveLockDir(lockPath, { expectedOwner: owner }))) {
        warn(`[lock] Could not verify lock ownership; leaving lock dir: ${lockPath}`);
      }
    }
  }

  throw new Error(`Could not acquire lock for ${targetPath} after ${maxRetries} retries.`);
}

async function waitForRetry(delay: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, delay);
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();
  });
}
