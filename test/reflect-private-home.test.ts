import { afterEach, describe, expect, it } from "bun:test";
import fs from "node:fs/promises";
import path from "node:path";
import yaml from "yaml";

import { assertIsolatedReflectStorage, loadConfig } from "../src/config.js";
import { reflectCommand } from "../src/commands/reflect.js";
import { createEmptyPlaybook } from "../src/playbook.js";
import { withTempCassHome } from "./helpers/temp.js";

describe("CASS private native reflection storage boundary", () => {
  const previous = { ...process.env };
  afterEach(() => {
    for (const k of Object.keys(process.env)) {
      if (!(k in previous)) delete process.env[k];
    }
    Object.assign(process.env, previous);
  });

  it("rejects copied absolute historical paths before native reflect can write", async () => {
    await withTempCassHome(async (env) => {
      const historical = path.join(env.home, "historical-bank");
      await fs.mkdir(path.join(historical, "diary"), { recursive: true });
      const oldBook = path.join(historical, "playbook.yaml");
      const bytes = yaml.stringify(createEmptyPlaybook("historical"));
      await fs.writeFile(oldBook, bytes);
      await fs.writeFile(env.configPath, JSON.stringify({
        playbookPath: oldBook,
        diaryDir: path.join(historical, "diary"),
        validationEnabled: false,
      }));
      process.env.CASS_MEMORY_HOME = env.cassMemoryDir;
      const cfg = await loadConfig({}, { cwd: env.home });
      await expect(assertIsolatedReflectStorage(cfg)).rejects.toThrow(/CASS_MEMORY_HOME/);
      await expect(
        reflectCommand({ session: path.join(env.home, "original-session.jsonl"), json: true }),
      ).rejects.toThrow(/CASS_MEMORY_HOME/);
      expect(await fs.readFile(oldBook, "utf-8")).toBe(bytes);
    });
  });

  it("rejects a copied diary path outside the isolated bank", async () => {
    await withTempCassHome(async (env) => {
      await fs.writeFile(env.configPath, JSON.stringify({
        playbookPath: env.playbookPath,
        diaryDir: path.join(env.home, "historical-bank", "diary"),
      }));
      process.env.CASS_MEMORY_HOME = env.cassMemoryDir;
      const cfg = await loadConfig({}, { cwd: env.home });
      await expect(assertIsolatedReflectStorage(cfg)).rejects.toThrow(/diaryDir/);
    });
  });

  it("rejects an old reflection owner left inside a copied local playbook", async () => {
    await withTempCassHome(async (env) => {
      const book = createEmptyPlaybook("trial");
      const copied = { ...book, metadata: {
        ...book.metadata,
        reflectionCommit: {
          owner: path.join(env.home, "historical-bank", "playbook.yaml"),
          id: "owned-by-old-bank",
        },
      } };
      await fs.writeFile(env.playbookPath, yaml.stringify(copied));
      await fs.writeFile(env.configPath, JSON.stringify({
        playbookPath: env.playbookPath, diaryDir: env.diaryDir,
      }));
      process.env.CASS_MEMORY_HOME = env.cassMemoryDir;
      await expect(assertIsolatedReflectStorage(await loadConfig({}, { cwd: env.home })))
        .rejects.toThrow(/reflectionCommit.owner/);
    });
  });

  it("accepts a copied bank whose configured files and owner stay private", async () => {
    await withTempCassHome(async (env) => {
      const book = createEmptyPlaybook("trial");
      const copied = { ...book, metadata: {
        ...book.metadata,
        reflectionCommit: {
          owner: env.playbookPath,
          id: "private-owner",
        },
      } };
      await fs.writeFile(env.playbookPath, yaml.stringify(copied));
      await fs.writeFile(env.configPath, JSON.stringify({
        playbookPath: env.playbookPath, diaryDir: env.diaryDir,
      }));
      process.env.CASS_MEMORY_HOME = env.cassMemoryDir;
      await expect(assertIsolatedReflectStorage(await loadConfig({}, { cwd: env.home })))
        .resolves.toBeUndefined();
    });
  });
});
