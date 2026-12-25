import type { App as McpApp } from "@modelcontextprotocol/ext-apps";
import type {
  DiscoveredProject,
  GlossaryEntry,
  Preferences,
  PrepareGoldfishAuditResult,
  PrepareTranslationInput,
  PrepareTranslationResult,
  ProjectDelta,
  ProjectRecord,
  ReferencedFile,
  TranslationDepth,
  UiDraftRecord,
  UpsertGlossaryInput,
  WorkspaceState,
} from "../shared/types";

const ANTIGRAVITY_MESSAGE_META_KEY = "com.google.antigravity/message";
const ANTIGRAVITY_UI_META_KEY = "com.google.antigravity/ui";
const MAX_CONVERSATION_ID_LENGTH = 256;

export interface HostCapabilitiesSummary {
  canCallTools: boolean;
  canSendMessage: boolean;
  canUpdateContext: boolean;
}

export interface OpenFileResult {
  ok: boolean;
  message?: string;
}

const AnyResultSchema = {
  "~standard": {
    version: 1 as const,
    vendor: "intent-bridge",
    validate: (value: unknown) => ({
      value: (isPlainObject(value) ? value : {}) as Record<string, unknown>,
    }),
  },
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function normalizeConversationId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_CONVERSATION_ID_LENGTH) {
    return null;
  }
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
    return null;
  }
  return trimmed;
}

function readConversationId(meta: unknown): string | null {
  if (!isPlainObject(meta)) return null;

  const messageMeta = meta[ANTIGRAVITY_MESSAGE_META_KEY];
  if (isPlainObject(messageMeta)) {
    const id =
      normalizeConversationId(messageMeta.conversationId) ??
      normalizeConversationId(messageMeta.conversation_id);
    if (id) return id;
  }

  return (
    normalizeConversationId(meta.conversationId) ??
    normalizeConversationId(meta.conversation_id) ??
    normalizeConversationId(meta["com.google.antigravity/conversationId"]) ??
    (isPlainObject(meta.conversation)
      ? normalizeConversationId(meta.conversation.conversationId) ??
        normalizeConversationId(meta.conversation.conversation_id)
      : null)
  );
}

function extractToolText(result: {
  content?: Array<{ type: string; text?: string }>;
}): string {
  const parts: string[] = [];
  for (const block of result.content ?? []) {
    if (block.type === "text" && typeof block.text === "string" && block.text) {
      parts.push(block.text);
    }
  }
  return parts.join("\n").trim();
}

export function getHostCapabilitiesSummary(
  app: McpApp | null,
  isConnected: boolean,
): HostCapabilitiesSummary {
  if (!app || !isConnected) {
    return {
      canCallTools: false,
      canSendMessage: false,
      canUpdateContext: false,
    };
  }
  const caps = app.getHostCapabilities();
  return {
    canCallTools: Boolean(caps?.serverTools),
    canSendMessage: Boolean(caps?.message),
    canUpdateContext: Boolean(caps?.updateModelContext),
  };
}

export async function callTool<T>(
  app: McpApp,
  name: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  if (!app.getHostCapabilities()?.serverTools) {
    throw new Error(`Host does not expose serverTools (cannot call ${name}).`);
  }
  const result = await app.callServerTool({ name, arguments: args });
  if (result.isError) {
    const text = extractToolText(result);
    throw new Error(text || `Tool "${name}" failed.`);
  }
  if (result.structuredContent !== undefined) {
    return result.structuredContent as unknown as T;
  }
  const rawText = extractToolText(result);
  if (!rawText) {
    return {} as T;
  }
  try {
    return JSON.parse(rawText) as T;
  } catch {
    throw new Error(`Tool "${name}" returned an unexpected response.`);
  }
}

export function extractHostWorkspaceRoot(
  ctx: ReturnType<McpApp["getHostContext"]> | unknown,
): string | undefined {
  if (!isPlainObject(ctx)) return undefined;
  const candidates: unknown[] = [
    ctx.workspaceRoot,
    ctx.workspacePath,
    ctx.projectRoot,
    ctx.cwd,
    ctx.rootUri,
  ];
  if (Array.isArray(ctx.workspaceFolders) && ctx.workspaceFolders.length > 0) {
    const first = ctx.workspaceFolders[0];
    if (typeof first === "string") {
      candidates.push(first);
    } else if (isPlainObject(first)) {
      candidates.push(first.uri, first.path);
    }
  }
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim().length > 0) {
      return candidate.trim();
    }
  }
  return undefined;
}

export function getWorkspaceState(
  app: McpApp,
  projectId?: string,
  detectedWorkspaceRoot?: string,
): Promise<WorkspaceState> {
  const args: Record<string, unknown> = {};
  if (projectId) args.projectId = projectId;
  if (detectedWorkspaceRoot) args.detectedWorkspaceRoot = detectedWorkspaceRoot;
  return callTool<WorkspaceState>(app, "get_workspace_state", args);
}

export function selectProject(
  app: McpApp,
  projectRoot: string,
): Promise<
  WorkspaceState & {
    projectId: string;
    canonicalRoot: string;
    egmBootstrapCommand: string;
  }
> {
  return callTool(app, "select_project", { projectRoot });
}

export function discoverProjects(
  app: McpApp,
  detectedWorkspaceRoot?: string,
  forceRefresh?: boolean,
): Promise<{
  activeWorkspaceRoots: string[];
  discoveredProjects: DiscoveredProject[];
  canPickFolder: boolean;
}> {
  const args: Record<string, unknown> = {};
  if (detectedWorkspaceRoot) args.detectedWorkspaceRoot = detectedWorkspaceRoot;
  if (forceRefresh) args.forceRefresh = true;
  return callTool(app, "discover_projects", args);
}

export function pickProjectFolder(
  app: McpApp,
  defaultLocation?: string,
): Promise<
  | { cancelled: true }
  | (WorkspaceState & {
      cancelled: false;
      projectId: string;
      canonicalRoot: string;
      egmBootstrapCommand: string;
    })
> {
  return callTool(
    app,
    "pick_project_folder",
    defaultLocation ? { defaultLocation } : {},
  );
}

export function saveProductContext(
  app: McpApp,
  projectId: string,
  productNote: string,
  writeToRepo: boolean,
): Promise<{
  project: ProjectRecord;
  wroteToRepo: boolean;
  contextPath?: string;
}> {
  return callTool(app, "save_product_context", {
    projectId,
    productNote,
    writeToRepo,
  });
}

export function refreshProjectScan(
  app: McpApp,
  projectId: string,
): Promise<{ project: ProjectRecord; delta: ProjectDelta }> {
  return callTool(app, "refresh_project_scan", { projectId });
}

export function prepareTranslation(
  app: McpApp,
  input: PrepareTranslationInput,
): Promise<PrepareTranslationResult> {
  const args: Record<string, unknown> = {
    projectId: input.projectId,
    rawText: input.rawText,
  };
  if (input.depth !== undefined) args.depth = input.depth;
  if (input.goldfishMode !== undefined) args.goldfishMode = input.goldfishMode;
  if (input.replyToDraftId !== undefined) {
    args.replyToDraftId = input.replyToDraftId;
  }
  if (input.activeWorkspaceRoot !== undefined) {
    args.activeWorkspaceRoot = input.activeWorkspaceRoot;
  }
  return callTool<PrepareTranslationResult>(app, "prepare_translation", args);
}

export function prepareGoldfishAudit(
  app: McpApp,
  draftId: string,
): Promise<PrepareGoldfishAuditResult> {
  return callTool<PrepareGoldfishAuditResult>(app, "prepare_goldfish_audit", {
    draftId,
  });
}

export function attachDraftConversation(
  app: McpApp,
  draftId: string,
  conversationId: string,
  pass: "translate" | "goldfish",
): Promise<{ draft: UiDraftRecord }> {
  return callTool(app, "attach_draft_conversation", {
    draftId,
    conversationId,
    pass,
  });
}

export function getTranslationStatus(
  app: McpApp,
  draftId: string,
): Promise<{ draft: UiDraftRecord }> {
  return callTool(app, "get_translation_status", { draftId });
}

export function cancelTranslation(
  app: McpApp,
  draftId: string,
): Promise<{ draft: UiDraftRecord }> {
  return callTool(app, "cancel_translation", { draftId });
}

export function updateDraftText(
  app: McpApp,
  draftId: string,
  seniorPrompt: string,
): Promise<{ draft: UiDraftRecord }> {
  return callTool(app, "update_draft_text", { draftId, seniorPrompt });
}

export function listGlossary(
  app: McpApp,
  projectId?: string,
): Promise<{ entries: GlossaryEntry[] }> {
  return callTool(app, "list_glossary", projectId ? { projectId } : {});
}

export function upsertGlossaryEntry(
  app: McpApp,
  input: UpsertGlossaryInput,
): Promise<{ entry: GlossaryEntry }> {
  const args: Record<string, unknown> = {
    rawPhrase: input.rawPhrase,
    engineeringMeaning: input.engineeringMeaning,
    kind: input.kind,
    scope: input.scope,
  };
  if (input.id !== undefined) args.id = input.id;
  if (input.projectId !== undefined) args.projectId = input.projectId;
  return callTool(app, "upsert_glossary_entry", args);
}

export function deleteGlossaryEntry(
  app: McpApp,
  id: string,
): Promise<{ deleted: boolean; id: string }> {
  return callTool(app, "delete_glossary_entry", { id });
}

export function savePreferences(
  app: McpApp,
  patch: Partial<Preferences>,
): Promise<{ preferences: Preferences }> {
  return callTool(app, "save_preferences", { ...patch });
}

export function exportContextPack(
  app: McpApp,
  input: {
    projectId: string;
    rawText: string;
    depth?: TranslationDepth;
  },
): Promise<{ contextPack: string; matchedFiles: string[] }> {
  const args: Record<string, unknown> = {
    projectId: input.projectId,
    rawText: input.rawText,
  };
  if (input.depth !== undefined) args.depth = input.depth;
  return callTool(app, "export_context_pack", args);
}

export async function sendBackgroundPrompt(
  app: McpApp,
  text: string,
): Promise<{ conversationId: string | null }> {
  if (!app.getHostCapabilities()?.message) {
    throw new Error("Host does not expose the message capability.");
  }
  const messageParams = {
    role: "user" as const,
    content: [{ type: "text" as const, text }],
    _meta: {
      [ANTIGRAVITY_MESSAGE_META_KEY]: { target: "new" },
    },
  } as unknown as Parameters<McpApp["sendMessage"]>[0];

  const result = await app.sendMessage(messageParams);
  if (result.isError) {
    throw new Error("Host rejected background translation message.");
  }
  return {
    conversationId: readConversationId(result._meta),
  };
}

export function formatOutgoingPrompt(
  seniorPrompt: string,
  referencedFiles: ReferencedFile[],
  includeFiles: boolean,
): string {
  const body = seniorPrompt.trim();
  if (!includeFiles) return body;
  const verified = referencedFiles.filter((file) => file.verified);
  if (verified.length === 0) return body;
  const footer = verified
    .map((file) => (file.reason.trim() ? `- \`${file.path}\` — ${file.reason.trim()}` : `- \`${file.path}\``))
    .join("\n");
  return `${body}\n\nReferenced files:\n${footer}`;
}

export async function sendToActiveChat(
  app: McpApp,
  seniorPrompt: string,
  referencedFiles: ReferencedFile[],
  includeFiles: boolean,
): Promise<void> {
  if (!app.getHostCapabilities()?.message) {
    throw new Error("Chat sending is unavailable in this view.");
  }
  const text = formatOutgoingPrompt(seniorPrompt, referencedFiles, includeFiles);
  const result = await app.sendMessage({
    role: "user",
    content: [{ type: "text", text }],
  });
  if (result.isError) {
    throw new Error("Host rejected sending prompt to active chat.");
  }
}

export async function sendRawFallbackToChat(
  app: McpApp,
  fallbackPrompt: string,
): Promise<void> {
  if (!app.getHostCapabilities()?.message) {
    throw new Error("Chat sending is unavailable in this view.");
  }
  const result = await app.sendMessage({
    role: "user",
    content: [{ type: "text", text: fallbackPrompt }],
  });
  if (result.isError) {
    throw new Error("Host rejected fallback message.");
  }
}

export async function attachContextPill(
  app: McpApp,
  draft: UiDraftRecord,
  seniorPrompt: string,
  changeSummary: string,
): Promise<void> {
  if (!app.getHostCapabilities()?.updateModelContext) {
    throw new Error("Context pills are unavailable in this view.");
  }
  const result = draft.result;
  const verifiedFiles = (result?.referencedFiles ?? []).filter(
    (file) => file.verified,
  );

  const blocks: Array<Record<string, unknown>> = [
    {
      type: "text",
      text: seniorPrompt.trim(),
      _meta: {
        [ANTIGRAVITY_UI_META_KEY]: {
          label: "Drafted Prompt",
          description: result?.scopeLabel ?? "Senior-level engineering prompt",
          group: { label: "Intent Bridge" },
        },
      },
    },
  ];

  const trimmedSummary = changeSummary.trim();
  if (trimmedSummary) {
    blocks.push({
      type: "text",
      text: trimmedSummary,
      _meta: {
        [ANTIGRAVITY_UI_META_KEY]: {
          label: "Project Changes",
          description: "Recent changes detected since last prompt",
          group: { label: "Intent Bridge" },
        },
      },
    });
  }

  if (verifiedFiles.length > 0) {
    blocks.push({
      type: "text",
      text: verifiedFiles
        .map((file) =>
          file.reason.trim()
            ? `${file.path} — ${file.reason.trim()}`
            : file.path,
        )
        .join("\n"),
      _meta: {
        [ANTIGRAVITY_UI_META_KEY]: {
          label: "Referenced Files",
          description: `${verifiedFiles.length} verified file${verifiedFiles.length === 1 ? "" : "s"}`,
          group: { label: "Intent Bridge" },
        },
      },
    });
  }

  await app.updateModelContext({
    content: blocks as unknown as NonNullable<
      Parameters<McpApp["updateModelContext"]>[0]["content"]
    >,
  });
}

export function pathToFileUri(
  canonicalRoot: string,
  relPath: string,
): string | null {
  if (!canonicalRoot || !relPath || relPath.includes("\0") || canonicalRoot.includes("\0")) {
    return null;
  }
  const normalizedRoot = canonicalRoot.replace(/\\/g, "/").replace(/\/+$/, "");
  const normalizedRel = relPath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!normalizedRel) return null;

  const relSegments = normalizedRel.split("/").filter(Boolean);
  if (relSegments.some((seg) => seg === "." || seg === "..")) {
    return null;
  }

  const isWindowsDrive = /^[a-zA-Z]:/.test(normalizedRoot);
  const rootSegments = normalizedRoot.split("/").filter(Boolean);
  const allSegments = [...rootSegments, ...relSegments].map((segment, index) => {
    if (index === 0 && isWindowsDrive && /^[a-zA-Z]:$/.test(segment)) {
      return segment;
    }
    return encodeURIComponent(segment);
  });

  if (isWindowsDrive) {
    return `file:///${allSegments.join("/")}`;
  }
  if (!normalizedRoot.startsWith("/")) {
    return null;
  }
  return `file:///${allSegments.join("/")}`;
}

export async function openFileInSidePane(
  app: McpApp,
  canonicalRoot: string,
  relPath: string,
): Promise<OpenFileResult> {
  const uri = pathToFileUri(canonicalRoot, relPath);
  if (!uri) {
    return { ok: false, message: "Cannot open an invalid file path." };
  }
  try {
    const response = (await app.request(
      {
        method: "com.google.antigravity/toggle-aux-pane",
        params: { tabType: "fileView", uri },
      },
      AnyResultSchema,
    )) as { isError?: boolean } | undefined;
    if (response?.isError) {
      return {
        ok: false,
        message: "File preview is unavailable in this host view.",
      };
    }
    return { ok: true };
  } catch (err) {
    const code = isPlainObject(err) ? err.code : undefined;
    const message = err instanceof Error ? err.message : String(err);
    if (code === -32601 || /not found|unsupported|method/i.test(message)) {
      return {
        ok: false,
        message: "File preview is unavailable in this host view.",
      };
    }
    return {
      ok: false,
      message: "Could not open file in side pane.",
    };
  }
}

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall back to execCommand below for restricted sandbox iframes.
  }

  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    textarea.style.pointerEvents = "none";
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}
