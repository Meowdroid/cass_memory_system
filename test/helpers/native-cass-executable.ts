/**
 * Windows-only test fixture compiled to a real .exe by Bun.
 * Node child_process.execFile cannot execute POSIX sh scripts or cmd files.
 * The per-case sibling JSON file contains only synthetic fixture results.
 */
import { readFileSync } from "node:fs";

interface Fixture {
  exitCode: number;
  healthExit: number;
  indexExit: number;
  outputs: Record<string, string>;
}

try {
  const fixturePath = process.env.CASS_TEST_FIXTURE_PATH || process.execPath + ".json";
  const fixture: Fixture = JSON.parse(readFileSync(fixturePath, "utf8"));
  // Bun --compile preserves its executable entrypoint at argv[1] on some
  // Windows runtimes; find the first supported CASS subcommand after argv[0].
  const allowed = new Set(["--version", "health", "index", "search", "export", "expand", "timeline"]);
  const subcommand = process.argv.slice(1).find(arg => allowed.has(arg)) ?? "";
  if (subcommand === "--version") process.exit(0);
  if (subcommand === "health") process.exit(fixture.healthExit);
  if (subcommand === "index") process.exit(fixture.indexExit);
  const output = fixture.outputs[subcommand] ?? "[]";
  if (output) process.stdout.write(String(output) + "\n");
  process.exit(fixture.exitCode);
} catch (error) {
  process.stderr.write(String(error) + "\n");
  process.exit(9);
}
