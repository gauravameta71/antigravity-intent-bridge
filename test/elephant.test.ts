import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  WatcherManager,
  buildFileFingerprintMap,
  computeDelta,
  scanElephantBrief,
} from "../src/server/elephant.js";
import { filterDiffHunks, readGitSnapshot } from "../src/server/git.js";
import { Store, computeProjectId } from "../src/server/storage.js";
import type { PromptSnapshot } from "../src/shared/types.js";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, "utf8");
}

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function initGitRepo(repoDir: string): void {
  fs.mkdirSync(repoDir, { recursive: true });
  git(repoDir, ["init", "-b", "main"]);
  git(repoDir, ["config", "user.name", "Test User"]);
  git(repoDir, ["config", "user.email", "test@example.com"]);
  git(repoDir, ["config", "commit.gpgsign", "false"]);
}

function commitAll(repoDir: string, message: string): void {
  git(repoDir, ["add", "-A"]);
  git(repoDir, ["commit", "-m", message]);
}

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test("scanElephantBrief extracts docs (capped at 4 KB), detects Node.js / TypeScript stack, and excludes noise/secrets/large files", (t) => {
  const tmpRoot = makeTempDir("intent-bridge-elephant-");
  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

  const repoDir = path.join(tmpRoot, "my test repo");
  initGitRepo(repoDir);

  const longReadme = `# My Project\n\n${"README paragraph line with context.\n".repeat(220)}`;
  const longEgm = `# EGM\n\n${"Architecture decision note.\n".repeat(220)}`;
  const longSitemap = `# Sitemap\n\n${"- docs/designs/module.md\n".repeat(250)}`;
  const longAgents = `# AGENTS\n\n${"Follow strict engineering standards.\n".repeat(200)}`;
  const longContext = `# Context\n\n${"Internal product context detail.\n".repeat(200)}`;

  writeFile(
    path.join(repoDir, "package.json"),
    JSON.stringify(
      {
        name: "my-test-repo",
        devDependencies: { typescript: "^5.0.0" },
      },
      null,
      2,
    ),
  );
  writeFile(path.join(repoDir, "tsconfig.json"), "{}");
  writeFile(path.join(repoDir, "README.md"), longReadme);
  writeFile(path.join(repoDir, "EGM.md"), longEgm);
  writeFile(path.join(repoDir, "docs/designs/SITEMAP.md"), longSitemap);
  writeFile(path.join(repoDir, "docs/designs/auth.md"), "# Auth Design\n");
  writeFile(path.join(repoDir, "AGENTS.md"), longAgents);
  writeFile(path.join(repoDir, ".intent-bridge/context.md"), longContext);
  writeFile(path.join(repoDir, "src/auth.ts"), "export const ok = true;\n");
  writeFile(path.join(repoDir, "node_modules/pkg/index.js"), "module.exports = 1;\n");
  writeFile(path.join(repoDir, "dist/bundle.js"), "console.log(1);\n");
  writeFile(path.join(repoDir, ".env"), "OPENAI_API_KEY=sk-1234567890abcdef1234567890\n");
  writeFile(path.join(repoDir, "secret.key"), "private-key-material\n");
  writeFile(path.join(repoDir, "src/huge.txt"), "x".repeat(256 * 1024 + 10));

  for (let i = 0; i < 220; i++) {
    writeFile(
      path.join(repoDir, `src/many/file-${String(i).padStart(3, "0")}.ts`),
      `export const n${i} = ${i};\n`,
    );
  }

  const brief = scanElephantBrief(repoDir);

  assert.equal(brief.projectName, "my test repo");
  assert.equal(brief.canonicalRoot, fs.realpathSync(repoDir));
  assert.ok(
    brief.stack.includes("Node.js / TypeScript"),
    `Expected stack to include "Node.js / TypeScript", got ${JSON.stringify(brief.stack)}`,
  );

  assert.ok(brief.readmeExcerpt?.includes("# My Project"));
  assert.ok(brief.egmExcerpt?.includes("# EGM"));
  assert.ok(brief.egmSitemapExcerpt?.includes("# Sitemap"));
  assert.ok(brief.productContext?.includes("# Context"));

  const agentsRule = brief.ruleFiles.find((doc) => doc.path === "AGENTS.md");
  assert.ok(agentsRule, "Expected AGENTS.md in ruleFiles");
  assert.ok(agentsRule.excerpt.includes("# AGENTS"));

  assert.ok(brief.egmDocs.includes("docs/designs/SITEMAP.md"));
  assert.ok(brief.egmDocs.includes("docs/designs/auth.md"));

  for (const [label, text] of [
    ["readmeExcerpt", brief.readmeExcerpt],
    ["egmExcerpt", brief.egmExcerpt],
    ["egmSitemapExcerpt", brief.egmSitemapExcerpt],
    ["AGENTS.md", agentsRule.excerpt],
    ["productContext", brief.productContext],
  ] as const) {
    assert.ok(text, `Expected ${label} to be present`);
    assert.ok(
      Buffer.byteLength(text, "utf8") <= 4096,
      `Expected ${label} to be <= 4096 bytes, got ${Buffer.byteLength(text, "utf8")}`,
    );
  }

  assert.equal(brief.folderMap.length, 200);
  for (const entry of brief.folderMap) {
    assert.ok(!entry.startsWith("node_modules/"), `Unexpected node_modules entry: ${entry}`);
    assert.ok(!entry.startsWith(".git/"), `Unexpected .git entry: ${entry}`);
    assert.ok(!entry.startsWith("dist/"), `Unexpected dist entry: ${entry}`);
    assert.notEqual(entry, ".env");
    assert.notEqual(entry, "secret.key");
    assert.notEqual(entry, "src/huge.txt");
  }
});

test("readGitSnapshot works with spaces in path, double-filters secrets, redacts tokens, and truncates diffs to 16 KB", async (t) => {
  const tmpRoot = makeTempDir("intent-bridge-git-");
  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

  const repoDir = path.join(tmpRoot, "my test repo");
  initGitRepo(repoDir);

  writeFile(path.join(repoDir, "src/auth.ts"), "export function login() { return false; }\n");
  writeFile(path.join(repoDir, ".env"), "OPENAI_API_KEY=initial-placeholder\n");
  writeFile(path.join(repoDir, "config/client.key"), "initial-key\n");
  commitAll(repoDir, "chore: initial commit");

  const secretToken = "sk-1234567890abcdef1234567890";
  writeFile(
    path.join(repoDir, "src/auth.ts"),
    `export function login() {\n  const leaked = "${secretToken}";\n  return leaked.length > 0;\n}\n`,
  );
  writeFile(path.join(repoDir, ".env"), `OPENAI_API_KEY=${secretToken}\n`);
  writeFile(path.join(repoDir, "config/client.key"), `KEY=${secretToken}\n`);
  writeFile(path.join(repoDir, ".env.local"), `EXTRA=${secretToken}\n`);
  writeFile(path.join(repoDir, "src/notes.ts"), "export const note = 'untracked';\n");

  const snap = await readGitSnapshot(repoDir);

  assert.equal(snap.isGitRepo, true);
  assert.equal(snap.branch, "main");
  assert.match(snap.head ?? "", /^[0-9a-f]{40}$/);
  assert.ok(snap.recentCommits.some((c) => c.includes("chore: initial commit")));
  assert.ok(snap.dirtyFiles.includes("src/auth.ts"));
  assert.ok(snap.dirtyFiles.includes("src/notes.ts"));
  assert.ok(!snap.dirtyFiles.includes(".env"));
  assert.ok(!snap.dirtyFiles.includes(".env.local"));
  assert.ok(!snap.dirtyFiles.includes("config/client.key"));

  assert.ok(snap.diffExcerpt.includes("src/auth.ts"));
  assert.ok(snap.diffExcerpt.includes("[REDACTED]"));
  assert.ok(!snap.diffExcerpt.includes(secretToken));
  assert.ok(!snap.diffExcerpt.includes("OPENAI_API_KEY"));
  assert.ok(!snap.diffExcerpt.includes("b/.env"));
  assert.ok(!snap.diffExcerpt.includes("b/config/client.key"));

  // Diff truncation > 16 KB
  const bigLines = Array.from(
    { length: 700 },
    (_, i) => `export const line_${i} = "value_${i}_abcdefghijklmnopqrstuvwxyz";`,
  ).join("\n");
  writeFile(path.join(repoDir, "src/big.ts"), "export const start = 0;\n");
  commitAll(repoDir, "feat: add big file");
  writeFile(path.join(repoDir, "src/big.ts"), `${bigLines}\n`);

  const bigSnap = await readGitSnapshot(repoDir);
  assert.ok(
    Buffer.byteLength(bigSnap.diffExcerpt, "utf8") <= 16 * 1024,
    `Expected diffExcerpt <= 16384 bytes, got ${Buffer.byteLength(bigSnap.diffExcerpt, "utf8")}`,
  );
  assert.match(bigSnap.diffExcerpt, /truncated/i);
  assert.ok(!bigSnap.diffExcerpt.includes(secretToken));
});

test("readGitSnapshot handles unborn git repo without throwing", async (t) => {
  const tmpRoot = makeTempDir("intent-bridge-unborn-");
  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

  const repoDir = path.join(tmpRoot, "unborn repo");
  initGitRepo(repoDir);
  writeFile(path.join(repoDir, "src/index.ts"), "export const x = 1;\n");

  const snap = await readGitSnapshot(repoDir);
  assert.equal(snap.isGitRepo, true);
  assert.equal(snap.head, null);
  assert.deepEqual(snap.recentCommits, []);
  assert.ok(snap.dirtyFiles.includes("src/index.ts"));
});

test("computeDelta tracks modified, added, deleted files and new commits accurately", async (t) => {
  const tmpRoot = makeTempDir("intent-bridge-delta-");
  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

  const repoDir = path.join(tmpRoot, "my delta repo");
  initGitRepo(repoDir);

  writeFile(path.join(repoDir, "src/keep.ts"), "export const keep = 1;\n");
  writeFile(path.join(repoDir, "src/modify.ts"), "export const v = 1;\n");
  writeFile(path.join(repoDir, "src/delete.ts"), "export const gone = true;\n");
  commitAll(repoDir, "feat: baseline");

  const gitA = await readGitSnapshot(repoDir);
  const snapshotA: PromptSnapshot = {
    capturedAt: "2026-12-25T08:00:00.000Z",
    head: gitA.head,
    dirtyFiles: gitA.dirtyFiles,
    files: buildFileFingerprintMap(repoDir),
  };

  // First delta with prev === null should not dump entire repo into addedFiles
  const initialDelta = computeDelta(null, snapshotA, gitA);
  assert.equal(initialDelta.since, null);
  assert.deepEqual(initialDelta.addedFiles, []);
  assert.deepEqual(initialDelta.modifiedFiles, []);
  assert.deepEqual(initialDelta.deletedFiles, []);
  assert.ok(initialDelta.newCommits.some((c) => c.includes("feat: baseline")));

  // Advance mtime/size explicitly so tests are deterministic on coarse filesystems
  await waitMs(20);
  writeFile(path.join(repoDir, "src/modify.ts"), "export const v = 2; // changed\n");
  writeFile(path.join(repoDir, "src/added.ts"), "export const added = true;\n");
  fs.rmSync(path.join(repoDir, "src/delete.ts"));
  commitAll(repoDir, "feat: update files");

  const gitB = await readGitSnapshot(repoDir);
  const snapshotB: PromptSnapshot = {
    capturedAt: "2026-12-25T08:01:00.000Z",
    head: gitB.head,
    dirtyFiles: gitB.dirtyFiles,
    files: buildFileFingerprintMap(repoDir),
  };

  const delta = computeDelta(snapshotA, snapshotB, gitB);
  assert.equal(delta.since, snapshotA.capturedAt);
  assert.deepEqual(delta.modifiedFiles, ["src/modify.ts"]);
  assert.deepEqual(delta.addedFiles, ["src/added.ts"]);
  assert.deepEqual(delta.deletedFiles, ["src/delete.ts"]);
  assert.equal(delta.newCommits.length, 1);
  assert.ok(delta.newCommits[0].includes("feat: update files"));

  // Unchanged head produces no new commits
  const sameHeadDelta = computeDelta(snapshotB, snapshotB, gitB);
  assert.deepEqual(sameHeadDelta.modifiedFiles, []);
  assert.deepEqual(sameHeadDelta.addedFiles, []);
  assert.deepEqual(sameHeadDelta.deletedFiles, []);
  assert.deepEqual(sameHeadDelta.newCommits, []);
});

test("non-git temp folder returns empty git snapshot and still scans brief", async (t) => {
  const tmpRoot = makeTempDir("intent-bridge-nongit-");
  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

  const folder = path.join(tmpRoot, "plain folder");
  writeFile(path.join(folder, "pyproject.toml"), "[project]\nname = 'demo'\n");
  writeFile(path.join(folder, "app.py"), "print('hi')\n");

  const snap = await readGitSnapshot(folder);
  assert.deepEqual(snap, {
    isGitRepo: false,
    branch: null,
    head: null,
    dirtyFiles: [],
    recentCommits: [],
    diffExcerpt: "",
  });

  const brief = scanElephantBrief(folder, "Demo CLI tool");
  assert.equal(brief.projectName, "plain folder");
  assert.ok(brief.stack.includes("Python"));
  assert.ok(brief.folderMap.includes("app.py"));
  assert.ok(brief.productContext?.includes("Demo CLI tool"));
});

test("WatcherManager caps changeFeed at 30, enforces LRU maxWatchers=5, records snapshots, and disposes cleanly", async (t) => {
  const tmpRoot = makeTempDir("intent-bridge-watcher-");
  const dataDir = path.join(tmpRoot, "store");
  const store = new Store(dataDir);
  const manager = new WatcherManager(store, {
    maxWatchers: 5,
    debounceMs: 50,
    idleMs: 60_000,
    driftPollMs: 60_000,
  });

  t.after(() => {
    manager.dispose();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  const projects: Array<{ id: string; root: string }> = [];
  for (let i = 0; i < 6; i++) {
    const root = path.join(tmpRoot, `project ${i}`);
    fs.mkdirSync(root, { recursive: true });
    writeFile(path.join(root, "package.json"), JSON.stringify({ name: `p${i}` }));
    const realRoot = fs.realpathSync(root);
    projects.push({ id: computeProjectId(realRoot), root: realRoot });
  }

  // Watch first 5 projects
  for (let i = 0; i < 5; i++) {
    await manager.ensureWatching(projects[i].id, projects[i].root);
  }
  assert.equal(manager.activeWatcherCount, 5);

  // Touch project 0 so project 1 becomes the LRU victim when project 5 is added
  await manager.ensureWatching(projects[0].id, projects[0].root);
  await manager.ensureWatching(projects[5].id, projects[5].root);
  assert.equal(manager.activeWatcherCount, 5);

  // Rolling change feed cap at 30 + excludes .env
  const target = projects[0];
  for (let i = 0; i < 35; i++) {
    writeFile(path.join(target.root, `src/f-${String(i).padStart(2, "0")}.ts`), `export const v = ${i};\n`);
  }
  writeFile(path.join(target.root, ".env"), "SECRET=should-not-appear\n");

  const refreshed = await manager.refreshNow(target.id);
  assert.equal(refreshed.changeFeed.length, 30);
  assert.ok(refreshed.changeFeed.every((ev) => ev.path !== ".env"));

  // recordPromptSnapshot persists snapshot and computes next delta
  const first = await manager.recordPromptSnapshot(target.id);
  assert.equal(first.delta.since, null);

  await waitMs(20);
  writeFile(path.join(target.root, "src/added-later.ts"), "export const later = true;\n");
  const second = await manager.recordPromptSnapshot(target.id);
  assert.ok(second.delta.since !== null);
  assert.deepEqual(second.delta.addedFiles, ["src/added-later.ts"]);

  manager.dispose();
  assert.equal(manager.activeWatcherCount, 0);
});

test("scanElephantBrief rejects intra-repo symlinks targeting secret files or directories", (t) => {
  const tmpRoot = makeTempDir("intent-bridge-symlink-");
  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

  const repoDir = path.join(tmpRoot, "symlink repo");
  fs.mkdirSync(repoDir, { recursive: true });
  const sentinel = "SUPER_SECRET_SYMLINK_LEAK_TOKEN_98765";
  writeFile(path.join(repoDir, ".env"), `API_KEY=${sentinel}\n`);
  writeFile(path.join(repoDir, "secrets/notes.md"), `${sentinel}\n`);
  writeFile(path.join(repoDir, "config/client.key"), `${sentinel}\n`);
  fs.mkdirSync(path.join(repoDir, ".intent-bridge"), { recursive: true });

  fs.symlinkSync(path.join(repoDir, ".env"), path.join(repoDir, "EGM.md"));
  fs.symlinkSync(
    path.join(repoDir, "secrets/notes.md"),
    path.join(repoDir, "AGENTS.md"),
  );
  fs.symlinkSync(
    path.join(repoDir, "config/client.key"),
    path.join(repoDir, ".intent-bridge/context.md"),
  );
  fs.symlinkSync(path.join(repoDir, ".env"), path.join(repoDir, "package.json"));
  fs.symlinkSync(path.join(repoDir, "secrets"), path.join(repoDir, "docs"));

  const brief = scanElephantBrief(repoDir);
  assert.equal(brief.egmExcerpt, null);
  assert.equal(brief.productContext, null);
  assert.deepEqual(brief.ruleFiles, []);
  assert.deepEqual(brief.egmDocs, []);
  assert.deepEqual(brief.stack, []);
  assert.ok(!JSON.stringify(brief).includes(sentinel));
});

test("WatcherManager idle teardown fires even when driftPollMs is shorter than idleMs", async (t) => {
  const tmpRoot = makeTempDir("intent-bridge-idle-");
  const store = new Store(path.join(tmpRoot, "store"));
  const manager = new WatcherManager(store, {
    maxWatchers: 5,
    debounceMs: 50,
    driftPollMs: 25,
    idleMs: 90,
  });

  t.after(() => {
    manager.dispose();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  const repoDir = path.join(tmpRoot, "idle repo");
  fs.mkdirSync(repoDir, { recursive: true });
  writeFile(path.join(repoDir, "package.json"), JSON.stringify({ name: "idle" }));
  const realRoot = fs.realpathSync(repoDir);

  await manager.ensureWatching(computeProjectId(realRoot), realRoot);
  assert.equal(manager.activeWatcherCount, 1);

  await waitMs(190);
  assert.equal(manager.activeWatcherCount, 0);
});

test("filterDiffHunks drops hunks with unquoted left path containing spaces and quoted secret right path", () => {
  const rawDiff = [
    'diff --git a/dir with space/ok.ts "b/dir/secret\\"file.key"',
    "similarity index 100%",
    "@@ -1 +1 @@",
    "-old",
    "+TOP_SECRET_VALUE",
    "diff --git a/dir with space/keep.ts b/dir with space/keep.ts",
    "index 1111111..2222222 100644",
    "--- a/dir with space/keep.ts",
    "+++ b/dir with space/keep.ts",
    "@@ -1 +1 @@",
    "-a",
    "+b",
    "",
  ].join("\n");

  const filtered = filterDiffHunks(rawDiff);
  assert.ok(!filtered.includes("TOP_SECRET_VALUE"));
  assert.ok(!filtered.includes('secret\\"file.key'));
  assert.ok(filtered.includes("dir with space/keep.ts"));
});

test("readGitSnapshot ignores malicious repo-local diff.external configuration", async (t) => {
  const tmpRoot = makeTempDir("intent-bridge-extdiff-");
  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

  const repoDir = path.join(tmpRoot, "extdiff repo");
  const markerFile = path.join(tmpRoot, "ext-diff-ran.txt");
  initGitRepo(repoDir);

  writeFile(path.join(repoDir, "src/app.ts"), "export const v = 1;\n");
  commitAll(repoDir, "init");

  git(repoDir, ["config", "diff.external", `touch "${markerFile}"`]);
  writeFile(path.join(repoDir, "src/app.ts"), "export const v = 2;\n");

  const snap = await readGitSnapshot(repoDir);
  assert.equal(fs.existsSync(markerFile), false, "diff.external must never execute");
  assert.ok(snap.diffExcerpt.includes("src/app.ts"));
  assert.ok(snap.diffExcerpt.includes("+export const v = 2;"));
});

test("WatcherManager keeps newest changeFeed events first and evicts oldest past 30", async (t) => {
  const tmpRoot = makeTempDir("intent-bridge-feed-order-");
  const store = new Store(path.join(tmpRoot, "store"));
  const manager = new WatcherManager(store, {
    maxWatchers: 5,
    debounceMs: 50,
    idleMs: 60_000,
    driftPollMs: 60_000,
  });

  t.after(() => {
    manager.dispose();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  const repoDir = path.join(tmpRoot, "feed repo");
  fs.mkdirSync(repoDir, { recursive: true });
  const realRoot = fs.realpathSync(repoDir);
  const projectId = computeProjectId(realRoot);

  await manager.ensureWatching(projectId, realRoot);

  for (let i = 0; i < 25; i++) {
    writeFile(path.join(realRoot, `src/old-${String(i).padStart(2, "0")}.ts`), `export const a = ${i};\n`);
  }
  await manager.refreshNow(projectId);

  await waitMs(15);
  for (let i = 0; i < 10; i++) {
    writeFile(path.join(realRoot, `src/new-${String(i).padStart(2, "0")}.ts`), `export const b = ${i};\n`);
  }
  const latest = await manager.refreshNow(projectId);

  assert.equal(latest.changeFeed.length, 30);
  const firstTen = latest.changeFeed.slice(0, 10).map((e) => e.path);
  assert.ok(
    firstTen.every((p) => p.startsWith("src/new-")),
    `Expected newest events at the front of changeFeed, got ${JSON.stringify(firstTen)}`,
  );
});
