import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { ConversationArchiver } from "../src/server/archive.js";
import { DraftManager, redactDraftForUi } from "../src/server/drafts.js";
import { WatcherManager } from "../src/server/elephant.js";
import { computeProjectId, Store } from "../src/server/storage.js";
import {
  buildBackgroundMessageMeta,
  parseConversationId,
} from "../src/server/transport.js";

function makeTempDir(t: test.TestContext, prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

async function createFixture(
  t: test.TestContext,
  opts?: {
    env?: NodeJS.ProcessEnv;
    fetchFn?: typeof fetch;
  },
) {
  const root = makeTempDir(t, "ib-drafts-");
  const dataDir = path.join(root, "data");
  const projectDir = path.join(root, "repo");
  const outsideDir = path.join(root, "outside");

  fs.mkdirSync(path.join(projectDir, "src"), { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });

  fs.writeFileSync(
    path.join(projectDir, "package.json"),
    JSON.stringify({ name: "fixture-app", dependencies: { typescript: "^5.0.0" } }),
    "utf8",
  );
  fs.writeFileSync(
    path.join(projectDir, "src", "auth.ts"),
    "export function login() { return true; }\n",
    "utf8",
  );
  fs.writeFileSync(
    path.join(projectDir, ".env"),
    "SECRET_KEY=super-secret-value\n",
    "utf8",
  );
  fs.writeFileSync(
    path.join(outsideDir, "passwd.txt"),
    "outside secret file\n",
    "utf8",
  );
  const escapeLinkPath = path.join(projectDir, "src", "escape.txt");
  fs.symlinkSync(path.join(outsideDir, "passwd.txt"), escapeLinkPath);

  const canonicalRoot = fs.realpathSync(projectDir);
  const projectId = computeProjectId(canonicalRoot);
  const store = new Store(dataDir);
  const watcher = new WatcherManager(store, {
    driftPollMs: 60_000,
    idleMs: 60_000,
  });
  t.after(() => {
    watcher.dispose();
  });

  await watcher.ensureWatching(projectId, canonicalRoot);
  const archiver = new ConversationArchiver({
    env: opts?.env ?? {},
    fetchFn: opts?.fetchFn,
  });
  const drafts = new DraftManager(store, watcher, archiver);

  return {
    root,
    dataDir,
    projectDir: canonicalRoot,
    outsideDir: fs.realpathSync(outsideDir),
    projectId,
    store,
    watcher,
    archiver,
    drafts,
  };
}

test("auto mode transitions pending -> translating -> ready and verifies referenced file paths", async (t) => {
  const fetchCalls: Array<{ url: string; init?: RequestInit }> = [];
  const fetchFn: typeof fetch = async (input, init) => {
    fetchCalls.push({ url: String(input), init });
    return new Response("{}", { status: 200 });
  };
  const { projectId, drafts, store } = await createFixture(t, {
    env: {
      ANTIGRAVITY_LS_ADDRESS: "127.0.0.1:4321",
      ANTIGRAVITY_CSRF_TOKEN: "csrf-123",
    },
    fetchFn,
  });

  const prepared = await drafts.prepareTranslation({
    projectId,
    rawText: "fix auth login bug in src/auth.ts",
    depth: "quick_fix",
    goldfishMode: "auto",
  });

  assert.equal(prepared.draft.status, "pending");
  assert.match(prepared.draft.callbackToken, /^[a-f0-9]{32}$/);
  assert.equal(typeof prepared.translatorPrompt, "string");
  assert.match(prepared.translatorPrompt, new RegExp(prepared.draft.draftId));
  assert.equal(typeof prepared.activeChatFallbackPrompt, "string");
  assert.match(prepared.activeChatFallbackPrompt, /fix auth login bug/i);

  const uiDraft = redactDraftForUi(prepared.draft);
  assert.equal("callbackToken" in uiDraft, false);
  assert.equal("goldfishCallbackToken" in uiDraft, false);

  const attached = drafts.attachConversation(
    prepared.draft.draftId,
    "conv-translate-1",
    "translate",
  );
  assert.equal(attached.status, "translating");
  assert.equal(attached.translateConversationId, "conv-translate-1");

  const saved = await drafts.saveTranslationResult({
    draftId: prepared.draft.draftId,
    callbackToken: prepared.draft.callbackToken,
    understoodSummary: "Fix login handling in src/auth.ts",
    correctedInput: "Fix the login bug in src/auth.ts.",
    scopeLabel: "Quick Fix",
    seniorPrompt: "Update login() in src/auth.ts and verify behavior.",
    referencedFiles: [
      { path: "src/auth.ts", reason: "Real file in repo" },
      { path: "src/does-not-exist.ts", reason: "Hallucinated path" },
      { path: "../../etc/passwd", reason: "Traversal escape" },
      { path: "src/escape.txt", reason: "Symlink escape outside repo" },
      { path: ".env", reason: "Secret file must never verify" },
    ],
    changeSummary: "No recent changes.",
    goldfishFindings: [
      { severity: "Nit", lens: "clarity", note: "Specify expected return value." },
    ],
    clarifyingQuestions: [],
    suggestedGlossaryEntries: [],
    confidence: "high",
  });

  assert.equal(saved.draft.status, "ready");
  assert.equal(saved.draft.goldfishModeUsed, "self_checked");
  assert.equal(saved.needsDeepGoldfish, false);
  assert.equal(saved.archived, true);
  assert.ok(saved.draft.completedAt);
  assert.equal(fetchCalls.length, 1);

  const byPath = new Map(
    saved.draft.result!.referencedFiles.map((file) => [file.path, file.verified]),
  );
  assert.equal(byPath.get("src/auth.ts"), true);
  assert.equal(byPath.get("src/does-not-exist.ts"), false);
  assert.equal(byPath.get("../../etc/passwd"), false);
  assert.equal(byPath.get("src/escape.txt"), false);
  assert.equal(byPath.get(".env"), false);

  const reloaded = store.getDraft(prepared.draft.draftId);
  assert.equal(reloaded?.status, "ready");
});

test("deep mode transitions pending -> translating -> goldfish_pending -> ready and isolates Pass 2 token", async (t) => {
  const { projectId, drafts } = await createFixture(t);

  const prepared = await drafts.prepareTranslation({
    projectId,
    rawText: "make auth rock solid",
    depth: "senior_spec",
    goldfishMode: "deep",
  });

  drafts.attachConversation(prepared.draft.draftId, "conv-pass-1", "translate");

  const pass1 = await drafts.saveTranslationResult({
    draftId: prepared.draft.draftId,
    callbackToken: prepared.draft.callbackToken,
    understoodSummary: "Harden authentication in src/auth.ts",
    correctedInput: "Add validation and error handling to authentication.",
    scopeLabel: "Feature",
    seniorPrompt: "Harden src/auth.ts with validation and tests.",
    referencedFiles: [{ path: "src/auth.ts", reason: "Auth implementation" }],
  });

  assert.equal(pass1.needsDeepGoldfish, true);
  assert.equal(pass1.draft.status, "goldfish_pending");
  assert.ok(pass1.draft.goldfishCallbackToken);
  assert.notEqual(
    pass1.draft.goldfishCallbackToken,
    prepared.draft.callbackToken,
  );

  const tokenAfterPass1 = pass1.draft.goldfishCallbackToken!;
  const auditPrepared = drafts.prepareGoldfishAudit(prepared.draft.draftId);
  assert.equal(auditPrepared.draft.status, "goldfish_pending");
  assert.ok(auditPrepared.draft.goldfishCallbackToken);
  assert.notEqual(auditPrepared.draft.goldfishCallbackToken, tokenAfterPass1);
  assert.notEqual(
    auditPrepared.draft.goldfishCallbackToken,
    prepared.draft.callbackToken,
  );
  assert.match(auditPrepared.auditPrompt, /Prompt Under Review/);

  const pass2Token = auditPrepared.draft.goldfishCallbackToken!;
  drafts.attachConversation(prepared.draft.draftId, "conv-pass-2", "goldfish");

  await assert.rejects(
    () =>
      drafts.saveGoldfishAudit({
        draftId: prepared.draft.draftId,
        callbackToken: prepared.draft.callbackToken,
        goldfishFindings: [],
      }),
    /token/i,
  );
  assert.equal(
    drafts.getStatus(prepared.draft.draftId)?.status,
    "goldfish_pending",
  );

  const pass2 = await drafts.saveGoldfishAudit({
    draftId: prepared.draft.draftId,
    callbackToken: pass2Token,
    goldfishFindings: [
      {
        severity: "Major",
        lens: "readiness",
        note: "Define exact error types and test cases.",
      },
    ],
    clarifyingQuestions: [
      {
        question: "Should failed logins rate-limit by IP or user?",
        options: ["IP", "User", "Both"],
      },
    ],
  });

  assert.equal(pass2.draft.status, "ready");
  assert.equal(pass2.draft.goldfishModeUsed, "deep_verified");
  assert.equal(pass2.draft.result?.goldfishFindings.length, 1);
  assert.equal(pass2.draft.result?.clarifyingQuestions.length, 1);

  const uiDraft = redactDraftForUi(pass2.draft);
  assert.equal("callbackToken" in uiDraft, false);
  assert.equal("goldfishCallbackToken" in uiDraft, false);

  // Ready drafts can also trigger an on-demand Deep Goldfish Audit.
  const reaudit = drafts.prepareGoldfishAudit(prepared.draft.draftId);
  assert.equal(reaudit.draft.status, "goldfish_pending");
  assert.equal(reaudit.draft.goldfishModeUsed, undefined);
  assert.equal(reaudit.draft.completedAt, undefined);
  assert.notEqual(reaudit.draft.goldfishCallbackToken, pass2Token);
});

test("wrong callbackToken is rejected and does not overwrite draft", async (t) => {
  const { projectId, drafts } = await createFixture(t);

  const prepared = await drafts.prepareTranslation({
    projectId,
    rawText: "fix auth",
    goldfishMode: "off",
  });
  drafts.attachConversation(prepared.draft.draftId, "conv-1", "translate");

  await assert.rejects(
    () =>
      drafts.saveTranslationResult({
        draftId: prepared.draft.draftId,
        callbackToken: "00000000000000000000000000000000",
        understoodSummary: "Spoofed summary",
        correctedInput: "Spoofed input",
        scopeLabel: "Quick Fix",
        seniorPrompt: "Spoofed prompt",
      }),
    /callbackToken/i,
  );

  const current = drafts.getStatus(prepared.draft.draftId);
  assert.equal(current?.status, "translating");
  assert.equal(current?.result, undefined);
});

test("cancelled draft ignores subsequent Pass 1 and Pass 2 callbacks", async (t) => {
  const { projectId, drafts } = await createFixture(t);

  const d1 = await drafts.prepareTranslation({
    projectId,
    rawText: "fix auth",
    goldfishMode: "auto",
  });
  drafts.cancelDraft(d1.draft.draftId);

  await assert.rejects(
    () =>
      drafts.saveTranslationResult({
        draftId: d1.draft.draftId,
        callbackToken: d1.draft.callbackToken,
        understoodSummary: "Late result",
        correctedInput: "Late result",
        scopeLabel: "Quick Fix",
        seniorPrompt: "Should be ignored",
      }),
    /cancelled/i,
  );
  assert.equal(drafts.getStatus(d1.draft.draftId)?.status, "cancelled");
  assert.equal(drafts.getStatus(d1.draft.draftId)?.result, undefined);

  const d2 = await drafts.prepareTranslation({
    projectId,
    rawText: "deep check auth",
    goldfishMode: "deep",
  });
  const pass1 = await drafts.saveTranslationResult({
    draftId: d2.draft.draftId,
    callbackToken: d2.draft.callbackToken,
    understoodSummary: "Deep check",
    correctedInput: "Deep check auth",
    scopeLabel: "Review",
    seniorPrompt: "Review src/auth.ts thoroughly.",
  });
  const audit = drafts.prepareGoldfishAudit(d2.draft.draftId);
  drafts.cancelDraft(d2.draft.draftId);

  await assert.rejects(
    () =>
      drafts.saveGoldfishAudit({
        draftId: d2.draft.draftId,
        callbackToken: audit.draft.goldfishCallbackToken!,
        goldfishFindings: [
          { severity: "Blocker", lens: "design", note: "Should be ignored" },
        ],
      }),
    /cancelled/i,
  );
  assert.equal(pass1.draft.status, "goldfish_pending");
  assert.equal(drafts.getStatus(d2.draft.draftId)?.status, "cancelled");
  assert.equal(
    drafts.getStatus(d2.draft.draftId)?.result?.goldfishFindings.length,
    0,
  );
});

test("oversized seniorPrompt and malformed callback payloads fail Zod validation cleanly", async (t) => {
  const { projectId, drafts } = await createFixture(t);

  const prepared = await drafts.prepareTranslation({
    projectId,
    rawText: "fix auth",
    goldfishMode: "auto",
  });

  await assert.rejects(
    () =>
      drafts.saveTranslationResult({
        draftId: prepared.draft.draftId,
        callbackToken: prepared.draft.callbackToken,
        understoodSummary: "Oversized prompt",
        correctedInput: "Fix auth",
        scopeLabel: "Quick Fix",
        seniorPrompt: "x".repeat(32 * 1024 + 1),
      }),
    /32 KB/i,
  );

  await assert.rejects(
    () =>
      drafts.saveTranslationResult({
        draftId: prepared.draft.draftId,
        callbackToken: prepared.draft.callbackToken,
        understoodSummary: "Malformed payload",
        correctedInput: "Fix auth",
        scopeLabel: "InvalidScope" as never,
        seniorPrompt: "Valid prompt",
        clarifyingQuestions: [
          { question: "Q1?", options: ["a"] },
          { question: "Q2?", options: ["b"] },
          { question: "Q3?", options: ["c"] },
          { question: "Q4?", options: ["d"] },
        ],
      }),
    /Invalid/i,
  );

  assert.equal(drafts.getStatus(prepared.draft.draftId)?.status, "pending");
});

test("updateDraftText persists seniorPrompt across reload without altering rawText or correctedInput", async (t) => {
  const { projectId, dataDir, drafts } = await createFixture(t);

  const prepared = await drafts.prepareTranslation({
    projectId,
    rawText: "plz fix the damn auth bug",
    goldfishMode: "off",
  });
  await drafts.saveTranslationResult({
    draftId: prepared.draft.draftId,
    callbackToken: prepared.draft.callbackToken,
    understoodSummary: "Fix auth bug",
    correctedInput: "Fix the authentication bug.",
    scopeLabel: "Quick Fix",
    seniorPrompt: "Original generated prompt.",
  });

  const updated = drafts.updateDraftText(
    prepared.draft.draftId,
    "Edited senior engineering prompt.",
  );
  assert.equal(updated.result?.seniorPrompt, "Edited senior engineering prompt.");
  assert.equal(updated.rawText, "plz fix the damn auth bug");
  assert.equal(updated.result?.correctedInput, "Fix the authentication bug.");

  const reloadedStore = new Store(dataDir);
  const reloaded = reloadedStore.getDraft(prepared.draft.draftId);
  assert.equal(
    reloaded?.result?.seniorPrompt,
    "Edited senior engineering prompt.",
  );
  assert.equal(reloaded?.rawText, "plz fix the damn auth bug");
  assert.equal(reloaded?.result?.correctedInput, "Fix the authentication bug.");
});

test("prepareTranslation emits crossWorkspaceNote when activeWorkspaceRoot differs", async (t) => {
  const { projectId, outsideDir, drafts } = await createFixture(t);

  const prepared = await drafts.prepareTranslation({
    projectId,
    rawText: "review auth",
    activeWorkspaceRoot: outsideDir,
  });
  assert.ok(prepared.crossWorkspaceNote);
  assert.match(prepared.crossWorkspaceNote, /differs/i);
});

test("transport builds background dispatch meta and parses conversation IDs safely", () => {
  assert.deepEqual(buildBackgroundMessageMeta(), {
    "com.google.antigravity/message": { target: "new" },
  });
  assert.equal(
    parseConversationId({
      "com.google.antigravity/message": { conversationId: "conv-abc" },
    }),
    "conv-abc",
  );
  assert.equal(parseConversationId({ conversation_id: "conv-xyz" }), "conv-xyz");
  assert.equal(parseConversationId(null), null);
  assert.equal(parseConversationId({}), null);
  assert.equal(parseConversationId({ conversationId: "   " }), null);
});

test("callback tokens expire after TTL and stale in-flight drafts auto-timeout on status check", async (t) => {
  const { projectId, drafts, store } = await createFixture(t);
  const prepared = await drafts.prepareTranslation({
    projectId,
    rawText: "fix auth login",
    goldfishMode: "off",
  });

  // Backdate the draft by 20 minutes to simulate an abandoned run past TTL.
  const staleIso = new Date(Date.now() - 20 * 60 * 1000).toISOString();
  store.saveDraft({
    ...prepared.draft,
    createdAt: staleIso,
    updatedAt: staleIso,
  });

  await assert.rejects(
    () =>
      drafts.saveTranslationResult({
        draftId: prepared.draft.draftId,
        callbackToken: prepared.draft.callbackToken,
        understoodSummary: "Late callback",
        correctedInput: "fix auth login",
        scopeLabel: "Quick Fix",
        seniorPrompt: "Fix auth login.",
      }),
    /expired/i,
  );

  const status = drafts.getStatus(prepared.draft.draftId);
  assert.equal(status?.status, "failed");
  assert.match(status?.error ?? "", /timed out/i);
});

test("prepareTranslation redacts secrets in rawText, respects strictNoRepoReads, and matches files beyond 200", async (t) => {
  const { projectId, projectDir, drafts, store } = await createFixture(t);
  // Create 230 extra files so the target file falls beyond the 200-file folderMap cap.
  const bulkDir = path.join(projectDir, "src", "modules");
  fs.mkdirSync(bulkDir, { recursive: true });
  for (let i = 0; i < 230; i += 1) {
    fs.writeFileSync(
      path.join(bulkDir, `mod_${String(i).padStart(3, "0")}.ts`),
      `export const n = ${i};\n`,
      "utf8",
    );
  }
  fs.writeFileSync(
    path.join(bulkDir, "zzzz_checkout_billing.ts"),
    "export function charge() { return true; }\n",
    "utf8",
  );

  store.savePreferences({ strictNoRepoReads: true });
  const prepared = await drafts.prepareTranslation({
    projectId,
    rawText:
      "fix zzzz_checkout_billing with postgres://u:mySuperSecret99@db.local/app",
    depth: "quick_fix",
    goldfishMode: "off",
  });

  assert.doesNotMatch(prepared.draft.rawText, /mySuperSecret99/);
  assert.doesNotMatch(prepared.translatorPrompt, /mySuperSecret99/);
  assert.match(prepared.translatorPrompt, /STRICT UNTRUSTED-REPO MODE/i);
  assert.ok(
    prepared.draft.matchedFiles.includes("src/modules/zzzz_checkout_billing.ts"),
    `Expected zzzz_checkout_billing.ts in matchedFiles: ${JSON.stringify(prepared.draft.matchedFiles)}`,
  );
});
