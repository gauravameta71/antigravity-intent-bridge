import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";

import { createIntentBridgeServer } from "../src/server/server.js";

const APP_URI = "ui://intent-bridge/app.html";

const MODEL_ONLY_TOOLS = [
  "save_translation_result",
  "save_goldfish_audit",
] as const;

const APP_ONLY_TOOLS = [
  "get_workspace_state",
  "select_project",
  "discover_projects",
  "pick_project_folder",
  "save_product_context",
  "refresh_project_scan",
  "prepare_translation",
  "prepare_goldfish_audit",
  "attach_draft_conversation",
  "get_translation_status",
  "cancel_translation",
  "update_draft_text",
  "list_glossary",
  "upsert_glossary_entry",
  "delete_glossary_entry",
  "save_preferences",
  "export_context_pack",
] as const;

const EXPECTED_TOOLS = [
  "open_intent_bridge",
  ...MODEL_ONLY_TOOLS,
  ...APP_ONLY_TOOLS,
].sort();

function makeTempDir(t: test.TestContext, prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function createSampleRepo(t: test.TestContext): {
  root: string;
  canonicalRoot: string;
  outsideDir: string;
} {
  const root = makeTempDir(t, "ib-server-repo-");
  const outsideDir = makeTempDir(t, "ib-server-outside-");
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({ name: "sample-app", dependencies: { typescript: "^5.0.0" } }),
    "utf8",
  );
  fs.writeFileSync(
    path.join(root, "README.md"),
    "# Sample App\nA minimal repo for Intent Bridge server tests.\n",
    "utf8",
  );
  fs.writeFileSync(
    path.join(root, "src", "auth.ts"),
    "export function login(user: string) {\n  return Boolean(user);\n}\n",
    "utf8",
  );
  fs.writeFileSync(
    path.join(outsideDir, "secret.md"),
    "do not overwrite\n",
    "utf8",
  );
  return {
    root,
    canonicalRoot: fs.realpathSync(root),
    outsideDir: fs.realpathSync(outsideDir),
  };
}

async function createConnectedFixture(
  t: test.TestContext,
  opts?: { appHtmlContent?: string; enableEnvAutoDetect?: boolean },
) {
  const baseDir = makeTempDir(t, "ib-server-data-");
  const dataDir = path.join(baseDir, "data");
  const htmlPath = path.join(baseDir, "app.html");
  fs.writeFileSync(
    htmlPath,
    opts?.appHtmlContent ?? "<!doctype html><html><body>Intent Bridge Test UI</body></html>",
    "utf8",
  );

  const { server, dispose } = createIntentBridgeServer({
    dataDir,
    appHtmlPath: htmlPath,
    enableEnvAutoDetect: opts?.enableEnvAutoDetect ?? false,
  });

  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "intent-bridge-test", version: "0.1.0" });

  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);

  t.after(async () => {
    await client.close().catch(() => {});
    await server.close().catch(() => {});
    dispose();
  });

  return { client, server, dataDir, htmlPath, baseDir };
}

function parseJsonResult(result: Awaited<ReturnType<Client["callTool"]>>) {
  assert.notEqual(
    result.isError,
    true,
    `Expected tool call to succeed, got error: ${JSON.stringify(result.content)}`,
  );
  if (result.structuredContent && typeof result.structuredContent === "object") {
    return result.structuredContent as Record<string, unknown>;
  }
  const first = result.content?.[0];
  assert.ok(first && first.type === "text", "Expected text content block");
  return JSON.parse(first.text) as Record<string, unknown>;
}

function extractCallbackToken(promptText: string): string {
  const match = /Callback token:\s*([a-f0-9]+)/i.exec(promptText);
  assert.ok(match, `Expected callback token in prompt:\n${promptText}`);
  return match[1];
}

function assertNoTokenLeak(value: unknown, label: string): void {
  const serialized = JSON.stringify(value);
  assert.equal(
    serialized.includes("callbackToken"),
    false,
    `${label} must not leak callbackToken`,
  );
  assert.equal(
    serialized.includes("goldfishCallbackToken"),
    false,
    `${label} must not leak goldfishCallbackToken`,
  );
}

test("registers exact 20 tools with expected _meta.ui visibility and removes spike tools", async (t) => {
  const { client } = await createConnectedFixture(t);
  const { tools } = await client.listTools();

  const names = tools.map((tool) => tool.name).sort();
  assert.deepEqual(names, EXPECTED_TOOLS);
  assert.equal(tools.length, 20);
  assert.equal(names.includes("spike_prepare"), false);
  assert.equal(names.includes("spike_status"), false);
  assert.equal(names.includes("spike_record"), false);

  const serverVersion = client.getServerVersion();
  assert.equal(serverVersion?.name, "intent-bridge_bridge");

  const openTool = tools.find((tool) => tool.name === "open_intent_bridge");
  assert.ok(openTool);
  const openMeta = openTool._meta as Record<string, unknown> | undefined;
  assert.ok(openMeta);
  const openUiMeta = openMeta.ui as Record<string, unknown> | undefined;
  assert.equal(openUiMeta?.resourceUri, APP_URI);
  assert.equal(openUiMeta?.visibility, undefined);

  const agMeta = openMeta["com.google.antigravity/ui"] as
    | { entrypoints?: Array<Record<string, unknown>> }
    | undefined;
  assert.ok(agMeta?.entrypoints);
  assert.deepEqual(agMeta.entrypoints, [
    {
      type: "aux_pane",
      title: "Intent Bridge",
      hideFloatingComposer: true,
    },
    { type: "global", title: "Intent Bridge" },
  ]);

  for (const name of MODEL_ONLY_TOOLS) {
    const tool = tools.find((item) => item.name === name);
    assert.ok(tool, `Missing model-only tool ${name}`);
    const uiMeta = (tool._meta as Record<string, unknown> | undefined)?.ui as
      | Record<string, unknown>
      | undefined;
    assert.deepEqual(uiMeta?.visibility, ["model"], `${name} visibility`);
  }

  for (const name of APP_ONLY_TOOLS) {
    const tool = tools.find((item) => item.name === name);
    assert.ok(tool, `Missing app-only tool ${name}`);
    const uiMeta = (tool._meta as Record<string, unknown> | undefined)?.ui as
      | Record<string, unknown>
      | undefined;
    assert.deepEqual(uiMeta?.visibility, ["app"], `${name} visibility`);
  }
});

test("open_intent_bridge({}) succeeds with empty input and returns compact payload under 64 KB", async (t) => {
  const { client } = await createConnectedFixture(t);
  const result = await client.callTool({
    name: "open_intent_bridge",
    arguments: {},
  });
  const payload = parseJsonResult(result);
  assert.equal(payload.hasProject, false);
  assert.ok(
    payload.archiveStatus === "active" ||
      payload.archiveStatus === "unavailable",
  );
  assert.ok(Buffer.byteLength(JSON.stringify(result), "utf8") < 64 * 1024);

  const repo = createSampleRepo(t);
  const withProject = await client.callTool({
    name: "open_intent_bridge",
    arguments: {
      projectRoot: repo.root,
      initialPrompt: "fix authh login check",
    },
  });
  const projectPayload = parseJsonResult(withProject);
  assert.equal(projectPayload.hasProject, true);
  assert.equal(projectPayload.canonicalRoot, repo.canonicalRoot);
  assert.equal(projectPayload.initialPrompt, "fix authh login check");
  assert.equal(projectPayload.isGitRepo, false);
  assert.equal(typeof projectPayload.projectId, "string");
  assert.equal(typeof projectPayload.changedCount, "number");
  assert.ok(Buffer.byteLength(JSON.stringify(withProject), "utf8") < 64 * 1024);
});

test("end-to-end deep Goldfish flow redacts tokens and restores mid-translation state on reopen", async (t) => {
  const { client } = await createConnectedFixture(t);
  const repo = createSampleRepo(t);

  const selected = parseJsonResult(
    await client.callTool({
      name: "select_project",
      arguments: { projectRoot: repo.root },
    }),
  );
  const projectId = selected.projectId as string;
  assert.ok(projectId);
  assert.equal(
    selected.egmBootstrapCommand,
    `/egm:egm-bootstrap path="${repo.canonicalRoot}" target_filename="EGM.md"`,
  );

  const prepared = parseJsonResult(
    await client.callTool({
      name: "prepare_translation",
      arguments: {
        projectId,
        rawText: "wtf fix authh login validation cleanly",
        depth: "match_scope",
        goldfishMode: "deep",
      },
    }),
  );
  assertNoTokenLeak(prepared.draft, "prepare_translation.draft");
  const draft = prepared.draft as { draftId: string; status: string };
  assert.equal(draft.status, "pending");
  const translatorPrompt = prepared.translatorPrompt as string;
  assert.ok(translatorPrompt.includes("save_translation_result"));
  const pass1Token = extractCallbackToken(translatorPrompt);

  const attached1 = parseJsonResult(
    await client.callTool({
      name: "attach_draft_conversation",
      arguments: {
        draftId: draft.draftId,
        conversationId: "conv-pass-1",
        pass: "translate",
      },
    }),
  );
  assertNoTokenLeak(attached1, "attach_draft_conversation");

  // Reopening workspace state mid-translation restores the live translating draft.
  const reopened = parseJsonResult(
    await client.callTool({
      name: "get_workspace_state",
      arguments: { projectId },
    }),
  );
  assertNoTokenLeak(reopened, "get_workspace_state");
  const latestMid = reopened.latestDraft as {
    draftId: string;
    status: string;
    translateConversationId?: string;
  };
  assert.equal(latestMid.draftId, draft.draftId);
  assert.equal(latestMid.status, "translating");
  assert.equal(latestMid.translateConversationId, "conv-pass-1");
  assert.equal(
    reopened.egmBootstrapCommand,
    `/egm:egm-bootstrap path="${repo.canonicalRoot}" target_filename="EGM.md"`,
  );

  const savedPass1 = parseJsonResult(
    await client.callTool({
      name: "save_translation_result",
      arguments: {
        draftId: draft.draftId,
        callbackToken: pass1Token,
        understoodSummary: "Harden login input validation in src/auth.ts.",
        correctedInput: "Fix auth login validation cleanly.",
        scopeLabel: "Quick Fix",
        seniorPrompt:
          "Validate user input in `src/auth.ts#login` (reject empty/whitespace strings) and add a unit test.",
        referencedFiles: [
          { path: "src/auth.ts", reason: "Implements login()" },
          { path: "src/missing.ts", reason: "Does not exist" },
        ],
        changeSummary: "Initial scan.",
        confidence: "high",
      },
    }),
  );
  assert.equal(savedPass1.needsDeepGoldfish, true);
  assert.equal(savedPass1.status, "goldfish_pending");

  const auditPrep = parseJsonResult(
    await client.callTool({
      name: "prepare_goldfish_audit",
      arguments: { draftId: draft.draftId },
    }),
  );
  assertNoTokenLeak(auditPrep.draft, "prepare_goldfish_audit.draft");
  const auditPrompt = auditPrep.auditPrompt as string;
  assert.ok(auditPrompt.includes("save_goldfish_audit"));
  const pass2Token = extractCallbackToken(auditPrompt);
  assert.notEqual(pass2Token, pass1Token);

  await client.callTool({
    name: "attach_draft_conversation",
    arguments: {
      draftId: draft.draftId,
      conversationId: "conv-pass-2",
      pass: "goldfish",
    },
  });

  const savedPass2 = parseJsonResult(
    await client.callTool({
      name: "save_goldfish_audit",
      arguments: {
        draftId: draft.draftId,
        callbackToken: pass2Token,
        goldfishFindings: [
          {
            severity: "Nit",
            lens: "readiness",
            note: "Specify whether whitespace-only usernames should return false.",
          },
        ],
        clarifyingQuestions: [],
      },
    }),
  );
  assert.equal(savedPass2.status, "ready");
  assert.equal(savedPass2.goldfishModeUsed, "deep_verified");

  const statusPayload = parseJsonResult(
    await client.callTool({
      name: "get_translation_status",
      arguments: { draftId: draft.draftId },
    }),
  );
  assertNoTokenLeak(statusPayload, "get_translation_status");
  const finalDraft = statusPayload.draft as {
    status: string;
    goldfishModeUsed: string;
    result: {
      referencedFiles: Array<{ path: string; verified: boolean }>;
      goldfishFindings: Array<{ severity: string; lens: string; note: string }>;
    };
  };
  assert.equal(finalDraft.status, "ready");
  assert.equal(finalDraft.goldfishModeUsed, "deep_verified");
  assert.equal(finalDraft.result.referencedFiles[0].verified, true);
  assert.equal(finalDraft.result.referencedFiles[1].verified, false);
  assert.equal(finalDraft.result.goldfishFindings.length, 1);
});

test("save_translation_result returns isError: true on missing seniorPrompt or bad callbackToken", async (t) => {
  const { client } = await createConnectedFixture(t);
  const repo = createSampleRepo(t);
  const selected = parseJsonResult(
    await client.callTool({
      name: "select_project",
      arguments: { projectRoot: repo.root },
    }),
  );
  const projectId = selected.projectId as string;
  const prepared = parseJsonResult(
    await client.callTool({
      name: "prepare_translation",
      arguments: {
        projectId,
        rawText: "fix auth bug",
      },
    }),
  );
  const draftId = (prepared.draft as { draftId: string }).draftId;
  const validToken = extractCallbackToken(prepared.translatorPrompt as string);

  const missingPromptRes = await client.callTool({
    name: "save_translation_result",
    arguments: {
      draftId,
      callbackToken: validToken,
      understoodSummary: "Fix auth bug.",
      correctedInput: "Fix auth bug.",
      scopeLabel: "Quick Fix",
    },
  });
  assert.equal(missingPromptRes.isError, true);

  const badTokenRes = await client.callTool({
    name: "save_translation_result",
    arguments: {
      draftId,
      callbackToken: "deadbeef0000",
      understoodSummary: "Fix auth bug.",
      correctedInput: "Fix auth bug.",
      scopeLabel: "Quick Fix",
      seniorPrompt: "Fix auth bug in src/auth.ts.",
    },
  });
  assert.equal(badTokenRes.isError, true);

  // Server remains healthy afterwards.
  const statusRes = parseJsonResult(
    await client.callTool({
      name: "get_translation_status",
      arguments: { draftId },
    }),
  );
  assert.equal((statusRes.draft as { status: string }).status, "pending");
});

test("save_product_context writes only .intent-bridge/context.md and rejects symlinks", async (t) => {
  const { client } = await createConnectedFixture(t);
  const repo = createSampleRepo(t);
  const authPath = path.join(repo.canonicalRoot, "src", "auth.ts");
  const readmePath = path.join(repo.canonicalRoot, "README.md");
  const authBefore = fs.readFileSync(authPath, "utf8");
  const readmeBefore = fs.readFileSync(readmePath, "utf8");

  const selected = parseJsonResult(
    await client.callTool({
      name: "select_project",
      arguments: { projectRoot: repo.root },
    }),
  );
  const projectId = selected.projectId as string;

  const saved = parseJsonResult(
    await client.callTool({
      name: "save_product_context",
      arguments: {
        projectId,
        productNote: "B2B authentication SDK focused on low-latency checks.",
        writeToRepo: true,
      },
    }),
  );
  assert.equal(saved.wroteToRepo, true);

  const contextFile = path.join(
    repo.canonicalRoot,
    ".intent-bridge",
    "context.md",
  );
  assert.equal(fs.existsSync(contextFile), true);
  assert.match(
    fs.readFileSync(contextFile, "utf8"),
    /B2B authentication SDK focused on low-latency checks\./,
  );
  assert.equal(fs.readFileSync(authPath, "utf8"), authBefore);
  assert.equal(fs.readFileSync(readmePath, "utf8"), readmeBefore);

  const topEntries = fs.readdirSync(repo.canonicalRoot).sort();
  assert.deepEqual(topEntries, [
    ".intent-bridge",
    "README.md",
    "package.json",
    "src",
  ]);
  const project = saved.project as {
    userProductNote?: string;
    brief: { productContext: string | null };
  };
  assert.equal(
    project.userProductNote,
    "B2B authentication SDK focused on low-latency checks.",
  );
  assert.match(project.brief.productContext ?? "", /B2B authentication SDK/);

  // Reject symlinked .intent-bridge/context.md.
  const targetOutside = path.join(repo.outsideDir, "secret.md");
  fs.rmSync(contextFile);
  fs.symlinkSync(targetOutside, contextFile);
  const symlinkFileRes = await client.callTool({
    name: "save_product_context",
    arguments: {
      projectId,
      productNote: "evil overwrite",
      writeToRepo: true,
    },
  });
  assert.equal(symlinkFileRes.isError, true);
  assert.equal(fs.readFileSync(targetOutside, "utf8"), "do not overwrite\n");

  // Reject symlinked .intent-bridge directory.
  fs.rmSync(path.join(repo.canonicalRoot, ".intent-bridge"), {
    recursive: true,
    force: true,
  });
  fs.symlinkSync(
    repo.outsideDir,
    path.join(repo.canonicalRoot, ".intent-bridge"),
  );
  const symlinkDirRes = await client.callTool({
    name: "save_product_context",
    arguments: {
      projectId,
      productNote: "evil dir overwrite",
      writeToRepo: true,
    },
  });
  assert.equal(symlinkDirRes.isError, true);
  assert.equal(
    fs.existsSync(path.join(repo.outsideDir, "context.md")),
    false,
  );
});

test("glossary, preferences, refresh, update_draft_text, and cancel_translation work end-to-end", async (t) => {
  const { client } = await createConnectedFixture(t);
  const repo = createSampleRepo(t);
  const selected = parseJsonResult(
    await client.callTool({
      name: "select_project",
      arguments: { projectRoot: repo.root },
    }),
  );
  const projectId = selected.projectId as string;

  // Fallback to lastProjectId when projectId is omitted.
  const ws = parseJsonResult(
    await client.callTool({
      name: "get_workspace_state",
      arguments: {},
    }),
  );
  assert.equal(
    (ws.activeProject as { projectId: string }).projectId,
    projectId,
  );

  // Refresh scan picks up a newly added file.
  fs.writeFileSync(
    path.join(repo.canonicalRoot, "src", "tokens.ts"),
    "export const TTL = 30;\n",
    "utf8",
  );
  const refreshed = parseJsonResult(
    await client.callTool({
      name: "refresh_project_scan",
      arguments: { projectId },
    }),
  );
  assert.ok(
    (refreshed.project as { brief: { folderMap: string[] } }).brief.folderMap.includes(
      "src/tokens.ts",
    ),
  );

  // Glossary CRUD.
  const initialGlossary = parseJsonResult(
    await client.callTool({
      name: "list_glossary",
      arguments: { projectId },
    }),
  );
  const initialEntries = initialGlossary.entries as Array<{ id: string }>;
  assert.ok(initialEntries.length >= 6);

  const upserted = parseJsonResult(
    await client.callTool({
      name: "upsert_glossary_entry",
      arguments: {
        rawPhrase: "tighten login",
        engineeringMeaning: "enforce input validation and rate limiting in src/auth.ts",
        kind: "phrase",
        scope: "project",
        projectId,
      },
    }),
  );
  const entryId = (upserted.entry as { id: string }).id;
  assert.ok(entryId);

  const deleted = parseJsonResult(
    await client.callTool({
      name: "delete_glossary_entry",
      arguments: { id: entryId },
    }),
  );
  assert.equal(deleted.deleted, true);

  // Preferences bounds validation.
  const savedPrefs = parseJsonResult(
    await client.callTool({
      name: "save_preferences",
      arguments: {
        autoArchiveTranslator: false,
        strictNoRepoReads: true,
        defaultDepth: "senior_spec",
        timeoutSeconds: 120,
      },
    }),
  );
  assert.deepEqual(savedPrefs.preferences, {
    autoArchiveTranslator: false,
    autoFollowWorkspace: true,
    strictNoRepoReads: true,
    defaultDepth: "senior_spec",
    defaultGoldfishMode: "auto",
    timeoutSeconds: 120,
  });

  // Zero-quota export_context_pack redacts secrets and returns matched files.
  const contextPackRes = parseJsonResult(
    await client.callTool({
      name: "export_context_pack",
      arguments: {
        projectId,
        rawText: "fix auth login using postgres://u:topsecret99@db.local/app",
      },
    }),
  );
  assert.match(contextPackRes.contextPack as string, /src\/auth\.ts/);
  assert.doesNotMatch(contextPackRes.contextPack as string, /topsecret99/);

  const badPrefs = await client.callTool({
    name: "save_preferences",
    arguments: { timeoutSeconds: 5 },
  });
  assert.equal(badPrefs.isError, true);

  // Cancel & update_draft_text.
  const cancelPrep = parseJsonResult(
    await client.callTool({
      name: "prepare_translation",
      arguments: { projectId, rawText: "cancel me please", goldfishMode: "off" },
    }),
  );
  const cancelDraftId = (cancelPrep.draft as { draftId: string }).draftId;
  const cancelled = parseJsonResult(
    await client.callTool({
      name: "cancel_translation",
      arguments: { draftId: cancelDraftId },
    }),
  );
  assertNoTokenLeak(cancelled, "cancel_translation");
  assert.equal((cancelled.draft as { status: string }).status, "cancelled");

  const editPrep = parseJsonResult(
    await client.callTool({
      name: "prepare_translation",
      arguments: { projectId, rawText: "edit me", goldfishMode: "off" },
    }),
  );
  const editDraftId = (editPrep.draft as { draftId: string }).draftId;
  const editToken = extractCallbackToken(editPrep.translatorPrompt as string);
  parseJsonResult(
    await client.callTool({
      name: "save_translation_result",
      arguments: {
        draftId: editDraftId,
        callbackToken: editToken,
        understoodSummary: "Update login logic.",
        correctedInput: "Edit login logic.",
        scopeLabel: "Quick Fix",
        seniorPrompt: "Initial prompt.",
      },
    }),
  );
  const edited = parseJsonResult(
    await client.callTool({
      name: "update_draft_text",
      arguments: {
        draftId: editDraftId,
        seniorPrompt: "Updated senior prompt.",
      },
    }),
  );
  assertNoTokenLeak(edited, "update_draft_text");
  assert.equal(
    (edited.draft as { result: { seniorPrompt: string } }).result.seniorPrompt,
    "Updated senior prompt.",
  );
});

test("readResource serves ui://intent-bridge/app.html with mcp-app MIME type and respects INTENT_BRIDGE_APP_HTML", async (t) => {
  const { client, baseDir } = await createConnectedFixture(t, {
    appHtmlContent: "<!doctype html><html><body>Default App HTML</body></html>",
  });

  const prevOverride = process.env.INTENT_BRIDGE_APP_HTML;
  delete process.env.INTENT_BRIDGE_APP_HTML;
  t.after(() => {
    if (prevOverride === undefined) {
      delete process.env.INTENT_BRIDGE_APP_HTML;
    } else {
      process.env.INTENT_BRIDGE_APP_HTML = prevOverride;
    }
  });

  const defaultRes = await client.readResource({ uri: APP_URI });
  assert.equal(defaultRes.contents.length, 1);
  const defaultContent = defaultRes.contents[0];
  assert.equal(defaultContent.mimeType, "text/html;profile=mcp-app");
  assert.equal(
    (defaultContent._meta as { ui?: { prefersBorder?: boolean } } | undefined)?.ui
      ?.prefersBorder,
    false,
  );
  assert.ok("text" in defaultContent);
  assert.match(defaultContent.text, /Default App HTML/);

  const overridePath = path.join(baseDir, "override.html");
  fs.writeFileSync(
    overridePath,
    "<!doctype html><html><body>Override App HTML</body></html>",
    "utf8",
  );
  process.env.INTENT_BRIDGE_APP_HTML = overridePath;

  const overrideRes = await client.readResource({ uri: APP_URI });
  const overrideContent = overrideRes.contents[0];
  assert.equal(overrideContent.mimeType, "text/html;profile=mcp-app");
  assert.ok("text" in overrideContent);
  assert.match(overrideContent.text, /Override App HTML/);
});

test("get_workspace_state auto-binds detectedWorkspaceRoot, respects manual switch, and discover_projects surfaces active roots", async (t) => {
  const { client } = await createConnectedFixture(t);
  const repoA = createSampleRepo(t);
  const repoB = createSampleRepo(t);

  // First open with detectedWorkspaceRoot auto-binds repoA.
  const ws1 = parseJsonResult(
    await client.callTool({
      name: "get_workspace_state",
      arguments: { detectedWorkspaceRoot: repoA.root },
    }),
  );
  assert.equal(
    (ws1.activeProject as { canonicalRoot: string }).canonicalRoot,
    repoA.canonicalRoot,
  );
  assert.ok(
    (ws1.detectedWorkspaceRoots as string[]).includes(repoA.canonicalRoot),
  );

  // User manually switches to repoB; polling with same detectedWorkspaceRoot must NOT snap back to repoA.
  await client.callTool({
    name: "select_project",
    arguments: { projectRoot: repoB.root },
  });
  const ws2 = parseJsonResult(
    await client.callTool({
      name: "get_workspace_state",
      arguments: { detectedWorkspaceRoot: repoA.root },
    }),
  );
  assert.equal(
    (ws2.activeProject as { canonicalRoot: string }).canonicalRoot,
    repoB.canonicalRoot,
  );

  // discover_projects surfaces detectedWorkspaceRoot with source === 'workspace'.
  const discovered = parseJsonResult(
    await client.callTool({
      name: "discover_projects",
      arguments: { detectedWorkspaceRoot: repoA.root },
    }),
  );
  const projects = discovered.discoveredProjects as Array<{
    canonicalRoot: string;
    source: string;
  }>;
  const match = projects.find((p) => p.canonicalRoot === repoA.canonicalRoot);
  assert.ok(match, "Expected detectedWorkspaceRoot in discover_projects");
  assert.equal(match.source, "workspace");
});
