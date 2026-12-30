import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { afterAll, expect } from "vitest";
import { cleanupTestDatabaseDirectory } from "../server/test-utils/test-database-path.js";
import { cleanupGitFixtureTemplates } from "./git-fixture.js";
import { applyIsolatedTestHomeToProcessEnv } from "./isolated-daemon-env.mjs";

function isRealOrLocalE2ETest(): boolean {
  const testPath = expect.getState().testPath;
  return typeof testPath === "string" && /\.(?:real|local)\.e2e\.test\.tsx?$/u.test(testPath);
}

let isolatedHome: string | null = null;
let restoreIsolatedEnv: (() => void) | null = null;

if (isRealOrLocalE2ETest()) {
  // Load package-local .env.test first for integration/E2E credentials, then repo-root .env fallback.
  const serverRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  dotenv.config({ path: path.resolve(serverRoot, ".env.test"), override: true });
  dotenv.config({ path: path.resolve(serverRoot, "../.env") });
} else {
  isolatedHome = mkdtempSync(path.join(tmpdir(), "paseo-server-test-home-"));
  restoreIsolatedEnv = applyIsolatedTestHomeToProcessEnv(isolatedHome);
}

// Daemon startup installs the bundled orchestration skills under the user's home
// (~/.claude/skills, ~/.codex/skills, ~/.agents/skills). Tests that boot a daemon with a
// hand-built config do not all name `skillsHome`, and the ones that forget would write into the
// developer's own home. Anchoring it here covers every test in the project at once.
// `??=`: an explicitly exported value (a debugging run, a CI sandbox) wins over the default.
process.env.PASEO_SKILLS_HOME ??= mkdtempSync(path.join(tmpdir(), "paseo-skills-home-"));

process.env.PASEO_SUPERVISED = "0";
process.env.GIT_TERMINAL_PROMPT = "0";
process.env.GIT_SSH_COMMAND = "ssh -oBatchMode=yes";
process.env.SSH_ASKPASS = "/usr/bin/false";
process.env.SSH_ASKPASS_REQUIRE = "force";
process.env.DISPLAY = process.env.DISPLAY ?? "1";

afterAll(async () => {
  const homeToRemove = isolatedHome;
  isolatedHome = null;
  restoreIsolatedEnv?.();
  restoreIsolatedEnv = null;
  await Promise.all([
    cleanupGitFixtureTemplates(),
    cleanupTestDatabaseDirectory(),
    homeToRemove
      ? rm(homeToRemove, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      : Promise.resolve(),
  ]);
});
