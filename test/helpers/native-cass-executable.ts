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
  const fixture: Fixture = JSON.parse(readFileSync(process.execPath + ".json", "utf8"));
  const subcommand = process.argv[1] ?? "";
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
