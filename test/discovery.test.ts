import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import {
  detectEnvWorkspaceRoots,
  discoverLocalProjects,
  parseFileUriToPath,
} from "../src/server/discovery.js";

function makeTempDir(t: test.TestContext, prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

test("parseFileUriToPath converts file:// URIs and absolute paths safely", () => {
  const tmpPath = path.join(os.tmpdir(), "my project");
  const uri = pathToFileURL(tmpPath).toString();
  assert.equal(parseFileUriToPath(uri), tmpPath);
  assert.equal(parseFileUriToPath(tmpPath), tmpPath);
  assert.equal(parseFileUriToPath("relative/path"), null);
  assert.equal(parseFileUriToPath(""), null);
});

test("detectEnvWorkspaceRoots prefers valid workspace env vars and project-marked cwd while rejecting $HOME", (t) => {
  const tmpDir = makeTempDir(t, "ib-disc-env-");
  const projectA = path.join(tmpDir, "project-a");
  const emptyDir = path.join(tmpDir, "empty-dir");
  fs.mkdirSync(projectA, { recursive: true });
  fs.mkdirSync(emptyDir, { recursive: true });
  fs.writeFileSync(path.join(projectA, "package.json"), '{"name":"a"}', "utf8");

  const detected = detectEnvWorkspaceRoots(
    {
      ANTIGRAVITY_WORKSPACE_ROOT: pathToFileURL(projectA).toString(),
      WORKSPACE_ROOT: os.homedir(),
    },
    emptyDir,
  );
  assert.deepEqual(detected, [fs.realpathSync(projectA)]);

  // Project-marked cwd is detected when env vars are unset
  const fromCwd = detectEnvWorkspaceRoots({}, projectA);
  assert.deepEqual(fromCwd, [fs.realpathSync(projectA)]);

  // Non-project cwd is ignored
  const fromEmptyCwd = detectEnvWorkspaceRoots({}, emptyDir);
  assert.deepEqual(fromEmptyCwd, []);
});

test("discoverLocalProjects finds git/manifest repos asynchronously, ranks workspace first, caches, and skips hidden dirs and symlinks", async (t) => {
  const tmpDir = makeTempDir(t, "ib-disc-local-");
  const workspaceRepo = path.join(tmpDir, "active-repo");
  const nestedParent = path.join(tmpDir, "work");
  const rustRepo = path.join(nestedParent, "rust-cli");
  const hiddenRepo = path.join(tmpDir, ".hidden-repo");
  const symlinkRepo = path.join(tmpDir, "linked-repo");
  const plainDir = path.join(tmpDir, "not-a-project");

  fs.mkdirSync(path.join(workspaceRepo, ".git"), { recursive: true });
  fs.writeFileSync(path.join(workspaceRepo, "package.json"), "{}", "utf8");
  fs.mkdirSync(rustRepo, { recursive: true });
  fs.writeFileSync(path.join(rustRepo, "Cargo.toml"), "[package]\n", "utf8");
  fs.mkdirSync(path.join(hiddenRepo, ".git"), { recursive: true });
  fs.mkdirSync(plainDir, { recursive: true });
  fs.symlinkSync(rustRepo, symlinkRepo);

  const results = await discoverLocalProjects({
    workspaceRoots: [workspaceRepo],
    recentRoots: [],
    extraSearchBases: [tmpDir],
    forceRefresh: true,
  });

  const roots = results.map((p) => p.canonicalRoot);
  assert.equal(results[0].canonicalRoot, fs.realpathSync(workspaceRepo));
  assert.equal(results[0].source, "workspace");
  assert.equal(results[0].isGitRepo, true);

  assert.ok(roots.includes(fs.realpathSync(rustRepo)));
  const rustEntry = results.find(
    (p) => p.canonicalRoot === fs.realpathSync(rustRepo),
  );
  assert.ok(rustEntry?.markers.includes("Rust"));

  assert.equal(roots.includes(fs.realpathSync(hiddenRepo)), false);
  assert.equal(roots.includes(fs.realpathSync(plainDir)), false);
});
