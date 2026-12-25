import fs, { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  registerAppResource,
  registerAppTool,
  RESOURCE_MIME_TYPE,
} from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import type {
  DraftRecord,
  FileFingerprint,
  HistorySummary,
  ProjectDelta,
  ProjectRecord,
  ProjectSummary,
  WorkspaceState,
} from "../shared/types.js";
import { ConversationArchiver } from "./archive.js";
import {
  canUseNativeFolderPicker,
  detectEnvWorkspaceRoots,
  discoverLocalProjects,
  parseFileUriToPath,
  pickNativeFolderMacOS,
  tryValidateProjectRoot,
} from "./discovery.js";
import { DraftManager, redactDraftForUi } from "./drafts.js";
import {
  buildFileFingerprintMap,
  computeDelta,
  WatcherManager,
} from "./elephant.js";
import { truncateUtf8Bytes } from "./git.js";
import { formatEgmBootstrapCommand } from "./prompts.js";
import {
  redactText,
  validateProjectRoot,
  verifyChildPath,
} from "./redaction.js";
import { computeProjectId, Store } from "./storage.js";

const APP_URI = "ui://intent-bridge/app.html";
const SERVER_NAME = "intent-bridge_bridge";
const SERVER_VERSION = "0.1.0";
const CONTEXT_DIR_NAME = ".intent-bridge";
const CONTEXT_FILE_NAME = "context.md";
const CONTEXT_REL_PATH = `${CONTEXT_DIR_NAME}/${CONTEXT_FILE_NAME}`;
const MAX_INITIAL_PROMPT_BYTES = 32 * 1024;
const MAX_PRODUCT_NOTE_BYTES = 16 * 1024;
const MAX_HISTORY_ITEMS = 50;

const TranslationDepthSchema = z.enum([
  "match_scope",
  "quick_fix",
  "senior_spec",
  "architecture",
]);

const GoldfishModeSchema = z.enum(["auto", "deep", "off"]);

const ScopeLabelSchema = z.enum([
  "Quick Fix",
  "Feature",
  "Refactor",
  "Architecture",
  "Debug",
  "Review",
]);

const ConfidenceLevelSchema = z.enum(["high", "medium", "low"]);

const GoldfishFindingSchema = z.object({
  severity: z.enum(["Blocker", "Major", "Nit"]),
  lens: z.enum(["clarity", "design", "readiness"]),
  note: z.string().trim().min(1).max(2048),
});

const ClarifyingQuestionSchema = z.object({
  question: z.string().trim().min(1).max(1024),
  options: z.array(z.string().trim().min(1).max(256)).max(8),
});

const SuggestedGlossaryEntrySchema = z.object({
  rawPhrase: z.string().trim().min(1).max(256),
  engineeringMeaning: z.string().trim().min(1).max(1024),
  kind: z.enum(["phrase", "typo"]),
});

const ReferencedFileInputSchema = z.object({
  path: z.string().trim().min(1).max(1024),
  reason: z.string().trim().max(1024),
});

function jsonResult<T extends Record<string, unknown>>(payload: T) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(payload) }],
    structuredContent: payload,
  };
}

function errorResult(error: unknown) {
  const message =
    error instanceof Error ? error.message : String(error ?? "Unknown error");
  return {
    isError: true,
    content: [{ type: "text" as const, text: message }],
  };
}

function countProjectChanges(project: ProjectRecord): number {
  const paths = new Set<string>(project.git.dirtyFiles);
  const sinceMs = project.lastPromptSnapshot
    ? Date.parse(project.lastPromptSnapshot.capturedAt)
    : Number.NaN;
  for (const event of project.changeFeed) {
    const eventMs = Date.parse(event.timestamp);
    if (
      Number.isNaN(sinceMs) ||
      (!Number.isNaN(eventMs) && eventMs >= sinceMs)
    ) {
      paths.add(event.path);
    }
  }
  return paths.size;
}

function toProjectSummary(project: ProjectRecord): ProjectSummary {
  return {
    projectId: project.projectId,
    name: project.name,
    canonicalRoot: project.canonicalRoot,
    stack: [...project.brief.stack],
    changedCount: countProjectChanges(project),
    isGitRepo: project.git.isGitRepo,
    lastOpenedAt: project.lastOpenedAt,
  };
}

function toHistorySummary(draft: DraftRecord): HistorySummary {
  const summary: HistorySummary = {
    draftId: draft.draftId,
    projectId: draft.projectId,
    status: draft.status,
    rawText: draft.rawText,
    createdAt: draft.createdAt,
  };
  if (draft.result?.understoodSummary !== undefined) {
    summary.understoodSummary = draft.result.understoodSummary;
  }
  if (draft.result?.scopeLabel !== undefined) {
    summary.scopeLabel = draft.result.scopeLabel;
  }
  if (draft.result?.seniorPrompt !== undefined) {
    summary.seniorPrompt = draft.result.seniorPrompt;
  }
  if (draft.goldfishModeUsed !== undefined) {
    summary.goldfishModeUsed = draft.goldfishModeUsed;
  }
  if (draft.completedAt !== undefined) {
    summary.completedAt = draft.completedAt;
  }
  return summary;
}

function computeDeltaForProject(
  project: ProjectRecord,
  cachedFiles?: Record<string, FileFingerprint> | null,
): ProjectDelta {
  if (!project.lastPromptSnapshot) {
    return computeDelta(
      null,
      {
        capturedAt: project.updatedAt,
        head: project.git.head,
        dirtyFiles: project.git.dirtyFiles,
        files: {},
      },
      project.git,
    );
  }
  const files = cachedFiles ?? buildFileFingerprintMap(project.canonicalRoot);
  return computeDelta(
    project.lastPromptSnapshot,
    {
      capturedAt: new Date().toISOString(),
      head: project.git.head,
      dirtyFiles: project.git.dirtyFiles,
      files,
    },
    project.git,
  );
}

function assertNotSymlinkOrInvalidDir(dirPath: string): "exists" | "missing" {
  try {
    const stat = fs.lstatSync(dirPath);
    if (stat.isSymbolicLink()) {
      throw new Error(
        `Refusing to write through symlinked ${CONTEXT_DIR_NAME} directory.`,
      );
    }
    if (!stat.isDirectory()) {
      throw new Error(
        `${CONTEXT_DIR_NAME} exists and is not a regular directory.`,
      );
    }
    return "exists";
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return "missing";
    }
    throw err;
  }
}

function assertNotSymlinkOrInvalidFile(filePath: string): void {
  try {
    const stat = fs.lstatSync(filePath);
    if (stat.isSymbolicLink()) {
      throw new Error(
        `Refusing to overwrite symlinked ${CONTEXT_REL_PATH}.`,
      );
    }
    if (!stat.isFile()) {
      throw new Error(
        `${CONTEXT_REL_PATH} exists and is not a regular file.`,
      );
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return;
    }
    throw err;
  }
}

function writeContextFileSafely(canonicalRoot: string, note: string): void {
  const preCheck = verifyChildPath(canonicalRoot, CONTEXT_REL_PATH);
  if (!preCheck.safe) {
    throw new Error(`Unsafe target path for ${CONTEXT_REL_PATH}.`);
  }

  const contextDir = path.join(canonicalRoot, CONTEXT_DIR_NAME);
  const contextPath = path.join(contextDir, CONTEXT_FILE_NAME);

  const dirState = assertNotSymlinkOrInvalidDir(contextDir);
  if (dirState === "missing") {
    fs.mkdirSync(contextDir, { recursive: false });
  }
  assertNotSymlinkOrInvalidDir(contextDir);
  assertNotSymlinkOrInvalidFile(contextPath);

  const postCheck = verifyChildPath(canonicalRoot, CONTEXT_REL_PATH);
  if (!postCheck.safe) {
    throw new Error(`Unsafe target path for ${CONTEXT_REL_PATH}.`);
  }

  const content = note ? `${note}\n` : "";
  const openFlags =
    fs.constants.O_WRONLY |
    fs.constants.O_CREAT |
    fs.constants.O_TRUNC |
    (fs.constants.O_NOFOLLOW ?? 0);
  const fd = fs.openSync(contextPath, openFlags, 0o644);
  try {
    fs.writeFileSync(fd, content, "utf8");
  } finally {
    fs.closeSync(fd);
  }
}

function loadAppHtml(appHtmlPath?: string): string {
  const overridePath = process.env.INTENT_BRIDGE_APP_HTML?.trim();
  const serverDir = path.dirname(fileURLToPath(import.meta.url));
  const resolvedPath = overridePath
    ? path.resolve(overridePath)
    : appHtmlPath
      ? path.resolve(appHtmlPath)
      : path.resolve(serverDir, "../ui/index.html");
  return readFileSync(resolvedPath, "utf8");
}

export function createIntentBridgeServer(opts: {
  dataDir: string;
  appHtmlPath?: string;
  enableEnvAutoDetect?: boolean;
}): { server: McpServer; dispose: () => void } {
  const store = new Store(opts.dataDir);
  const watcher = new WatcherManager(store);
  const archiver = new ConversationArchiver();
  const drafts = new DraftManager(store, watcher, archiver);
  const enableEnvAutoDetect = opts.enableEnvAutoDetect ?? true;
  let lastObservedWorkspaceRoot: string | null = null;

  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    { capabilities: { tools: {}, resources: {} } },
  );

  async function detectLiveWorkspaceRoots(
    hintWorkspaceRoot?: string,
  ): Promise<string[]> {
    const roots: string[] = [];
    const seen = new Set<string>();
    const add = (raw?: string | null) => {
      if (!raw) return;
      const parsed = parseFileUriToPath(raw);
      if (!parsed) return;
      const canonical = tryValidateProjectRoot(parsed);
      if (!canonical || seen.has(canonical)) return;
      seen.add(canonical);
      roots.push(canonical);
    };

    add(hintWorkspaceRoot);

    try {
      const caps = server.server.getClientCapabilities();
      if (caps?.roots) {
        const res = await server.server.listRoots(undefined, { timeout: 1500 });
        for (const root of res.roots ?? []) {
          add(root.uri);
        }
      }
    } catch {
      // Host may not support roots/list or may time out; continue silently.
    }

    if (enableEnvAutoDetect) {
      for (const envRoot of detectEnvWorkspaceRoots()) {
        add(envRoot);
      }
    }

    return roots;
  }

  function resolveActiveProject(
    requestedProjectId?: string,
  ): ProjectRecord | null {
    if (requestedProjectId !== undefined) {
      return store.getProject(requestedProjectId);
    }
    const state = store.getState();
    if (state.lastProjectId) {
      const last = store.getProject(state.lastProjectId);
      if (last) {
        return last;
      }
    }
    return store.listProjects()[0] ?? null;
  }

  async function autoBindWorkspaceIfNeeded(
    detectedRoots: string[],
    explicitProjectId?: string,
  ): Promise<ProjectRecord | null> {
    if (explicitProjectId !== undefined) {
      return resolveActiveProject(explicitProjectId);
    }
    const current = resolveActiveProject();
    const primaryWorkspace = detectedRoots[0] ?? null;
    if (!primaryWorkspace) {
      return current;
    }

    const workspaceChanged = primaryWorkspace !== lastObservedWorkspaceRoot;
    lastObservedWorkspaceRoot = primaryWorkspace;

    const shouldAutoBind =
      current === null ||
      (store.getPreferences().autoFollowWorkspace &&
        workspaceChanged &&
        current.canonicalRoot !== primaryWorkspace);

    if (!shouldAutoBind) {
      return current;
    }

    const projectId = computeProjectId(primaryWorkspace);
    const bound = await watcher.ensureWatching(projectId, primaryWorkspace);
    store.setLastProjectId(projectId);
    return bound;
  }

  function buildWorkspaceState(
    requestedProjectId?: string,
    detectedWorkspaceRoots: string[] = [],
  ): WorkspaceState {
    const projects = store.listProjects();
    const activeProject = resolveActiveProject(requestedProjectId);
    const recentProjects = projects.map(toProjectSummary);
    const delta = activeProject
      ? computeDeltaForProject(
          activeProject,
          watcher.getCachedFingerprints(activeProject.projectId),
        )
      : null;
    const latestRaw = activeProject
      ? store.getLatestDraft(activeProject.projectId)
      : null;
    const latestChecked = latestRaw
      ? drafts.expireStaleDraftIfNeeded(latestRaw)
      : null;
    const history = activeProject
      ? store
          .listDraftsForProject(activeProject.projectId, MAX_HISTORY_ITEMS)
          .map(toHistorySummary)
      : [];

    const workspace: WorkspaceState = {
      activeProject,
      recentProjects,
      detectedWorkspaceRoots,
      delta,
      latestDraft: latestChecked ? redactDraftForUi(latestChecked) : null,
      history,
      preferences: store.getPreferences(),
      archiveStatus: archiver.getStatus(),
      canPickFolder: canUseNativeFolderPicker(),
    };

    if (activeProject) {
      workspace.egmBootstrapCommand = formatEgmBootstrapCommand(
        activeProject.canonicalRoot,
      );
    }

    return workspace;
  }

  // 1. open_intent_bridge (model + app)
  registerAppTool(
    server,
    "open_intent_bridge",
    {
      title: "Intent Bridge",
      description:
        "Open the Intent Bridge side-pane prompt translator and optionally bind a project root or pre-fill an initial rough prompt.",
      inputSchema: z.object({
        projectRoot: z.string().trim().min(1).max(4096).optional(),
        initialPrompt: z.string().optional(),
      }),
      annotations: { readOnlyHint: true },
      _meta: {
        ui: { resourceUri: APP_URI },
        "com.google.antigravity/ui": {
          entrypoints: [
            {
              type: "aux_pane",
              title: "Intent Bridge",
              hideFloatingComposer: true,
            },
            { type: "global", title: "Intent Bridge" },
          ],
        },
      },
    },
    async (args) => {
      try {
        let activeProject: ProjectRecord | null;
        if (args.projectRoot) {
          const canonicalRoot = validateProjectRoot(args.projectRoot);
          const projectId = computeProjectId(canonicalRoot);
          activeProject = await watcher.ensureWatching(
            projectId,
            canonicalRoot,
          );
          store.setLastProjectId(projectId);
        } else {
          const detectedRoots = await detectLiveWorkspaceRoots();
          activeProject = await autoBindWorkspaceIfNeeded(detectedRoots);
        }

        const initialPrompt =
          args.initialPrompt !== undefined
            ? truncateUtf8Bytes(
                args.initialPrompt,
                MAX_INITIAL_PROMPT_BYTES,
                "… [truncated]",
              )
            : null;

        const payload = {
          hasProject: activeProject !== null,
          projectId: activeProject?.projectId ?? null,
          projectName: activeProject?.name ?? null,
          canonicalRoot: activeProject?.canonicalRoot ?? null,
          stack: activeProject?.brief.stack ?? [],
          changedCount: activeProject ? countProjectChanges(activeProject) : 0,
          isGitRepo: activeProject?.git.isGitRepo ?? false,
          archiveStatus: archiver.getStatus(),
          initialPrompt,
        };
        return jsonResult(payload);
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 2. save_translation_result (model only)
  registerAppTool(
    server,
    "save_translation_result",
    {
      title: "Save Translation Result",
      description:
        "Save the structured senior-level translation produced by the background Intent Bridge translator conversation.",
      inputSchema: z.object({
        draftId: z.string().trim().min(1).max(128),
        callbackToken: z.string().min(1).max(256),
        understoodSummary: z.string().trim().min(1).max(2048),
        correctedInput: z.string().trim().min(1).max(8192),
        scopeLabel: ScopeLabelSchema,
        seniorPrompt: z.string().trim().min(1).max(32768),
        referencedFiles: z.array(ReferencedFileInputSchema).max(40).optional(),
        changeSummary: z.string().max(4096).optional(),
        goldfishFindings: z.array(GoldfishFindingSchema).max(20).optional(),
        clarifyingQuestions: z
          .array(ClarifyingQuestionSchema)
          .max(3)
          .optional(),
        suggestedGlossaryEntries: z
          .array(SuggestedGlossaryEntrySchema)
          .max(10)
          .optional(),
        confidence: ConfidenceLevelSchema.optional(),
      }),
      _meta: { ui: { visibility: ["model"] } },
    },
    async (args) => {
      try {
        const res = await drafts.saveTranslationResult(args);
        return jsonResult({
          ok: true,
          draftId: res.draft.draftId,
          status: res.draft.status,
          needsDeepGoldfish: res.needsDeepGoldfish,
          goldfishModeUsed: res.draft.goldfishModeUsed ?? null,
          archived: res.archived,
        });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 3. save_goldfish_audit (model only)
  registerAppTool(
    server,
    "save_goldfish_audit",
    {
      title: "Save Goldfish Audit",
      description:
        "Save the isolated second-pass Goldfish audit findings and clarifying questions for an Intent Bridge draft.",
      inputSchema: z.object({
        draftId: z.string().trim().min(1).max(128),
        callbackToken: z.string().min(1).max(256),
        goldfishFindings: z.array(GoldfishFindingSchema).max(20).optional(),
        clarifyingQuestions: z
          .array(ClarifyingQuestionSchema)
          .max(3)
          .optional(),
      }),
      _meta: { ui: { visibility: ["model"] } },
    },
    async (args) => {
      try {
        const res = await drafts.saveGoldfishAudit(args);
        return jsonResult({
          ok: true,
          draftId: res.draft.draftId,
          status: res.draft.status,
          goldfishModeUsed: res.draft.goldfishModeUsed ?? null,
          archived: res.archived,
        });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 4. get_workspace_state (app only)
  registerAppTool(
    server,
    "get_workspace_state",
    {
      title: "Get Workspace State",
      description:
        "Return active project profile, live delta, redacted latest draft, history, preferences, archive status, detected workspace roots, and EGM bootstrap command.",
      inputSchema: z.object({
        projectId: z.string().trim().min(1).max(128).optional(),
        detectedWorkspaceRoot: z.string().trim().min(1).max(4096).optional(),
      }),
      annotations: { readOnlyHint: true },
      _meta: { ui: { visibility: ["app"] } },
    },
    async (args) => {
      try {
        const detectedRoots = await detectLiveWorkspaceRoots(
          args.detectedWorkspaceRoot,
        );
        const bound = await autoBindWorkspaceIfNeeded(
          detectedRoots,
          args.projectId,
        );
        const workspace = buildWorkspaceState(
          args.projectId ?? bound?.projectId,
          detectedRoots,
        );
        return jsonResult({ ...workspace });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 5. select_project (app only)
  registerAppTool(
    server,
    "select_project",
    {
      title: "Select Project",
      description:
        "Validate and bind a project folder, start or touch its Elephant watcher, and return the updated workspace state.",
      inputSchema: z.object({
        projectRoot: z.string().trim().min(1).max(4096),
      }),
      _meta: { ui: { visibility: ["app"] } },
    },
    async (args) => {
      try {
        const canonicalRoot = validateProjectRoot(args.projectRoot);
        const projectId = computeProjectId(canonicalRoot);
        await watcher.ensureWatching(projectId, canonicalRoot);
        store.setLastProjectId(projectId);
        const detectedRoots = await detectLiveWorkspaceRoots();
        if (detectedRoots[0]) {
          lastObservedWorkspaceRoot = detectedRoots[0];
        }
        const workspace = buildWorkspaceState(projectId, detectedRoots);
        return jsonResult({
          projectId,
          canonicalRoot,
          egmBootstrapCommand: formatEgmBootstrapCommand(canonicalRoot),
          ...workspace,
        });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 5b. discover_projects (app only)
  registerAppTool(
    server,
    "discover_projects",
    {
      title: "Discover Local Projects",
      description:
        "Auto-detect active IDE workspace roots and nearby local repositories without manual path entry.",
      inputSchema: z.object({
        detectedWorkspaceRoot: z.string().trim().min(1).max(4096).optional(),
        forceRefresh: z.boolean().optional(),
      }),
      annotations: { readOnlyHint: true },
      _meta: { ui: { visibility: ["app"] } },
    },
    async (args) => {
      try {
        const activeWorkspaceRoots = await detectLiveWorkspaceRoots(
          args.detectedWorkspaceRoot,
        );
        const recentRoots = store
          .listProjects()
          .map((project) => project.canonicalRoot);
        const discoveredProjects = await discoverLocalProjects({
          workspaceRoots: activeWorkspaceRoots,
          recentRoots,
          forceRefresh: args.forceRefresh,
        });
        return jsonResult({
          activeWorkspaceRoots,
          discoveredProjects,
          canPickFolder: canUseNativeFolderPicker(),
        });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 5c. pick_project_folder (app only)
  registerAppTool(
    server,
    "pick_project_folder",
    {
      title: "Pick Project Folder",
      description:
        "Open the native macOS Finder folder picker, validate and bind the chosen project folder, and return updated workspace state.",
      inputSchema: z.object({
        defaultLocation: z.string().trim().min(1).max(4096).optional(),
      }),
      _meta: { ui: { visibility: ["app"] } },
    },
    async (args) => {
      try {
        const active = resolveActiveProject();
        const defaultDir =
          args.defaultLocation ??
          (active ? path.dirname(active.canonicalRoot) : undefined);
        const picked = await pickNativeFolderMacOS(defaultDir);
        if (picked.cancelled || !picked.path) {
          return jsonResult({ cancelled: true });
        }
        const canonicalRoot = validateProjectRoot(picked.path);
        const projectId = computeProjectId(canonicalRoot);
        await watcher.ensureWatching(projectId, canonicalRoot);
        store.setLastProjectId(projectId);
        const detectedRoots = await detectLiveWorkspaceRoots();
        if (detectedRoots[0]) {
          lastObservedWorkspaceRoot = detectedRoots[0];
        }
        const workspace = buildWorkspaceState(projectId, detectedRoots);
        return jsonResult({
          cancelled: false,
          projectId,
          canonicalRoot,
          egmBootstrapCommand: formatEgmBootstrapCommand(canonicalRoot),
          ...workspace,
        });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 6. save_product_context (app only)
  registerAppTool(
    server,
    "save_product_context",
    {
      title: "Save Product Context",
      description:
        "Save the user's product brief in plugin data and optionally write strictly .intent-bridge/context.md inside the project root.",
      inputSchema: z.object({
        projectId: z.string().trim().min(1).max(128),
        productNote: z.string().refine(
          (value) => Buffer.byteLength(value, "utf8") <= MAX_PRODUCT_NOTE_BYTES,
          { message: "productNote exceeds maximum size of 16 KB (UTF-8)" },
        ),
        writeToRepo: z.boolean().optional(),
      }),
      _meta: { ui: { visibility: ["app"] } },
    },
    async (args) => {
      try {
        const project = store.getProject(args.projectId);
        if (!project) {
          throw new Error(`Unknown projectId: ${args.projectId}`);
        }
        const canonicalRoot = validateProjectRoot(project.canonicalRoot);
        const trimmedNote = redactText(args.productNote.trim());
        const wroteToRepo = args.writeToRepo === true;

        if (wroteToRepo) {
          writeContextFileSafely(canonicalRoot, trimmedNote);
        }

        const updated: ProjectRecord = {
          ...project,
          canonicalRoot,
          updatedAt: new Date().toISOString(),
        };
        if (trimmedNote) {
          updated.userProductNote = trimmedNote;
        } else {
          delete updated.userProductNote;
        }
        store.saveProject(updated);

        const refreshed = await watcher.refreshNow(args.projectId);
        return jsonResult({
          project: refreshed,
          wroteToRepo,
          ...(wroteToRepo ? { contextPath: CONTEXT_REL_PATH } : {}),
        });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 7. refresh_project_scan (app only)
  registerAppTool(
    server,
    "refresh_project_scan",
    {
      title: "Refresh Project Scan",
      description:
        "Run an immediate git and file re-index for the specified project.",
      inputSchema: z.object({
        projectId: z.string().trim().min(1).max(128),
      }),
      _meta: { ui: { visibility: ["app"] } },
    },
    async (args) => {
      try {
        const project = await watcher.refreshNow(args.projectId);
        const delta = computeDeltaForProject(
          project,
          watcher.getCachedFingerprints(project.projectId),
        );
        return jsonResult({ project, delta });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 8. prepare_translation (app only)
  registerAppTool(
    server,
    "prepare_translation",
    {
      title: "Prepare Translation",
      description:
        "Create a pending translation draft, snapshot the project delta, and build the background translator prompt.",
      inputSchema: z.object({
        projectId: z.string().trim().min(1).max(128),
        rawText: z.string().trim().min(1).max(32 * 1024),
        depth: TranslationDepthSchema.optional(),
        goldfishMode: GoldfishModeSchema.optional(),
        replyToDraftId: z.string().trim().min(1).max(128).optional(),
        activeWorkspaceRoot: z.string().trim().min(1).max(4096).optional(),
      }),
      _meta: { ui: { visibility: ["app"] } },
    },
    async (args) => {
      try {
        const res = await drafts.prepareTranslation(args);
        return jsonResult({
          draft: redactDraftForUi(res.draft),
          translatorPrompt: res.translatorPrompt,
          ...(res.crossWorkspaceNote
            ? { crossWorkspaceNote: res.crossWorkspaceNote }
            : {}),
          activeChatFallbackPrompt: res.activeChatFallbackPrompt,
        });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 9. prepare_goldfish_audit (app only)
  registerAppTool(
    server,
    "prepare_goldfish_audit",
    {
      title: "Prepare Goldfish Audit",
      description:
        "Create an isolated second-pass Goldfish audit prompt containing only seniorPrompt and verified referenced files.",
      inputSchema: z.object({
        draftId: z.string().trim().min(1).max(128),
      }),
      _meta: { ui: { visibility: ["app"] } },
    },
    async (args) => {
      try {
        const res = drafts.prepareGoldfishAudit(args.draftId);
        return jsonResult({
          draft: redactDraftForUi(res.draft),
          auditPrompt: res.auditPrompt,
        });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 10. attach_draft_conversation (app only)
  registerAppTool(
    server,
    "attach_draft_conversation",
    {
      title: "Attach Draft Conversation",
      description:
        "Attach a background conversation ID to a pending translation or Goldfish audit draft.",
      inputSchema: z.object({
        draftId: z.string().trim().min(1).max(128),
        conversationId: z.string().trim().min(1).max(256),
        pass: z.enum(["translate", "goldfish"]),
      }),
      _meta: { ui: { visibility: ["app"] } },
    },
    async (args) => {
      try {
        const draft = drafts.attachConversation(
          args.draftId,
          args.conversationId,
          args.pass,
        );
        return jsonResult({ draft: redactDraftForUi(draft) });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 11. get_translation_status (app only)
  registerAppTool(
    server,
    "get_translation_status",
    {
      title: "Get Translation Status",
      description:
        "Poll the current status and redacted draft payload for a translation draft.",
      inputSchema: z.object({
        draftId: z.string().trim().min(1).max(128),
      }),
      annotations: { readOnlyHint: true },
      _meta: { ui: { visibility: ["app"] } },
    },
    async (args) => {
      try {
        const draft = drafts.getStatus(args.draftId);
        if (!draft) {
          throw new Error(`Unknown draftId: ${args.draftId}`);
        }
        return jsonResult({ draft: redactDraftForUi(draft) });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 12. cancel_translation (app only)
  registerAppTool(
    server,
    "cancel_translation",
    {
      title: "Cancel Translation",
      description:
        "Mark a draft as cancelled so any late background callbacks are ignored.",
      inputSchema: z.object({
        draftId: z.string().trim().min(1).max(128),
      }),
      _meta: { ui: { visibility: ["app"] } },
    },
    async (args) => {
      try {
        const draft = drafts.cancelDraft(args.draftId);
        return jsonResult({ draft: redactDraftForUi(draft) });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 13. update_draft_text (app only)
  registerAppTool(
    server,
    "update_draft_text",
    {
      title: "Update Draft Text",
      description:
        "Persist user edits to a draft's seniorPrompt eagerly in plugin storage.",
      inputSchema: z.object({
        draftId: z.string().trim().min(1).max(128),
        seniorPrompt: z.string().trim().min(1).max(32 * 1024),
      }),
      _meta: { ui: { visibility: ["app"] } },
    },
    async (args) => {
      try {
        const draft = drafts.updateDraftText(args.draftId, args.seniorPrompt);
        return jsonResult({ draft: redactDraftForUi(draft) });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 14. list_glossary (app only)
  registerAppTool(
    server,
    "list_glossary",
    {
      title: "List Glossary",
      description:
        "List global glossary entries, optionally including entries scoped to a specific projectId.",
      inputSchema: z.object({
        projectId: z.string().trim().min(1).max(128).optional(),
      }),
      annotations: { readOnlyHint: true },
      _meta: { ui: { visibility: ["app"] } },
    },
    async (args) => {
      try {
        const entries = store.listGlossary(args.projectId);
        return jsonResult({ entries });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 15. upsert_glossary_entry (app only)
  registerAppTool(
    server,
    "upsert_glossary_entry",
    {
      title: "Upsert Glossary Entry",
      description:
        "Create or update a global or project-scoped phrase or typo mapping.",
      inputSchema: z.object({
        id: z.string().trim().min(1).max(128).optional(),
        rawPhrase: z.string().trim().min(1).max(256),
        engineeringMeaning: z.string().trim().min(1).max(1024),
        kind: z.enum(["phrase", "typo"]),
        scope: z.enum(["global", "project"]),
        projectId: z.string().trim().min(1).max(128).optional(),
      }),
      _meta: { ui: { visibility: ["app"] } },
    },
    async (args) => {
      try {
        const entry = store.upsertGlossaryEntry(args);
        return jsonResult({ entry });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 16. delete_glossary_entry (app only)
  registerAppTool(
    server,
    "delete_glossary_entry",
    {
      title: "Delete Glossary Entry",
      description: "Delete a glossary entry by ID.",
      inputSchema: z.object({
        id: z.string().trim().min(1).max(128),
      }),
      _meta: { ui: { visibility: ["app"] } },
    },
    async (args) => {
      try {
        const deleted = store.deleteGlossaryEntry(args.id);
        return jsonResult({ deleted, id: args.id });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 17. save_preferences (app only)
  registerAppTool(
    server,
    "save_preferences",
    {
      title: "Save Preferences",
      description:
        "Update Intent Bridge preferences such as auto-archive behavior, auto-follow workspace, strict no-repo-reads mode, default depth, Goldfish mode, and timeout.",
      inputSchema: z.object({
        autoArchiveTranslator: z.boolean().optional(),
        autoFollowWorkspace: z.boolean().optional(),
        strictNoRepoReads: z.boolean().optional(),
        defaultDepth: TranslationDepthSchema.optional(),
        defaultGoldfishMode: GoldfishModeSchema.optional(),
        timeoutSeconds: z.number().int().min(15).max(600).optional(),
      }),
      _meta: { ui: { visibility: ["app"] } },
    },
    async (args) => {
      try {
        const preferences = store.savePreferences(args);
        return jsonResult({ preferences });
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  // 18. export_context_pack (app only)
  registerAppTool(
    server,
    "export_context_pack",
    {
      title: "Export Context Pack",
      description:
        "Build a zero-quota, redacted Markdown context pack (rough request + matched files + recent git changes + glossary) for copying directly into any chat.",
      inputSchema: z.object({
        projectId: z.string().trim().min(1).max(128),
        rawText: z.string().trim().min(1).max(32 * 1024),
        depth: TranslationDepthSchema.optional(),
      }),
      annotations: { readOnlyHint: true },
      _meta: { ui: { visibility: ["app"] } },
    },
    async (args) => {
      try {
        const res = await drafts.exportContextPack(args);
        return jsonResult(res);
      } catch (err) {
        return errorResult(err);
      }
    },
  );

  registerAppResource(
    server,
    "Intent Bridge",
    APP_URI,
    {
      description:
        "Intent Bridge side-pane senior-engineer prompt translator UI.",
      mimeType: RESOURCE_MIME_TYPE,
      _meta: { ui: { prefersBorder: false } },
    },
    async () => ({
      contents: [
        {
          uri: APP_URI,
          mimeType: RESOURCE_MIME_TYPE,
          text: loadAppHtml(opts.appHtmlPath),
          _meta: { ui: { prefersBorder: false } },
        },
      ],
    }),
  );

  const dispose = () => {
    watcher.dispose();
  };

  return { server, dispose };
}
