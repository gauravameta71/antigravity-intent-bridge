import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  DEFAULT_PREFERENCES,
  type DraftRecord,
  type ProjectRecord,
} from "../src/shared/types.js";
import {
  STARTER_GLOSSARY,
  Store,
  computeProjectId,
} from "../src/server/storage.js";

function makeTempDir(t: test.TestContext, prefix = "intent-bridge-storage-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function listFilesRecursive(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listFilesRecursive(full));
    } else {
      results.push(full);
    }
  }
  return results;
}

function makeProject(
  projectId: string,
  canonicalRoot: string,
  lastOpenedAt: string,
  name = "Demo Project",
): ProjectRecord {
  return {
    projectId,
    canonicalRoot,
    name,
    brief: {
      projectName: name,
      canonicalRoot,
      stack: ["TypeScript", "Node.js"],
      folderMap: ["src/", "test/"],
      readmeExcerpt: "Demo README",
      egmExcerpt: null,
      ruleFiles: [],
      egmDocs: [],
      egmSitemapExcerpt: null,
      productContext: null,
      scannedAt: lastOpenedAt,
    },
    git: {
      isGitRepo: true,
      branch: "master",
      head: "abc123",
      dirtyFiles: [],
      recentCommits: ["abc123 init"],
      diffExcerpt: "",
    },
    changeFeed: [],
    lastPromptSnapshot: null,
    lastOpenedAt,
    updatedAt: lastOpenedAt,
  };
}

function makeDraft(
  draftId: string,
  projectId: string,
  createdAt: string,
  rawText = "fix the side panel",
): DraftRecord {
  return {
    draftId,
    projectId,
    projectRoot: "/tmp/demo",
    status: "pending",
    rawText,
    depth: "match_scope",
    goldfishMode: "auto",
    callbackToken: `tok-${draftId}`,
    matchedFiles: ["src/ui/App.tsx"],
    matchedGlossaryIds: [],
    delta: {
      since: null,
      modifiedFiles: [],
      addedFiles: [],
      deletedFiles: [],
      dirtyFiles: [],
      newCommits: [],
      diffExcerpt: "",
    },
    createdAt,
    updatedAt: createdAt,
  };
}

test("computeProjectId is deterministic, 12 lowercase hex chars, and distinct per root", () => {
  const idA1 = computeProjectId("/Volumes/work/alpha");
  const idA2 = computeProjectId("/Volumes/work/alpha");
  const idB = computeProjectId("/Volumes/work/beta");

  assert.equal(idA1, idA2);
  assert.match(idA1, /^[0-9a-f]{12}$/);
  assert.match(idB, /^[0-9a-f]{12}$/);
  assert.notEqual(idA1, idB);
});

test("fresh Store seeds STARTER_GLOSSARY (8 entries) once, creates subdirs lazily, and preserves deletions", (t) => {
  const tmpDir = makeTempDir(t);
  const store = new Store(tmpDir);

  assert.equal(STARTER_GLOSSARY.length, 8);
  assert.ok(
    STARTER_GLOSSARY.some(
      (entry) =>
        entry.rawPhrase === "exceptionally powerful system" &&
        entry.engineeringMeaning ===
          "enterprise-grade security architecture with RBAC, audit logging, input validation, and least-privilege defaults",
    ),
  );
  assert.ok(
    STARTER_GLOSSARY.some(
      (entry) =>
        entry.rawPhrase === "built insight panel" &&
        entry.engineeringMeaning === "built-in side panel",
    ),
  );

  // Lazy subdirectory creation
  assert.equal(fs.existsSync(path.join(tmpDir, "projects")), false);
  assert.equal(fs.existsSync(path.join(tmpDir, "drafts")), false);

  const state = store.getState();
  assert.equal(state.glossarySeeded, true);
  assert.equal(state.lastProjectId, null);
  assert.deepEqual(state.preferences, DEFAULT_PREFERENCES);

  const seeded = store.listGlossary();
  assert.equal(seeded.length, 8);
  const deletedTarget = seeded[0];
  assert.equal(store.deleteGlossaryEntry(deletedTarget.id), true);
  assert.equal(store.deleteGlossaryEntry("non-existent-id"), false);

  const reloaded = new Store(tmpDir);
  const afterReload = reloaded.listGlossary();
  assert.equal(afterReload.length, 7);
  assert.equal(
    afterReload.some((entry) => entry.id === deletedTarget.id),
    false,
  );

  // Delete all remaining entries and confirm it still never re-seeds
  for (const entry of afterReload) {
    assert.equal(reloaded.deleteGlossaryEntry(entry.id), true);
  }
  const reloadedEmpty = new Store(tmpDir);
  assert.equal(reloadedEmpty.listGlossary().length, 0);
  assert.equal(reloadedEmpty.getState().glossarySeeded, true);
});

test("state, preferences, projects, glossary, and drafts persist across Store reloads", (t) => {
  const tmpDir = makeTempDir(t);
  const store = new Store(tmpDir);

  const projAId = computeProjectId("/tmp/proj-a");
  const projBId = computeProjectId("/tmp/proj-b");
  const projA = makeProject(projAId, "/tmp/proj-a", "2026-12-25T08:00:00.000Z", "Alpha");
  const projB = makeProject(projBId, "/tmp/proj-b", "2026-12-25T09:00:00.000Z", "Beta");

  store.saveProject(projA);
  store.saveProject(projB);
  assert.equal(fs.existsSync(path.join(tmpDir, "projects")), true);

  store.setLastProjectId(projBId);
  const updatedPrefs = store.savePreferences({
    autoArchiveTranslator: false,
    defaultDepth: "senior_spec",
  });
  assert.deepEqual(updatedPrefs, {
    ...DEFAULT_PREFERENCES,
    autoArchiveTranslator: false,
    defaultDepth: "senior_spec",
  });

  // Mutating returned object must not mutate internal state
  updatedPrefs.timeoutSeconds = 999;
  assert.equal(store.getPreferences().timeoutSeconds, DEFAULT_PREFERENCES.timeoutSeconds);

  const globalEntry = store.upsertGlossaryEntry({
    rawPhrase: "tighten it up",
    engineeringMeaning: "remove redundant logic and add strict bounds checks",
    kind: "phrase",
    scope: "global",
  });
  const projEntry = store.upsertGlossaryEntry({
    rawPhrase: "the vault",
    engineeringMeaning: "encrypted keychain storage adapter",
    kind: "phrase",
    scope: "project",
    projectId: projAId,
  });
  const otherProjEntry = store.upsertGlossaryEntry({
    rawPhrase: "the runner",
    engineeringMeaning: "background task queue worker",
    kind: "phrase",
    scope: "project",
    projectId: projBId,
  });

  // Update existing entry when id matches
  const editedGlobal = store.upsertGlossaryEntry({
    id: globalEntry.id,
    rawPhrase: "tighten it up",
    engineeringMeaning: "reduce complexity, enforce invariants, and verify edge cases",
    kind: "phrase",
    scope: "global",
  });
  assert.equal(editedGlobal.id, globalEntry.id);
  assert.equal(editedGlobal.createdAt, globalEntry.createdAt);

  // Project-scoped entry without projectId must throw
  assert.throws(() =>
    store.upsertGlossaryEntry({
      rawPhrase: "bad entry",
      engineeringMeaning: "missing projectId",
      kind: "phrase",
      scope: "project",
    }),
  );

  // Save drafts
  const draft1 = makeDraft("draft-1", projAId, "2026-12-25T08:01:00.000Z", "first");
  const draft2 = makeDraft("draft-2", projAId, "2026-12-25T08:05:00.000Z", "second");
  store.saveDraft(draft1);
  store.saveDraft(draft2);
  assert.equal(fs.existsSync(path.join(tmpDir, "drafts")), true);

  // Reload brand-new Store instance
  const reloaded = new Store(tmpDir);
  assert.equal(reloaded.getState().lastProjectId, projBId);
  assert.deepEqual(reloaded.getPreferences(), {
    ...DEFAULT_PREFERENCES,
    autoArchiveTranslator: false,
    defaultDepth: "senior_spec",
  });

  assert.deepEqual(reloaded.getProject(projAId), projA);
  assert.equal(reloaded.getProject("missing"), null);
  assert.equal(reloaded.getProject("../state"), null);
  assert.deepEqual(
    reloaded.listProjects().map((p) => p.projectId),
    [projBId, projAId],
  );

  const projAGlossary = reloaded.listGlossary(projAId);
  assert.ok(projAGlossary.some((e) => e.id === editedGlobal.id));
  assert.ok(
    projAGlossary.some(
      (e) =>
        e.id === editedGlobal.id &&
        e.engineeringMeaning === "reduce complexity, enforce invariants, and verify edge cases",
    ),
  );
  assert.ok(projAGlossary.some((e) => e.id === projEntry.id));
  assert.equal(
    projAGlossary.some((e) => e.id === otherProjEntry.id),
    false,
  );
  assert.equal(reloaded.listGlossary().length, 11);

  assert.deepEqual(reloaded.getDraft("draft-1"), draft1);
  assert.equal(reloaded.getDraft("missing"), null);
  assert.equal(reloaded.getDraft("../state"), null);
  assert.deepEqual(reloaded.getLatestDraft(projAId), draft2);
  assert.equal(reloaded.getLatestDraft(projBId), null);
  assert.deepEqual(
    reloaded.listDraftsForProject(projAId, 1).map((d) => d.draftId),
    ["draft-2"],
  );

  // No stray .tmp files anywhere
  const tmpFiles = listFilesRecursive(tmpDir).filter((f) => f.endsWith(".tmp"));
  assert.deepEqual(tmpFiles, []);
});

test("draft retention trims older records past 50 per project without touching other projects", (t) => {
  const tmpDir = makeTempDir(t);
  const store = new Store(tmpDir);
  const projAId = computeProjectId("/tmp/retention-a");
  const projBId = computeProjectId("/tmp/retention-b");

  const otherDraft = makeDraft("other-1", projBId, "2026-01-01T00:00:00.000Z");
  store.saveDraft(otherDraft);

  const baseMs = Date.parse("2026-12-25T00:00:00.000Z");
  for (let i = 0; i < 55; i++) {
    const id = `d-${String(i).padStart(2, "0")}`;
    const ts = new Date(baseMs + i * 1000).toISOString();
    store.saveDraft(makeDraft(id, projAId, ts, `prompt ${i}`));
  }

  const remaining = store.listDraftsForProject(projAId);
  assert.equal(remaining.length, 50);
  assert.equal(remaining[0].draftId, "d-54");
  assert.equal(remaining[49].draftId, "d-05");

  // Older files should be trimmed from disk
  for (let i = 0; i < 5; i++) {
    const id = `d-${String(i).padStart(2, "0")}`;
    assert.equal(store.getDraft(id), null);
    assert.equal(fs.existsSync(path.join(tmpDir, "drafts", `${id}.json`)), false);
  }

  // Other project's older draft must remain intact
  assert.deepEqual(store.getDraft("other-1"), otherDraft);
  assert.equal(store.listDraftsForProject(projBId).length, 1);

  const tmpFiles = listFilesRecursive(tmpDir).filter((f) => f.endsWith(".tmp"));
  assert.deepEqual(tmpFiles, []);
});

test("corrupt state.json and glossary.json recover without throwing and create backups", (t) => {
  const tmpDir = makeTempDir(t);
  fs.writeFileSync(path.join(tmpDir, "state.json"), "{broken", "utf8");
  fs.writeFileSync(path.join(tmpDir, "glossary.json"), "{broken", "utf8");

  const store = new Store(tmpDir);

  const entries = fs.readdirSync(tmpDir);
  assert.ok(entries.some((name) => /^state\.json\.corrupt-\d+/.test(name)));
  assert.ok(entries.some((name) => /^glossary\.json\.corrupt-\d+/.test(name)));

  assert.equal(store.getState().lastProjectId, null);
  assert.deepEqual(store.getPreferences(), DEFAULT_PREFERENCES);
  assert.equal(store.listProjects().length, 0);
  assert.equal(store.listGlossary().length, 8);
  assert.equal(store.getLatestDraft("anything"), null);

  // Also test corrupt glossary.json when state.json is valid (glossarySeeded: true)
  const tmpDir2 = makeTempDir(t, "intent-bridge-storage-corrupt-glossary-");
  fs.writeFileSync(
    path.join(tmpDir2, "state.json"),
    JSON.stringify({
      lastProjectId: null,
      glossarySeeded: true,
      preferences: DEFAULT_PREFERENCES,
    }),
    "utf8",
  );
  fs.writeFileSync(path.join(tmpDir2, "glossary.json"), "{broken", "utf8");

  const store2 = new Store(tmpDir2);
  const entries2 = fs.readdirSync(tmpDir2);
  assert.ok(entries2.some((name) => /^glossary\.json\.corrupt-\d+/.test(name)));
  assert.deepEqual(store2.listGlossary(), []);

  // Also test corrupt project & draft files
  fs.mkdirSync(path.join(tmpDir2, "projects"), { recursive: true });
  fs.mkdirSync(path.join(tmpDir2, "drafts"), { recursive: true });
  fs.writeFileSync(path.join(tmpDir2, "projects", "badproj.json"), "{broken", "utf8");
  fs.writeFileSync(path.join(tmpDir2, "drafts", "baddraft.json"), "{broken", "utf8");

  assert.equal(store2.getProject("badproj"), null);
  assert.equal(store2.getDraft("baddraft"), null);
  assert.ok(
    fs.readdirSync(path.join(tmpDir2, "projects")).some((n) => /^badproj\.json\.corrupt-\d+/.test(n)),
  );
  assert.ok(
    fs.readdirSync(path.join(tmpDir2, "drafts")).some((n) => /^baddraft\.json\.corrupt-\d+/.test(n)),
  );

  const tmpFiles = listFilesRecursive(tmpDir).concat(listFilesRecursive(tmpDir2)).filter((f) => f.endsWith(".tmp"));
  assert.deepEqual(tmpFiles, []);
});

test("schema-corrupt project and draft JSON files missing or mistyped timestamps are backed up safely", (t) => {
  const tmpDir = makeTempDir(t, "intent-bridge-storage-schema-corrupt-");
  const store = new Store(tmpDir);
  const projId = computeProjectId("/tmp/schema-proj");

  fs.mkdirSync(path.join(tmpDir, "projects"), { recursive: true });
  fs.mkdirSync(path.join(tmpDir, "drafts"), { recursive: true });

  // Syntactically valid JSON missing/mistyping required timestamp fields
  fs.writeFileSync(
    path.join(tmpDir, "projects", "missing-ts.json"),
    JSON.stringify({ projectId: "missing-ts", canonicalRoot: "/x" }),
    "utf8",
  );
  fs.writeFileSync(
    path.join(tmpDir, "projects", "bad-ts.json"),
    JSON.stringify({
      projectId: "bad-ts",
      canonicalRoot: "/y",
      lastOpenedAt: 123,
      updatedAt: "2026-12-25T00:00:00.000Z",
    }),
    "utf8",
  );
  fs.writeFileSync(
    path.join(tmpDir, "drafts", "missing-draft-ts.json"),
    JSON.stringify({ draftId: "missing-draft-ts", projectId: projId }),
    "utf8",
  );
  fs.writeFileSync(
    path.join(tmpDir, "drafts", "bad-draft-ts.json"),
    JSON.stringify({
      draftId: "bad-draft-ts",
      projectId: projId,
      createdAt: "2026-12-25T00:00:00.000Z",
      updatedAt: null,
    }),
    "utf8",
  );

  // None of these calls should throw in compareTimestampsDesc
  assert.deepEqual(store.listProjects(), []);
  assert.deepEqual(store.listDraftsForProject(projId), []);
  assert.equal(store.getLatestDraft(projId), null);

  const validDraft = makeDraft("valid-1", projId, "2026-12-25T10:00:00.000Z");
  store.saveDraft(validDraft);
  assert.deepEqual(store.getLatestDraft(projId), validDraft);

  const projectFiles = fs.readdirSync(path.join(tmpDir, "projects"));
  assert.ok(projectFiles.some((n) => /^missing-ts\.json\.corrupt-\d+/.test(n)));
  assert.ok(projectFiles.some((n) => /^bad-ts\.json\.corrupt-\d+/.test(n)));

  const draftFiles = fs.readdirSync(path.join(tmpDir, "drafts"));
  assert.ok(draftFiles.some((n) => /^missing-draft-ts\.json\.corrupt-\d+/.test(n)));
  assert.ok(draftFiles.some((n) => /^bad-draft-ts\.json\.corrupt-\d+/.test(n)));
});

test("transient read errors do not quarantine healthy JSON files as corrupt", (t) => {
  if (process.platform === "win32" || (typeof process.getuid === "function" && process.getuid() === 0)) {
    return;
  }
  const tmpDir = makeTempDir(t, "intent-bridge-storage-transient-");
  const store = new Store(tmpDir);
  const projId = computeProjectId("/tmp/transient-proj");
  const project = makeProject(projId, "/tmp/transient-proj", "2026-12-25T10:00:00.000Z");
  store.saveProject(project);

  const projectFile = path.join(tmpDir, "projects", `${projId}.json`);
  fs.chmodSync(projectFile, 0o000);
  t.after(() => {
    if (fs.existsSync(projectFile)) {
      fs.chmodSync(projectFile, 0o644);
    }
  });

  assert.equal(store.getProject(projId), null);
  assert.equal(fs.existsSync(projectFile), true);
  const files = fs.readdirSync(path.join(tmpDir, "projects"));
  assert.equal(
    files.some((n) => n.includes(".corrupt-")),
    false,
    "Unreadable file must not be renamed to .corrupt-*",
  );

  fs.chmodSync(projectFile, 0o644);
  assert.deepEqual(store.getProject(projId), project);
});
