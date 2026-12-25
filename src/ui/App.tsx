import { useCallback, useEffect, useRef, useState } from "react";
import {
  applyDocumentTheme,
  applyHostStyleVariables,
  useApp,
  useHostStyles,
  type App as McpApp,
} from "@modelcontextprotocol/ext-apps/react";
import type {
  DiscoveredProject,
  GlossaryEntry,
  GoldfishMode,
  Preferences,
  SuggestedGlossaryEntry,
  TranslationDepth,
  UiDraftRecord,
  UpsertGlossaryInput,
  WorkspaceState,
} from "../shared/types";
import { DEFAULT_PREFERENCES } from "../shared/types";
import {
  attachContextPill,
  attachDraftConversation,
  cancelTranslation,
  copyToClipboard,
  deleteGlossaryEntry,
  discoverProjects,
  exportContextPack,
  extractHostWorkspaceRoot,
  formatOutgoingPrompt,
  getHostCapabilitiesSummary,
  getTranslationStatus,
  getWorkspaceState,
  listGlossary,
  openFileInSidePane,
  pickProjectFolder,
  prepareGoldfishAudit,
  prepareTranslation,
  refreshProjectScan,
  savePreferences,
  saveProductContext,
  selectProject,
  sendBackgroundPrompt,
  sendRawFallbackToChat,
  sendToActiveChat,
  updateDraftText,
  upsertGlossaryEntry,
} from "./api";
import { ContextTab } from "./components/ContextTab";
import { GlossaryTab } from "./components/GlossaryTab";
import { HeaderBar, type TabId } from "./components/HeaderBar";
import { HistoryTab } from "./components/HistoryTab";
import { TranslateTab } from "./components/TranslateTab";

const POLL_FAST_MS = 1200;
const POLL_SLOW_MS = 2500;
const POLL_BACKOFF_AFTER_MS = 15000;
const EDIT_DEBOUNCE_MS = 500;
const MAX_IN_MEMORY_PROMPTS = 10;

interface InMemoryPromptBundle {
  translatorPrompt?: string;
  fallbackPrompt?: string;
}

interface FeedbackBanner {
  tone: "ok" | "warn" | "info" | "error";
  text: string;
}

function isInFlightStatus(status: UiDraftRecord["status"]): boolean {
  return (
    status === "pending" ||
    status === "translating" ||
    status === "goldfish_pending"
  );
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function mappingKey(entry: SuggestedGlossaryEntry): string {
  return `${entry.kind}:${entry.rawPhrase.trim().toLowerCase()}`;
}

function buildClientFallbackPrompt(draft: UiDraftRecord): string {
  const changed = Array.from(
    new Set([
      ...draft.delta.modifiedFiles,
      ...draft.delta.addedFiles,
      ...draft.delta.dirtyFiles,
    ]),
  ).slice(0, 12);
  const lines = [
    draft.rawText.trim(),
    "",
    `Project root: ${draft.projectRoot}`,
  ];
  if (changed.length > 0) {
    lines.push(`Recent changed files: ${changed.join(", ")}`);
  }
  return lines.join("\n");
}

function applyContextStyles(ctx: ReturnType<McpApp["getHostContext"]>): void {
  if (!ctx) return;
  if (ctx.theme === "light" || ctx.theme === "dark") {
    applyDocumentTheme(ctx.theme);
  }
  if (ctx.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
}

export function App() {
  const [activeTab, setActiveTab] = useState<TabId>("translate");
  const [workspace, setWorkspace] = useState<WorkspaceState | null>(null);
  const [draft, setDraft] = useState<UiDraftRecord | null>(null);
  const [glossary, setGlossary] = useState<GlossaryEntry[]>([]);
  const [composerText, setComposerText] = useState("");
  const [depth, setDepth] = useState<TranslationDepth>(
    DEFAULT_PREFERENCES.defaultDepth,
  );
  const [goldfishMode, setGoldfishMode] = useState<GoldfishMode>(
    DEFAULT_PREFERENCES.defaultGoldfishMode,
  );
  const [replyToDraftId, setReplyToDraftId] = useState<string | null>(null);
  const [crossWorkspaceNote, setCrossWorkspaceNote] = useState<string | null>(
    null,
  );
  const [isDispatching, setIsDispatching] = useState(false);
  const [loadingInitial, setLoadingInitial] = useState(true);
  const [appError, setAppError] = useState<string | null>(null);
  const [goldfishError, setGoldfishError] = useState<string | null>(null);
  const [feedbackBanner, setFeedbackBanner] = useState<FeedbackBanner | null>(
    null,
  );
  const [discoveredProjects, setDiscoveredProjects] = useState<
    DiscoveredProject[]
  >([]);
  const [discoveringProjects, setDiscoveringProjects] = useState(false);
  const [savedMappingKeys, setSavedMappingKeys] = useState<Set<string>>(
    () => new Set(),
  );
  const [promptCacheVersion, setPromptCacheVersion] = useState(0);

  const [toolProjectRequest, setToolProjectRequest] = useState<{
    projectId: string;
    seq: number;
  } | null>(null);
  const [hostWorkspaceSignal, setHostWorkspaceSignal] = useState<{
    root: string;
    seq: number;
  } | null>(null);
  const toolProjectSeqRef = useRef(0);
  const hostWorkspaceSeqRef = useRef(0);
  const hostWorkspaceRootRef = useRef<string | undefined>(undefined);
  const pendingInitialPromptRef = useRef<string | null>(null);
  const prefsSeededRef = useRef(false);
  const inMemoryPromptsRef = useRef<Map<string, InMemoryPromptBundle>>(
    new Map(),
  );
  const goldfishDispatchedRef = useRef<Set<string>>(new Set());
  const editTimerRef = useRef<number | null>(null);
  const pendingEditRef = useRef<{ draftId: string; text: string } | null>(null);
  const appRef = useRef<McpApp | null>(null);

  const { app, isConnected, error: connectError } = useApp({
    appInfo: { name: "Intent Bridge", version: "0.1.0" },
    capabilities: {},
    onAppCreated: (createdApp) => {
      appRef.current = createdApp;

      createdApp.ontoolinput = (input) => {
        const args = asRecord(input.arguments);
        if (!args) return;
        if (typeof args.initialPrompt === "string" && args.initialPrompt.trim()) {
          pendingInitialPromptRef.current = args.initialPrompt;
          setComposerText((prev) => (prev.trim() ? prev : args.initialPrompt as string));
        }
      };

      createdApp.ontoolresult = (result) => {
        const structured = asRecord(result.structuredContent);
        if (!structured) return;
        if (
          typeof structured.initialPrompt === "string" &&
          structured.initialPrompt.trim()
        ) {
          pendingInitialPromptRef.current = structured.initialPrompt;
          setComposerText((prev) =>
            prev.trim() ? prev : (structured.initialPrompt as string),
          );
        }
        if (typeof structured.projectId === "string" && structured.projectId) {
          toolProjectSeqRef.current += 1;
          setToolProjectRequest({
            projectId: structured.projectId,
            seq: toolProjectSeqRef.current,
          });
        }
      };

      createdApp.ontoolcancelled = (params) => {
        setFeedbackBanner({
          tone: "warn",
          text: params.reason
            ? `Tool call cancelled: ${params.reason}`
            : "Tool call cancelled.",
        });
      };

      createdApp.onhostcontextchanged = (ctx) => {
        applyContextStyles(ctx);
        const extracted = extractHostWorkspaceRoot(ctx);
        if (extracted && extracted !== hostWorkspaceRootRef.current) {
          hostWorkspaceRootRef.current = extracted;
          hostWorkspaceSeqRef.current += 1;
          setHostWorkspaceSignal({
            root: extracted,
            seq: hostWorkspaceSeqRef.current,
          });
        }
      };

      createdApp.onerror = (err) => {
        setAppError(err.message);
      };
    },
  });

  useHostStyles(app, app?.getHostContext());

  useEffect(() => {
    if (!app || !isConnected) return;
    const ctx = app.getHostContext();
    applyContextStyles(ctx);
    const extracted = extractHostWorkspaceRoot(ctx);
    if (extracted) {
      hostWorkspaceRootRef.current = extracted;
    }
  }, [app, isConnected]);

  const { canCallTools, canSendMessage, canUpdateContext } =
    getHostCapabilitiesSummary(app, isConnected);

  const preferences: Preferences = workspace?.preferences ?? DEFAULT_PREFERENCES;
  const activeProject = workspace?.activeProject ?? null;

  const flushSeniorPrompt = useCallback(async (): Promise<string | null> => {
    if (editTimerRef.current !== null) {
      window.clearTimeout(editTimerRef.current);
      editTimerRef.current = null;
    }
    const pending = pendingEditRef.current;
    if (!pending) {
      return draft?.result?.seniorPrompt ?? null;
    }
    pendingEditRef.current = null;
    const client = appRef.current;
    if (!client || !client.getHostCapabilities()?.serverTools) {
      return pending.text;
    }
    const trimmed = pending.text.trim();
    if (!trimmed) {
      return pending.text;
    }
    try {
      await updateDraftText(client, pending.draftId, trimmed);
    } catch (err) {
      setFeedbackBanner({
        tone: "error",
        text: `Could not save draft edit: ${
          err instanceof Error ? err.message : String(err)
        }`,
      });
    }
    return trimmed;
  }, [draft?.result?.seniorPrompt]);

  useEffect(() => {
    return () => {
      if (editTimerRef.current !== null) {
        window.clearTimeout(editTimerRef.current);
      }
      const pending = pendingEditRef.current;
      const client = appRef.current;
      if (
        pending &&
        pending.text.trim() &&
        client?.getHostCapabilities()?.serverTools
      ) {
        void updateDraftText(client, pending.draftId, pending.text.trim()).catch(
          () => {
            // Best-effort flush on unmount.
          },
        );
      }
    };
  }, []);

  const loadGlossaryEntries = useCallback(
    async (client: McpApp, projectId?: string) => {
      if (!client.getHostCapabilities()?.serverTools) return;
      try {
        const res = await listGlossary(client, projectId);
        setGlossary(res.entries);
      } catch (err) {
        setFeedbackBanner({
          tone: "error",
          text: `Failed to load glossary: ${
            err instanceof Error ? err.message : String(err)
          }`,
        });
      }
    },
    [],
  );

  const applyWorkspacePayload = useCallback(
    (next: WorkspaceState, options?: { syncDraft?: boolean }) => {
      setWorkspace(next);
      if (!prefsSeededRef.current) {
        setDepth(next.preferences.defaultDepth);
        setGoldfishMode(next.preferences.defaultGoldfishMode);
        prefsSeededRef.current = true;
      }
      if (options?.syncDraft !== false) {
        setDraft((prev) => {
          if (!next.latestDraft) return null;
          if (
            prev &&
            prev.draftId === next.latestDraft.draftId &&
            pendingEditRef.current?.draftId === prev.draftId &&
            prev.result &&
            next.latestDraft.result
          ) {
            return {
              ...next.latestDraft,
              result: {
                ...next.latestDraft.result,
                seniorPrompt: pendingEditRef.current.text,
              },
            };
          }
          return next.latestDraft;
        });
      }
    },
    [],
  );

  const runProjectDiscovery = useCallback(
    async (client: McpApp, forceRefresh = false) => {
      if (!client.getHostCapabilities()?.serverTools) return;
      setDiscoveringProjects(true);
      try {
        const res = await discoverProjects(
          client,
          hostWorkspaceRootRef.current,
          forceRefresh,
        );
        setDiscoveredProjects(res.discoveredProjects);
      } catch {
        // Discovery is best-effort; never block main UI.
      } finally {
        setDiscoveringProjects(false);
      }
    },
    [],
  );

  const loadWorkspace = useCallback(
    async (
      client: McpApp,
      projectId?: string,
      options?: { syncDraft?: boolean },
    ) => {
      if (!client.getHostCapabilities()?.serverTools) {
        setLoadingInitial(false);
        return;
      }
      try {
        const state = await getWorkspaceState(
          client,
          projectId,
          hostWorkspaceRootRef.current,
        );
        applyWorkspacePayload(state, options);
        await loadGlossaryEntries(client, state.activeProject?.projectId);
        if (!state.activeProject) {
          void runProjectDiscovery(client);
        }
        setAppError(null);
      } catch (err) {
        setAppError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoadingInitial(false);
      }
    },
    [applyWorkspacePayload, loadGlossaryEntries, runProjectDiscovery],
  );

  const initialLoadedRef = useRef(false);
  const lastAppliedToolSeqRef = useRef(0);

  useEffect(() => {
    if (!app || !isConnected) return;
    if (!canCallTools) {
      setLoadingInitial(false);
      return;
    }
    if (pendingInitialPromptRef.current) {
      const prompt = pendingInitialPromptRef.current;
      pendingInitialPromptRef.current = null;
      setComposerText((prev) => (prev.trim() ? prev : prompt));
    }

    const hasNewToolProject =
      toolProjectRequest !== null &&
      toolProjectRequest.seq !== lastAppliedToolSeqRef.current;

    if (!initialLoadedRef.current) {
      initialLoadedRef.current = true;
      if (hasNewToolProject) {
        lastAppliedToolSeqRef.current = toolProjectRequest.seq;
      }
      void loadWorkspace(app, toolProjectRequest?.projectId, {
        syncDraft: true,
      });
      return;
    }

    if (hasNewToolProject) {
      lastAppliedToolSeqRef.current = toolProjectRequest.seq;
      void flushSeniorPrompt().finally(() => {
        setCrossWorkspaceNote(null);
        setGoldfishError(null);
        setReplyToDraftId(null);
        setSavedMappingKeys(new Set());
        setFeedbackBanner(null);
        void loadWorkspace(app, toolProjectRequest.projectId, {
          syncDraft: true,
        });
      });
    }
  }, [
    app,
    isConnected,
    canCallTools,
    toolProjectRequest,
    loadWorkspace,
    flushSeniorPrompt,
  ]);

  const lastAppliedHostWorkspaceSeqRef = useRef(0);
  useEffect(() => {
    if (
      !app ||
      !isConnected ||
      !canCallTools ||
      !initialLoadedRef.current ||
      !hostWorkspaceSignal ||
      hostWorkspaceSignal.seq === lastAppliedHostWorkspaceSeqRef.current
    ) {
      return;
    }
    lastAppliedHostWorkspaceSeqRef.current = hostWorkspaceSignal.seq;
    if (!preferences.autoFollowWorkspace) {
      return;
    }
    if (draft && isInFlightStatus(draft.status)) {
      return;
    }
    void flushSeniorPrompt().finally(() => {
      setCrossWorkspaceNote(null);
      setGoldfishError(null);
      setReplyToDraftId(null);
      setSavedMappingKeys(new Set());
      void loadWorkspace(app, undefined, { syncDraft: true });
    });
  }, [
    app,
    isConnected,
    canCallTools,
    hostWorkspaceSignal,
    preferences.autoFollowWorkspace,
    draft,
    flushSeniorPrompt,
    loadWorkspace,
  ]);

  const runDeepGoldfish = useCallback(
    async (draftId: string, options?: { manual?: boolean }) => {
      if (!app || !canCallTools || !canSendMessage) return;
      if (!options?.manual && goldfishDispatchedRef.current.has(draftId)) {
        return;
      }
      goldfishDispatchedRef.current.add(draftId);
      setGoldfishError(null);
      try {
        await flushSeniorPrompt();
        const prepared = await prepareGoldfishAudit(app, draftId);
        setDraft(prepared.draft);
        const dispatched = await sendBackgroundPrompt(app, prepared.auditPrompt);
        if (dispatched.conversationId) {
          const attached = await attachDraftConversation(
            app,
            draftId,
            dispatched.conversationId,
            "goldfish",
          );
          setDraft(attached.draft);
        }
      } catch (err) {
        setGoldfishError(err instanceof Error ? err.message : String(err));
      }
    },
    [app, canCallTools, canSendMessage, flushSeniorPrompt],
  );

  // Polling loop for pending / translating / goldfish_pending drafts
  const draftId = draft?.draftId ?? null;
  const draftStatus = draft?.status ?? null;
  const draftHasGoldfishConv = Boolean(draft?.goldfishConversationId);

  useEffect(() => {
    if (
      !app ||
      !isConnected ||
      !canCallTools ||
      !draftId ||
      !draftStatus ||
      !isInFlightStatus(draftStatus)
    ) {
      return;
    }

    if (
      draftStatus === "goldfish_pending" &&
      !draftHasGoldfishConv &&
      canSendMessage &&
      !goldfishDispatchedRef.current.has(draftId)
    ) {
      void runDeepGoldfish(draftId);
    }

    let cancelled = false;
    let timerId: number | null = null;
    const pollStartedAt = Date.now();

    const tick = async () => {
      if (cancelled || !app.getHostCapabilities()?.serverTools) return;
      try {
        const res = await getTranslationStatus(app, draftId);
        if (cancelled) return;
        const nextDraft = res.draft;
        setDraft((prev) => {
          if (
            prev &&
            prev.draftId === nextDraft.draftId &&
            pendingEditRef.current?.draftId === prev.draftId &&
            prev.result &&
            nextDraft.result
          ) {
            return {
              ...nextDraft,
              result: {
                ...nextDraft.result,
                seniorPrompt: pendingEditRef.current.text,
              },
            };
          }
          return nextDraft;
        });

        if (
          nextDraft.status === "goldfish_pending" &&
          !nextDraft.goldfishConversationId &&
          app.getHostCapabilities()?.message &&
          !goldfishDispatchedRef.current.has(nextDraft.draftId)
        ) {
          void runDeepGoldfish(nextDraft.draftId);
        }

        if (!isInFlightStatus(nextDraft.status)) {
          setGoldfishError(null);
          void loadWorkspace(app, nextDraft.projectId, { syncDraft: false });
          return;
        }
      } catch (err) {
        if (!cancelled) {
          setAppError(err instanceof Error ? err.message : String(err));
        }
      }

      if (!cancelled) {
        const elapsed = Date.now() - pollStartedAt;
        const delay =
          elapsed >= POLL_BACKOFF_AFTER_MS ? POLL_SLOW_MS : POLL_FAST_MS;
        timerId = window.setTimeout(() => void tick(), delay);
      }
    };

    timerId = window.setTimeout(() => void tick(), POLL_FAST_MS);

    return () => {
      cancelled = true;
      if (timerId !== null) {
        window.clearTimeout(timerId);
      }
    };
  }, [
    app,
    isConnected,
    canCallTools,
    canSendMessage,
    draftId,
    draftStatus,
    draftHasGoldfishConv,
    loadWorkspace,
    runDeepGoldfish,
  ]);

  const handleTabChange = useCallback(
    (tab: TabId) => {
      void flushSeniorPrompt();
      setActiveTab(tab);
      if (tab === "glossary" && app && canCallTools) {
        void loadGlossaryEntries(app, activeProject?.projectId);
      }
    },
    [flushSeniorPrompt, app, canCallTools, loadGlossaryEntries, activeProject?.projectId],
  );

  const handleSelectProject = useCallback(
    async (projectRoot: string) => {
      if (!app || !canCallTools) {
        throw new Error("Project switching is unavailable in this view.");
      }
      await flushSeniorPrompt();
      const next = await selectProject(app, projectRoot);
      setCrossWorkspaceNote(null);
      setGoldfishError(null);
      setReplyToDraftId(null);
      setSavedMappingKeys(new Set());
      setFeedbackBanner(null);
      applyWorkspacePayload(next, { syncDraft: true });
      await loadGlossaryEntries(app, next.projectId);
    },
    [app, canCallTools, flushSeniorPrompt, applyWorkspacePayload, loadGlossaryEntries],
  );

  const handleBrowseFolder = useCallback(async () => {
    if (!app || !canCallTools) {
      throw new Error("Folder picker is unavailable in this view.");
    }
    await flushSeniorPrompt();
    const res = await pickProjectFolder(app);
    if (res.cancelled) {
      return;
    }
    setCrossWorkspaceNote(null);
    setGoldfishError(null);
    setReplyToDraftId(null);
    setSavedMappingKeys(new Set());
    setFeedbackBanner({
      tone: "ok",
      text: `Switched to ${res.activeProject?.name ?? res.canonicalRoot}.`,
    });
    applyWorkspacePayload(res, { syncDraft: true });
    await loadGlossaryEntries(app, res.projectId);
  }, [
    app,
    canCallTools,
    flushSeniorPrompt,
    applyWorkspacePayload,
    loadGlossaryEntries,
  ]);

  const handleRefreshDiscovery = useCallback(async () => {
    if (!app || !canCallTools) return;
    await runProjectDiscovery(app, true);
  }, [app, canCallTools, runProjectDiscovery]);

  const handleTranslate = useCallback(
    async (override?: {
      rawText?: string;
      replyToDraftId?: string | null;
      goldfishMode?: GoldfishMode;
    }) => {
      if (!app || !canCallTools || !canSendMessage || !activeProject) return;
      const rawText = (override?.rawText ?? composerText).trim();
      if (!rawText) return;

      await flushSeniorPrompt();
      setIsDispatching(true);
      setFeedbackBanner(null);
      setGoldfishError(null);
      setSavedMappingKeys(new Set());

      const previousDraft = draft;
      const previousCrossWorkspaceNote = crossWorkspaceNote;
      const effectiveReplyTo =
        override?.replyToDraftId !== undefined
          ? override.replyToDraftId ?? undefined
          : replyToDraftId ?? undefined;
      const effectiveGoldfish = override?.goldfishMode ?? goldfishMode;

      let preparedDraftId: string | null = null;
      let dispatchedOk = false;

      try {
        const activeWorkspaceRoot =
          workspace?.detectedWorkspaceRoots?.[0] ?? hostWorkspaceRootRef.current;
        const prepared = await prepareTranslation(app, {
          projectId: activeProject.projectId,
          rawText,
          depth,
          goldfishMode: effectiveGoldfish,
          ...(effectiveReplyTo ? { replyToDraftId: effectiveReplyTo } : {}),
          ...(activeWorkspaceRoot ? { activeWorkspaceRoot } : {}),
        });
        preparedDraftId = prepared.draft.draftId;

        inMemoryPromptsRef.current.set(prepared.draft.draftId, {
          translatorPrompt: prepared.translatorPrompt,
          fallbackPrompt: prepared.activeChatFallbackPrompt,
        });
        while (inMemoryPromptsRef.current.size > MAX_IN_MEMORY_PROMPTS) {
          const oldestKey = inMemoryPromptsRef.current.keys().next().value;
          if (oldestKey === undefined) break;
          inMemoryPromptsRef.current.delete(oldestKey);
        }
        setPromptCacheVersion((v) => v + 1);

        const dispatched = await sendBackgroundPrompt(
          app,
          prepared.translatorPrompt,
        );
        dispatchedOk = true;

        setCrossWorkspaceNote(prepared.crossWorkspaceNote ?? null);
        setDraft(prepared.draft);
        if (override?.rawText === undefined) {
          setComposerText("");
        }
        setReplyToDraftId(null);

        if (dispatched.conversationId) {
          const attached = await attachDraftConversation(
            app,
            prepared.draft.draftId,
            dispatched.conversationId,
            "translate",
          );
          setDraft(attached.draft);
        }
      } catch (err) {
        if (!dispatchedOk) {
          if (preparedDraftId) {
            await cancelTranslation(app, preparedDraftId).catch(() => {
              // Ignore secondary cancel failures when recovering from dispatch error.
            });
          }
          setDraft(previousDraft);
          setCrossWorkspaceNote(previousCrossWorkspaceNote);
        }
        setFeedbackBanner({
          tone: "error",
          text: err instanceof Error ? err.message : String(err),
        });
      } finally {
        setIsDispatching(false);
      }
    },
    [
      app,
      canCallTools,
      canSendMessage,
      activeProject,
      composerText,
      crossWorkspaceNote,
      depth,
      draft,
      goldfishMode,
      replyToDraftId,
      flushSeniorPrompt,
    ],
  );

  const handleCancelDraft = useCallback(
    async (targetDraftId: string) => {
      if (!app || !canCallTools) return;
      try {
        const res = await cancelTranslation(app, targetDraftId);
        setDraft(res.draft);
        setGoldfishError(null);
        setFeedbackBanner({ tone: "info", text: "Translation cancelled." });
        void loadWorkspace(app, res.draft.projectId, { syncDraft: false });
      } catch (err) {
        setFeedbackBanner({
          tone: "error",
          text: err instanceof Error ? err.message : String(err),
        });
      }
    },
    [app, canCallTools, loadWorkspace],
  );

  const handleRetryDraft = useCallback(
    async (targetDraft: UiDraftRecord) => {
      await handleTranslate({
        rawText: targetDraft.rawText,
        replyToDraftId: targetDraft.replyToDraftId ?? null,
        goldfishMode: targetDraft.goldfishMode,
      });
    },
    [handleTranslate],
  );

  const handleDismissDraft = useCallback(() => {
    void flushSeniorPrompt();
    setDraft(null);
    setReplyToDraftId(null);
    setGoldfishError(null);
    setCrossWorkspaceNote(null);
  }, [flushSeniorPrompt]);

  const handleCopyTranslatorPrompt = useCallback(async (targetDraftId: string) => {
    const prompt = inMemoryPromptsRef.current.get(targetDraftId)?.translatorPrompt;
    if (!prompt) {
      setFeedbackBanner({
        tone: "warn",
        text: "Translator prompt is unavailable after reloading the panel.",
      });
      return;
    }
    const ok = await copyToClipboard(prompt);
    setFeedbackBanner({
      tone: ok ? "ok" : "error",
      text: ok
        ? "Copied translator prompt to clipboard."
        : "Could not access clipboard.",
    });
  }, []);

  const handleSendFallback = useCallback(
    async (targetDraft: UiDraftRecord) => {
      if (!app || !canSendMessage) return;
      const fallback =
        inMemoryPromptsRef.current.get(targetDraft.draftId)?.fallbackPrompt ??
        buildClientFallbackPrompt(targetDraft);
      try {
        await sendRawFallbackToChat(app, fallback);
        setFeedbackBanner({
          tone: "ok",
          text: "Sent raw prompt + context to active chat.",
        });
      } catch (err) {
        setFeedbackBanner({
          tone: "error",
          text: err instanceof Error ? err.message : String(err),
        });
      }
    },
    [app, canSendMessage],
  );

  const handleCopyContextPack = useCallback(
    async (rawTextOverride?: string) => {
      if (!app || !canCallTools || !activeProject) return;
      const text = (rawTextOverride ?? composerText).trim();
      if (!text) {
        setFeedbackBanner({
          tone: "warn",
          text: "Type a rough request first to build a context pack.",
        });
        return;
      }
      try {
        const res = await exportContextPack(app, {
          projectId: activeProject.projectId,
          rawText: text,
          depth,
        });
        const ok = await copyToClipboard(res.contextPack);
        setFeedbackBanner({
          tone: ok ? "ok" : "error",
          text: ok
            ? `Copied zero-quota Context Pack (${res.matchedFiles.length} matched file${res.matchedFiles.length === 1 ? "" : "s"}).`
            : "Could not copy Context Pack to clipboard.",
        });
      } catch (err) {
        setFeedbackBanner({
          tone: "error",
          text: err instanceof Error ? err.message : String(err),
        });
      }
    },
    [app, canCallTools, activeProject, composerText, depth],
  );

  const handleSeniorPromptEdit = useCallback(
    (targetDraftId: string, text: string) => {
      setDraft((prev) => {
        if (!prev || prev.draftId !== targetDraftId || !prev.result) return prev;
        return {
          ...prev,
          result: {
            ...prev.result,
            seniorPrompt: text,
          },
        };
      });
      pendingEditRef.current = { draftId: targetDraftId, text };
      if (editTimerRef.current !== null) {
        window.clearTimeout(editTimerRef.current);
      }
      editTimerRef.current = window.setTimeout(() => {
        editTimerRef.current = null;
        void flushSeniorPrompt();
      }, EDIT_DEBOUNCE_MS);
    },
    [flushSeniorPrompt],
  );

  const handleSendToChat = useCallback(
    async (includeFiles: boolean) => {
      if (!app || !canSendMessage || !draft?.result) return;
      const flushed = (await flushSeniorPrompt()) ?? draft.result.seniorPrompt;
      try {
        await sendToActiveChat(
          app,
          flushed,
          draft.result.referencedFiles,
          includeFiles,
        );
        setFeedbackBanner({ tone: "ok", text: "Sent prompt to active chat." });
      } catch (err) {
        setFeedbackBanner({
          tone: "error",
          text: err instanceof Error ? err.message : String(err),
        });
      }
    },
    [app, canSendMessage, draft, flushSeniorPrompt],
  );

  const handleAttachPill = useCallback(async () => {
    if (!app || !canUpdateContext || !draft?.result) return;
    const flushed = (await flushSeniorPrompt()) ?? draft.result.seniorPrompt;
    try {
      await attachContextPill(
        app,
        draft,
        flushed,
        draft.result.changeSummary,
      );
      setFeedbackBanner({
        tone: "ok",
        text: "Attached Intent Bridge context pill.",
      });
    } catch (err) {
      setFeedbackBanner({
        tone: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    }
  }, [app, canUpdateContext, draft, flushSeniorPrompt]);

  const handleCopySeniorPrompt = useCallback(
    async (includeFiles: boolean): Promise<boolean> => {
      if (!draft?.result) return false;
      const flushed = (await flushSeniorPrompt()) ?? draft.result.seniorPrompt;
      const text = formatOutgoingPrompt(
        flushed,
        draft.result.referencedFiles,
        includeFiles,
      );
      const ok = await copyToClipboard(text);
      if (!ok) {
        setFeedbackBanner({
          tone: "error",
          text: "Could not copy prompt to clipboard.",
        });
      }
      return ok;
    },
    [draft, flushSeniorPrompt],
  );

  const handleSaveSuggestedMapping = useCallback(
    async (entry: SuggestedGlossaryEntry) => {
      if (!app || !canCallTools) return;
      const scope = activeProject ? "project" : "global";
      try {
        await upsertGlossaryEntry(app, {
          rawPhrase: entry.rawPhrase,
          engineeringMeaning: entry.engineeringMeaning,
          kind: entry.kind,
          scope,
          ...(scope === "project" && activeProject
            ? { projectId: activeProject.projectId }
            : {}),
        });
        const key = mappingKey(entry);
        setSavedMappingKeys((prev) => new Set(prev).add(key));
        await loadGlossaryEntries(app, activeProject?.projectId);
        setFeedbackBanner({
          tone: "ok",
          text: `Saved "${entry.rawPhrase}" to ${scope} glossary.`,
        });
      } catch (err) {
        setFeedbackBanner({
          tone: "error",
          text: err instanceof Error ? err.message : String(err),
        });
      }
    },
    [app, canCallTools, activeProject, loadGlossaryEntries],
  );

  const handleOpenFile = useCallback(
    async (relPath: string) => {
      if (!app || !activeProject) return;
      const res = await openFileInSidePane(
        app,
        activeProject.canonicalRoot,
        relPath,
      );
      if (!res.ok && res.message) {
        setFeedbackBanner({ tone: "info", text: res.message });
      }
    },
    [app, activeProject],
  );

  const handleRefineWithOption = useCallback(
    (targetDraftId: string, question: string, option: string) => {
      setReplyToDraftId(targetDraftId);
      setComposerText(`For "${question}", go with: ${option}.`);
    },
    [],
  );

  const handleRefreshScan = useCallback(async () => {
    if (!app || !canCallTools || !activeProject) return;
    const res = await refreshProjectScan(app, activeProject.projectId);
    setWorkspace((prev) =>
      prev
        ? { ...prev, activeProject: res.project, delta: res.delta }
        : prev,
    );
  }, [app, canCallTools, activeProject]);

  const handleSaveProductContext = useCallback(
    async (productNote: string, writeToRepo: boolean) => {
      if (!app || !canCallTools || !activeProject) return;
      const res = await saveProductContext(
        app,
        activeProject.projectId,
        productNote,
        writeToRepo,
      );
      setWorkspace((prev) =>
        prev ? { ...prev, activeProject: res.project } : prev,
      );
    },
    [app, canCallTools, activeProject],
  );

  const handleSavePreferences = useCallback(
    async (patch: Partial<Preferences>) => {
      if (!app || !canCallTools) return;
      const res = await savePreferences(app, patch);
      setWorkspace((prev) =>
        prev ? { ...prev, preferences: res.preferences } : prev,
      );
      if (patch.defaultDepth !== undefined) {
        setDepth(res.preferences.defaultDepth);
      }
      if (patch.defaultGoldfishMode !== undefined) {
        setGoldfishMode(res.preferences.defaultGoldfishMode);
      }
    },
    [app, canCallTools],
  );

  const handleUpsertGlossary = useCallback(
    async (input: UpsertGlossaryInput) => {
      if (!app || !canCallTools) return;
      await upsertGlossaryEntry(app, input);
      await loadGlossaryEntries(app, activeProject?.projectId);
    },
    [app, canCallTools, activeProject?.projectId, loadGlossaryEntries],
  );

  const handleDeleteGlossary = useCallback(
    async (id: string) => {
      if (!app || !canCallTools) return;
      await deleteGlossaryEntry(app, id);
      await loadGlossaryEntries(app, activeProject?.projectId);
    },
    [app, canCallTools, activeProject?.projectId, loadGlossaryEntries],
  );

  const handleRestoreDraft = useCallback(
    async (targetDraftId: string) => {
      if (!app || !canCallTools) return;
      await flushSeniorPrompt();
      try {
        const res = await getTranslationStatus(app, targetDraftId);
        setDraft(res.draft);
        setGoldfishError(null);
        setCrossWorkspaceNote(null);
        setSavedMappingKeys(new Set());
        setActiveTab("translate");
      } catch (err) {
        setFeedbackBanner({
          tone: "error",
          text: err instanceof Error ? err.message : String(err),
        });
      }
    },
    [app, canCallTools, flushSeniorPrompt],
  );

  // Reference cache version so translatorPromptAvailable stays accurate.
  void promptCacheVersion;
  const translatorPromptAvailable = draft
    ? Boolean(inMemoryPromptsRef.current.get(draft.draftId)?.translatorPrompt)
    : false;

  return (
    <div className="ib-shell">
      <HeaderBar
        activeProject={activeProject}
        recentProjects={workspace?.recentProjects ?? []}
        discoveredProjects={discoveredProjects}
        detectedWorkspaceRoots={workspace?.detectedWorkspaceRoots ?? []}
        discoveringProjects={discoveringProjects}
        canPickFolder={workspace?.canPickFolder ?? false}
        delta={workspace?.delta ?? null}
        activeTab={activeTab}
        canCallTools={canCallTools}
        onTabChange={handleTabChange}
        onSelectProject={handleSelectProject}
        onBrowseFolder={handleBrowseFolder}
        onRefreshDiscovery={handleRefreshDiscovery}
      />

      {connectError && (
        <div className="ib-banner ib-banner--error" style={{ margin: 10 }}>
          <span>Connection error: {connectError.message}</span>
        </div>
      )}

      {appError && (
        <div className="ib-banner ib-banner--error" style={{ margin: "8px 10px 0" }}>
          <span>{appError}</span>
          <button
            type="button"
            className="ib-icon-btn"
            style={{ width: 20, height: 20 }}
            aria-label="Dismiss error"
            onClick={() => setAppError(null)}
          >
            ×
          </button>
        </div>
      )}

      {!isConnected || loadingInitial ? (
        <div className="ib-scroll">
          <div className="ib-card">
            <div className="ib-row" style={{ gap: 8 }}>
              <span className="ib-spinner" aria-hidden="true" />
              <span className="ib-muted">
                {!isConnected ? "Connecting to host…" : "Loading workspace…"}
              </span>
            </div>
          </div>
        </div>
      ) : activeTab === "translate" ? (
        <TranslateTab
          activeProject={activeProject}
          discoveredProjects={discoveredProjects}
          detectedWorkspaceRoots={workspace?.detectedWorkspaceRoots ?? []}
          discoveringProjects={discoveringProjects}
          canPickFolder={workspace?.canPickFolder ?? false}
          delta={workspace?.delta ?? null}
          draft={draft}
          preferences={preferences}
          canCallTools={canCallTools}
          canSendMessage={canSendMessage}
          canUpdateContext={canUpdateContext}
          composerText={composerText}
          depth={depth}
          goldfishMode={goldfishMode}
          replyToDraftId={replyToDraftId}
          crossWorkspaceNote={crossWorkspaceNote}
          isDispatching={isDispatching}
          goldfishError={goldfishError}
          translatorPromptAvailable={translatorPromptAvailable}
          feedbackBanner={feedbackBanner}
          savedMappingKeys={savedMappingKeys}
          onComposerTextChange={setComposerText}
          onDepthChange={setDepth}
          onGoldfishModeChange={setGoldfishMode}
          onClearReplyTo={() => setReplyToDraftId(null)}
          onSelectProject={handleSelectProject}
          onBrowseFolder={handleBrowseFolder}
          onRefreshDiscovery={handleRefreshDiscovery}
          onTranslate={handleTranslate}
          onCancelDraft={handleCancelDraft}
          onRetryDraft={handleRetryDraft}
          onDismissDraft={handleDismissDraft}
          onCopyTranslatorPrompt={handleCopyTranslatorPrompt}
          onCopyContextPack={handleCopyContextPack}
          onSendFallback={handleSendFallback}
          onSeniorPromptEdit={handleSeniorPromptEdit}
          onFlushSeniorPrompt={flushSeniorPrompt}
          onSendToChat={handleSendToChat}
          onAttachPill={handleAttachPill}
          onCopySeniorPrompt={handleCopySeniorPrompt}
          onRunDeepGoldfish={(targetDraftId) =>
            runDeepGoldfish(targetDraftId, { manual: true })
          }
          onSaveSuggestedMapping={handleSaveSuggestedMapping}
          onOpenFile={handleOpenFile}
          onRefineWithOption={handleRefineWithOption}
          onClearFeedback={() => setFeedbackBanner(null)}
        />
      ) : activeTab === "context" ? (
        <ContextTab
          activeProject={activeProject}
          delta={workspace?.delta ?? null}
          preferences={preferences}
          archiveStatus={workspace?.archiveStatus ?? "unavailable"}
          egmBootstrapCommand={workspace?.egmBootstrapCommand}
          canCallTools={canCallTools}
          onRefreshScan={handleRefreshScan}
          onSaveProductContext={handleSaveProductContext}
          onSavePreferences={handleSavePreferences}
          onCopyText={copyToClipboard}
          onOpenFile={handleOpenFile}
        />
      ) : activeTab === "glossary" ? (
        <GlossaryTab
          entries={glossary}
          activeProject={activeProject}
          canCallTools={canCallTools}
          onUpsert={handleUpsertGlossary}
          onDelete={handleDeleteGlossary}
        />
      ) : (
        <HistoryTab
          activeProject={activeProject}
          history={workspace?.history ?? []}
          canCallTools={canCallTools}
          onRestoreDraft={handleRestoreDraft}
          onCopyText={copyToClipboard}
        />
      )}
    </div>
  );
}
