import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from "react";
import type {
  DiscoveredProject,
  GoldfishMode,
  Preferences,
  ProjectDelta,
  ProjectRecord,
  SuggestedGlossaryEntry,
  TranslationDepth,
  UiDraftRecord,
} from "../../shared/types";
import {
  IconArrowUp,
  IconBrandMark,
  IconCheck,
  IconClose,
  IconCopy,
  IconEdit,
  IconFolder,
  IconPaperclip,
  IconRefresh,
  IconSend,
  IconShield,
} from "./Icons";
import { PromptPreview } from "./PromptPreview";

const QUICK_STARTERS = [
  {
    label: "Fix a bug",
    prompt: "Fix the bug in ",
  },
  {
    label: "Make it stand out",
    prompt: "Polish the UI and make it feel sharper and more intentional for ",
  },
  {
    label: "Harden architecture",
    prompt: "Audit and harden the architecture, edge cases, and error handling for ",
  },
];

const VISIBLE_FILES_DEFAULT = 4;

export interface TranslateTabProps {
  activeProject: ProjectRecord | null;
  discoveredProjects: DiscoveredProject[];
  detectedWorkspaceRoots: string[];
  discoveringProjects: boolean;
  canPickFolder: boolean;
  delta: ProjectDelta | null;
  draft: UiDraftRecord | null;
  preferences: Preferences;
  canCallTools: boolean;
  canSendMessage: boolean;
  canUpdateContext: boolean;
  composerText: string;
  depth: TranslationDepth;
  goldfishMode: GoldfishMode;
  replyToDraftId: string | null;
  crossWorkspaceNote: string | null;
  isDispatching: boolean;
  goldfishError: string | null;
  translatorPromptAvailable: boolean;
  feedbackBanner: { tone: "ok" | "warn" | "info" | "error"; text: string } | null;
  savedMappingKeys: Set<string>;
  onComposerTextChange: (value: string) => void;
  onDepthChange: (value: TranslationDepth) => void;
  onGoldfishModeChange: (value: GoldfishMode) => void;
  onClearReplyTo: () => void;
  onSelectProject: (projectRoot: string) => Promise<void>;
  onBrowseFolder: () => Promise<void>;
  onRefreshDiscovery: () => Promise<void>;
  onTranslate: (override?: {
    rawText?: string;
    replyToDraftId?: string | null;
    goldfishMode?: GoldfishMode;
  }) => Promise<void>;
  onCancelDraft: (draftId: string) => Promise<void>;
  onRetryDraft: (draft: UiDraftRecord) => Promise<void>;
  onDismissDraft: () => void;
  onCopyTranslatorPrompt: (draftId: string) => Promise<void>;
  onCopyContextPack: (rawTextOverride?: string) => Promise<void>;
  onSendFallback: (draft: UiDraftRecord) => Promise<void>;
  onSeniorPromptEdit: (draftId: string, text: string) => void;
  onFlushSeniorPrompt: () => Promise<string | null>;
  onSendToChat: (includeFiles: boolean) => Promise<void>;
  onAttachPill: () => Promise<void>;
  onCopySeniorPrompt: (includeFiles: boolean) => Promise<boolean>;
  onRunDeepGoldfish: (draftId: string) => Promise<void>;
  onSaveSuggestedMapping: (entry: SuggestedGlossaryEntry) => Promise<void>;
  onOpenFile: (relPath: string) => Promise<void>;
  onRefineWithOption: (draftId: string, question: string, option: string) => void;
  onClearFeedback: () => void;
}

function getHeroSubtitle(project: ProjectRecord): string {
  const note = project.userProductNote?.trim();
  if (note) {
    const firstLine = note.split(/\n+/)[0]?.trim() ?? note;
    return firstLine.length > 130 ? `${firstLine.slice(0, 127)}…` : firstLine;
  }
  if (project.brief.stack.length > 0) {
    return `${project.brief.stack.slice(0, 3).join(" · ")} — type roughly what you want and I'll ground it in your repo.`;
  }
  return "Describe what you want in plain English — typos and rough thoughts are completely fine.";
}

function formatElapsed(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = Math.max(0, seconds % 60);
  return mins > 0 ? `${mins}m ${String(secs).padStart(2, "0")}s` : `${secs}s`;
}

function mappingKey(entry: SuggestedGlossaryEntry): string {
  return `${entry.kind}:${entry.rawPhrase.trim().toLowerCase()}`;
}

function fileBasename(relPath: string): string {
  const parts = relPath.split("/").filter(Boolean);
  return parts[parts.length - 1] ?? relPath;
}

function summarizeGoldfishFindings(
  findings: Array<{ severity: "Blocker" | "Major" | "Nit" }>,
  questionCount: number,
): string {
  const counts = { Blocker: 0, Major: 0, Nit: 0 };
  for (const f of findings) {
    counts[f.severity] += 1;
  }
  const parts: string[] = [];
  if (counts.Blocker > 0) parts.push(`${counts.Blocker} Blocker`);
  if (counts.Major > 0) parts.push(`${counts.Major} Major`);
  if (counts.Nit > 0) parts.push(`${counts.Nit} Nit`);
  if (questionCount > 0) {
    parts.push(`${questionCount} question${questionCount === 1 ? "" : "s"}`);
  }
  return parts.length > 0 ? parts.join(" · ") : "All clear";
}

export function TranslateTab({
  activeProject,
  discoveredProjects,
  detectedWorkspaceRoots,
  discoveringProjects,
  canPickFolder,
  delta,
  draft,
  preferences,
  canCallTools,
  canSendMessage,
  canUpdateContext,
  composerText,
  depth,
  goldfishMode,
  replyToDraftId,
  crossWorkspaceNote,
  isDispatching,
  goldfishError,
  translatorPromptAvailable,
  feedbackBanner,
  savedMappingKeys,
  onComposerTextChange,
  onDepthChange,
  onGoldfishModeChange,
  onClearReplyTo,
  onSelectProject,
  onBrowseFolder,
  onRefreshDiscovery,
  onTranslate,
  onCancelDraft,
  onRetryDraft,
  onDismissDraft,
  onCopyTranslatorPrompt,
  onCopyContextPack,
  onSendFallback,
  onSeniorPromptEdit,
  onFlushSeniorPrompt,
  onSendToChat,
  onAttachPill,
  onCopySeniorPrompt,
  onRunDeepGoldfish,
  onSaveSuggestedMapping,
  onOpenFile,
  onRefineWithOption,
  onClearFeedback,
}: TranslateTabProps) {
  const [includeFiles, setIncludeFiles] = useState(true);
  const [showAllFiles, setShowAllFiles] = useState(false);
  const [isEditingPrompt, setIsEditingPrompt] = useState(false);
  const [bindPath, setBindPath] = useState("");
  const [bindError, setBindError] = useState<string | null>(null);
  const [binding, setBinding] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const seniorRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    setShowAllFiles(false);
    setIsEditingPrompt(false);
  }, [draft?.draftId]);

  const isInFlight =
    draft !== null &&
    (draft.status === "pending" ||
      draft.status === "translating" ||
      draft.status === "goldfish_pending");

  useEffect(() => {
    if (!isInFlight || !draft) {
      setElapsedSeconds(0);
      return;
    }
    const anchorIso =
      draft.status === "goldfish_pending" ? draft.updatedAt : draft.createdAt;
    const startMs = Date.parse(anchorIso);
    const compute = () => {
      const base = Number.isNaN(startMs) ? Date.now() : startMs;
      return Math.max(0, Math.floor((Date.now() - base) / 1000));
    };
    setElapsedSeconds(compute());
    const id = window.setInterval(() => setElapsedSeconds(compute()), 1000);
    return () => window.clearInterval(id);
  }, [
    isInFlight,
    draft?.draftId,
    draft?.status,
    draft?.createdAt,
    draft?.updatedAt,
  ]);

  // Auto-size composer textarea
  useEffect(() => {
    const el = composerRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(140, Math.max(40, el.scrollHeight))}px`;
  }, [composerText]);

  // Auto-size senior prompt textarea when editing
  const seniorText = draft?.result?.seniorPrompt ?? "";
  useEffect(() => {
    if (!isEditingPrompt) return;
    const el = seniorRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(320, Math.max(140, el.scrollHeight))}px`;
  }, [seniorText, draft?.draftId, isEditingPrompt]);

  const changedItems = useMemo(() => {
    if (!delta) return [];
    const seen = new Set<string>();
    const items: Array<{ path: string; kind: "modified" | "added" | "deleted" }> = [];
    const push = (filePath: string, kind: "modified" | "added" | "deleted") => {
      if (seen.has(filePath)) return;
      seen.add(filePath);
      items.push({ path: filePath, kind });
    };
    for (const p of delta.modifiedFiles) push(p, "modified");
    for (const p of delta.addedFiles) push(p, "added");
    for (const p of delta.deletedFiles) push(p, "deleted");
    for (const p of delta.dirtyFiles) push(p, "modified");
    return items;
  }, [delta]);

  const timedOut = isInFlight && elapsedSeconds >= preferences.timeoutSeconds;

  async function handleBindPath(rootPath: string) {
    const trimmed = rootPath.trim();
    if (!trimmed) {
      setBindError("Enter an absolute project folder path.");
      return;
    }
    setBinding(true);
    setBindError(null);
    try {
      await onSelectProject(trimmed);
      setBindPath("");
    } catch (err) {
      setBindError(err instanceof Error ? err.message : String(err));
    } finally {
      setBinding(false);
    }
  }

  async function handleBindSubmit(event: FormEvent) {
    event.preventDefault();
    await handleBindPath(bindPath);
  }

  async function handleBrowseClick() {
    setBrowsing(true);
    setBindError(null);
    try {
      await onBrowseFolder();
    } catch (err) {
      setBindError(err instanceof Error ? err.message : String(err));
    } finally {
      setBrowsing(false);
    }
  }

  function handleComposerKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (
      event.key === "Enter" &&
      (!event.shiftKey || event.metaKey || event.ctrlKey) &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      if (
        activeProject &&
        canSendMessage &&
        canCallTools &&
        composerText.trim() &&
        !isDispatching
      ) {
        void onTranslate();
      }
    }
  }

  function handleStarterClick(prompt: string) {
    onComposerTextChange(prompt);
    window.requestAnimationFrame(() => {
      const el = composerRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(prompt.length, prompt.length);
      }
    });
  }

  async function handleCopyClick() {
    await onFlushSeniorPrompt();
    const ok = await onCopySeniorPrompt(includeFiles);
    if (ok) {
      setCopiedId(draft?.draftId ?? "copy");
      window.setTimeout(() => setCopiedId(null), 1600);
    }
  }

  const goldfishLabel = draft?.goldfishModeUsed
    ? draft.goldfishModeUsed === "deep_verified"
      ? "Deep Verified"
      : draft.goldfishModeUsed === "self_checked"
        ? "Self-checked"
        : null
    : null;

  const confidenceDotClass =
    draft?.result?.confidence === "high"
      ? "ib-dot ib-dot--ok"
      : draft?.result?.confidence === "medium"
        ? "ib-dot ib-dot--warn"
        : draft?.result?.confidence === "low"
          ? "ib-dot ib-dot--err"
          : "ib-dot";

  const liveWorkspaceRoot = detectedWorkspaceRoots[0] ?? null;
  const workspaceMismatch =
    Boolean(activeProject) &&
    Boolean(liveWorkspaceRoot) &&
    activeProject?.canonicalRoot !== liveWorkspaceRoot;

  const seniorWordCount = useMemo(() => {
    const trimmed = seniorText.trim();
    if (!trimmed) return 0;
    return trimmed.split(/\s+/).length;
  }, [seniorText]);

  const readyResult =
    draft && draft.status === "ready" && draft.result ? draft.result : null;
  const referencedFiles = readyResult?.referencedFiles ?? [];
  const visibleFiles = showAllFiles
    ? referencedFiles
    : referencedFiles.slice(0, VISIBLE_FILES_DEFAULT);
  const hiddenFileCount = Math.max(
    0,
    referencedFiles.length - VISIBLE_FILES_DEFAULT,
  );
  const hasUrgentGoldfish = Boolean(
    goldfishError ||
      (readyResult &&
        (readyResult.clarifyingQuestions.length > 0 ||
          readyResult.goldfishFindings.some((f) => f.severity === "Blocker"))),
  );
  const showGoldfishSection = Boolean(
    readyResult &&
      (readyResult.goldfishFindings.length > 0 ||
        readyResult.clarifyingQuestions.length > 0 ||
        goldfishError ||
        (draft?.goldfishModeUsed !== "deep_verified" &&
          canSendMessage &&
          canCallTools)),
  );
  const hasSecondaryNotes = Boolean(
    readyResult &&
      (readyResult.changeSummary.trim() || readyResult.correctedInput.trim()),
  );

  // Stepped progress indicator for in-flight state
  const flightStep =
    draft?.status === "goldfish_pending"
      ? 2
      : elapsedSeconds >= 8
        ? 2
        : elapsedSeconds >= 3
          ? 1
          : 0;

  return (
    <div className="ib-main">
      <div className="ib-scroll">
        {(crossWorkspaceNote || workspaceMismatch) && (
          <div className="ib-banner ib-banner--warn">
            <span>
              {crossWorkspaceNote ??
                `Active workspace (${liveWorkspaceRoot?.split("/").filter(Boolean).pop()}) differs from selected project.`}
            </span>
            {liveWorkspaceRoot && canCallTools && (
              <button
                type="button"
                className="ib-btn ib-btn--xs"
                onClick={() => void onSelectProject(liveWorkspaceRoot)}
              >
                Sync Workspace
              </button>
            )}
          </div>
        )}

        {feedbackBanner && (
          <div
            className={`ib-banner ${
              feedbackBanner.tone === "error"
                ? "ib-banner--error"
                : feedbackBanner.tone === "warn"
                  ? "ib-banner--warn"
                  : feedbackBanner.tone === "ok"
                    ? "ib-banner--ok"
                    : "ib-banner--info"
            }`}
          >
            <span>{feedbackBanner.text}</span>
            <button
              type="button"
              className="ib-icon-btn"
              style={{ width: 20, height: 20 }}
              aria-label="Dismiss message"
              onClick={onClearFeedback}
            >
              <IconClose size={11} />
            </button>
          </div>
        )}

        {!activeProject && (
          <div className="ib-card">
            <div className="ib-row-between">
              <div className="ib-row" style={{ gap: 6 }}>
                <IconFolder size={14} />
                <span className="ib-strong">Connect a project</span>
              </div>
              {canCallTools && (
                <button
                  type="button"
                  className="ib-btn ib-btn--ghost ib-btn--xs"
                  disabled={discoveringProjects}
                  onClick={() => void onRefreshDiscovery()}
                >
                  <IconRefresh size={11} />
                  {discoveringProjects ? "Scanning…" : "Rescan"}
                </button>
              )}
            </div>
            <p className="ib-empty-desc">
              Pick a folder with Finder or click any auto-detected repository
              below — no path copy-pasting needed.
            </p>
            {canCallTools ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {canPickFolder && (
                  <button
                    type="button"
                    className="ib-btn ib-btn--primary"
                    style={{ width: "100%", justifyContent: "center" }}
                    disabled={browsing || binding}
                    onClick={() => void handleBrowseClick()}
                  >
                    <IconFolder size={13} />
                    {browsing ? "Opening Finder…" : "Browse Folder in Finder…"}
                  </button>
                )}

                {discoveredProjects.length > 0 && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    <span className="ib-section-label">
                      Detected projects on this Mac
                    </span>
                    <div
                      className="ib-project-list"
                      style={{ maxHeight: 190, overflowY: "auto" }}
                    >
                      {discoveredProjects.slice(0, 12).map((project) => (
                        <button
                          key={project.canonicalRoot}
                          type="button"
                          disabled={binding || browsing}
                          className="ib-project-item"
                          onClick={() => void handleBindPath(project.canonicalRoot)}
                        >
                          <div className="ib-project-item-top">
                            <span className="ib-project-item-name">
                              {project.name}
                            </span>
                            <span className="ib-project-item-meta">
                              {project.source === "workspace"
                                ? "Active workspace"
                                : project.markers.slice(0, 2).join(" · ") ||
                                  (project.isGitRepo ? "Git" : "Folder")}
                            </span>
                          </div>
                          <div className="ib-project-item-path">
                            {project.canonicalRoot}
                          </div>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {bindError && (
                  <div className="ib-xs" style={{ color: "var(--ib-err-fg)" }}>
                    {bindError}
                  </div>
                )}

                <details className="ib-disclosure">
                  <summary style={{ fontSize: 11.5 }}>
                    <span className="ib-disclosure-summary-left">
                      <span className="ib-disclosure-caret">▸</span>
                      <span>Or paste a folder path manually…</span>
                    </span>
                  </summary>
                  <form
                    onSubmit={handleBindSubmit}
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: 6,
                      marginTop: 8,
                    }}
                  >
                    <input
                      type="text"
                      className="ib-input ib-input--mono"
                      placeholder="/path/to/your/project"
                      value={bindPath}
                      onChange={(event) => {
                        setBindPath(event.target.value);
                        if (bindError) setBindError(null);
                      }}
                      disabled={binding || browsing}
                    />
                    <div className="ib-row" style={{ justifyContent: "flex-end" }}>
                      <button
                        type="submit"
                        className="ib-btn ib-btn--primary ib-btn--xs"
                        disabled={binding || browsing || !bindPath.trim()}
                      >
                        {binding ? "Scanning…" : "Open Path"}
                      </button>
                    </div>
                  </form>
                </details>
              </div>
            ) : (
              <div className="ib-xs ib-muted">
                Tool access is unavailable in this host view.
              </div>
            )}
          </div>
        )}

        {/* Airy Centred Welcome State */}
        {activeProject && !draft && (
          <div className="ib-hero">
            <div className="ib-hero-orb" aria-hidden="true">
              <IconBrandMark size={22} />
            </div>
            <h1 className="ib-hero-title">
              What are we building in {activeProject.name}?
            </h1>
            <p className="ib-hero-desc">{getHeroSubtitle(activeProject)}</p>

            <div className="ib-hero-starters">
              {QUICK_STARTERS.map((starter) => (
                <button
                  key={starter.label}
                  type="button"
                  className="ib-starter"
                  onClick={() => handleStarterClick(starter.prompt)}
                >
                  {starter.label}
                </button>
              ))}
            </div>

            {changedItems.length > 0 && (
              <details
                className="ib-disclosure ib-disclosure--quiet"
                style={{ width: "100%", maxWidth: 360, marginTop: 6, textAlign: "left" }}
              >
                <summary style={{ justifyContent: "center" }}>
                  <span className="ib-disclosure-summary-left">
                    <span className="ib-dot ib-dot--live" />
                    <span className="ib-xs ib-subtle">
                      {changedItems.length} file
                      {changedItems.length === 1 ? "" : "s"} changed since last prompt
                    </span>
                    <span className="ib-disclosure-caret">▸</span>
                  </span>
                </summary>
                <div className="ib-change-list" style={{ marginTop: 8 }}>
                  {changedItems.slice(0, 12).map((item) => (
                    <div key={`${item.kind}:${item.path}`} className="ib-change-row">
                      <span className={`ib-kind-tag ib-kind-tag--${item.kind}`}>
                        {item.kind === "added"
                          ? "A"
                          : item.kind === "deleted"
                            ? "D"
                            : "M"}
                      </span>
                      {item.kind === "deleted" ? (
                        <span
                          className="ib-mono ib-xs ib-subtle"
                          style={{
                            flex: 1,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {item.path}
                        </span>
                      ) : (
                        <button
                          type="button"
                          className="ib-change-path"
                          style={{ flex: 1 }}
                          onClick={() => void onOpenFile(item.path)}
                          title={`Open ${item.path}`}
                        >
                          {item.path}
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </details>
            )}
          </div>
        )}

        {/* Alive Stepped In-Flight State */}
        {draft && isInFlight && (
          <div className="ib-flight-card" role="status" aria-live="polite">
            <div className="ib-shimmer-bar" aria-hidden="true" />
            <div className="ib-row-between">
              <div className="ib-row" style={{ gap: 8 }}>
                <span className="ib-spinner" aria-hidden="true" />
                <span className="ib-strong">
                  {draft.status === "goldfish_pending"
                    ? "Running Deep Goldfish Audit"
                    : "Translating your intent"}
                </span>
              </div>
              <span className="ib-mono ib-xs ib-subtle">
                {formatElapsed(elapsedSeconds)}
              </span>
            </div>

            <div className="ib-steps">
              <span
                className={`ib-step ${
                  flightStep > 0 ? "ib-step--done" : "ib-step--active"
                }`}
              >
                {flightStep > 0 ? <IconCheck size={11} /> : <span className="ib-dot" />}
                Reading repo
              </span>
              <span className="ib-meta-sep">→</span>
              <span
                className={`ib-step ${
                  flightStep > 1
                    ? "ib-step--done"
                    : flightStep === 1
                      ? "ib-step--active"
                      : ""
                }`}
              >
                {flightStep > 1 ? <IconCheck size={11} /> : <span className="ib-dot" />}
                Refining prompt
              </span>
              <span className="ib-meta-sep">→</span>
              <span
                className={`ib-step ${flightStep >= 2 ? "ib-step--active" : ""}`}
              >
                <span className="ib-dot" />
                {draft.status === "goldfish_pending" ? "Deep audit" : "Self-checking"}
              </span>
            </div>

            <div className="ib-xs ib-muted" style={{ wordBreak: "break-word" }}>
              “{draft.rawText}”
            </div>

            {goldfishError && (
              <div className="ib-banner ib-banner--error">
                <span>{goldfishError}</span>
                {canSendMessage && canCallTools && (
                  <button
                    type="button"
                    className="ib-btn ib-btn--xs"
                    onClick={() => void onRunDeepGoldfish(draft.draftId)}
                  >
                    Retry Audit
                  </button>
                )}
              </div>
            )}

            {!canSendMessage && (
              <div className="ib-xs ib-muted">
                Still polling status. Dispatching new background turns requires
                the project chat side pane.
              </div>
            )}

            {timedOut && (
              <div className="ib-card ib-card--subtle">
                <div className="ib-xs" style={{ color: "var(--ib-warn-fg)" }}>
                  Taking longer than {preferences.timeoutSeconds}s — still
                  listening in the background.
                </div>
                <div className="ib-row">
                  {canSendMessage && canCallTools && (
                    <button
                      type="button"
                      className="ib-btn ib-btn--xs ib-btn--primary"
                      onClick={() => void onRetryDraft(draft)}
                    >
                      <IconRefresh size={11} />
                      Retry
                    </button>
                  )}
                  <button
                    type="button"
                    className="ib-btn ib-btn--xs"
                    disabled={!canCallTools}
                    title="Copy a zero-quota redacted Context Pack to paste anywhere"
                    onClick={() => void onCopyContextPack(draft.rawText)}
                  >
                    <IconCopy size={11} />
                    Copy Context Pack
                  </button>
                  <button
                    type="button"
                    className="ib-btn ib-btn--xs"
                    disabled={!translatorPromptAvailable}
                    title={
                      translatorPromptAvailable
                        ? "Copy the background translator prompt"
                        : "Original prompt is unavailable after panel reload"
                    }
                    onClick={() => void onCopyTranslatorPrompt(draft.draftId)}
                  >
                    <IconCopy size={11} />
                    Copy Translator Prompt
                  </button>
                  {canSendMessage && (
                    <button
                      type="button"
                      className="ib-btn ib-btn--xs"
                      onClick={() => void onSendFallback(draft)}
                    >
                      <IconSend size={11} />
                      Fallback: Send Raw + Context
                    </button>
                  )}
                </div>
              </div>
            )}

            <div className="ib-row" style={{ justifyContent: "flex-end" }}>
              <button
                type="button"
                className="ib-btn ib-btn--ghost ib-btn--xs ib-btn--danger"
                disabled={!canCallTools}
                onClick={() => void onCancelDraft(draft.draftId)}
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {draft && (draft.status === "cancelled" || draft.status === "failed") && (
          <div className="ib-card">
            <div className="ib-row-between">
              <span
                className={`ib-badge ${
                  draft.status === "failed" ? "ib-badge--err" : "ib-badge--warn"
                }`}
              >
                {draft.status === "failed" ? "Translation failed" : "Cancelled"}
              </span>
              <button
                type="button"
                className="ib-btn ib-btn--ghost ib-btn--xs"
                onClick={onDismissDraft}
              >
                Dismiss
              </button>
            </div>
            <div className="ib-xs ib-muted" style={{ wordBreak: "break-word" }}>
              {draft.error ?? draft.rawText}
            </div>
            <div className="ib-row" style={{ justifyContent: "flex-end" }}>
              {canCallTools && (
                <button
                  type="button"
                  className="ib-btn ib-btn--xs"
                  title="Copy a zero-quota redacted Context Pack to paste anywhere"
                  onClick={() => void onCopyContextPack(draft.rawText)}
                >
                  <IconCopy size={11} />
                  Copy Context Pack
                </button>
              )}
              {canSendMessage && canCallTools && (
                <button
                  type="button"
                  className="ib-btn ib-btn--xs ib-btn--primary"
                  onClick={() => void onRetryDraft(draft)}
                >
                  <IconRefresh size={11} />
                  Retry
                </button>
              )}
            </div>
          </div>
        )}

        {/* Borderless Editorial Review Sheet */}
        {draft && readyResult && (
          <div className="ib-sheet">
            {/* Single quiet metadata strip */}
            <div className="ib-meta-strip">
              <div className="ib-meta-items">
                <span className="ib-meta-chip ib-meta-chip--scope">
                  {readyResult.scopeLabel}
                </span>
                <span className="ib-meta-sep">·</span>
                <span className="ib-meta-chip">
                  <span className={confidenceDotClass} aria-hidden="true" />
                  {readyResult.confidence} confidence
                </span>
                {goldfishLabel && (
                  <>
                    <span className="ib-meta-sep">·</span>
                    <span className="ib-meta-chip">
                      <IconShield size={11} />
                      {goldfishLabel}
                    </span>
                  </>
                )}
                <span className="ib-meta-sep">·</span>
                <span className="ib-mono ib-xs ib-subtle">
                  {seniorWordCount.toLocaleString()}w
                </span>
              </div>
              <button
                type="button"
                className="ib-icon-btn"
                title="Start fresh"
                aria-label="Close review card"
                onClick={onDismissDraft}
              >
                <IconClose size={12} />
              </button>
            </div>

            {/* Clean plain-English summary */}
            <div className="ib-lead">{readyResult.understoodSummary}</div>

            <div className="ib-divider" />

            {/* Borderless editorial prompt + quiet Edit/files toolbar */}
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              <div className="ib-row-between">
                <span className="ib-section-label">Ready prompt</span>
                <div className="ib-row" style={{ gap: 8 }}>
                  <label className="ib-checkbox">
                    <input
                      type="checkbox"
                      checked={includeFiles}
                      onChange={(event) => setIncludeFiles(event.target.checked)}
                    />
                    <span>Include files</span>
                  </label>
                  <button
                    type="button"
                    className="ib-btn ib-btn--ghost ib-btn--xs"
                    onClick={() => {
                      if (isEditingPrompt) {
                        void onFlushSeniorPrompt();
                        setIsEditingPrompt(false);
                      } else {
                        setIsEditingPrompt(true);
                        window.requestAnimationFrame(() =>
                          seniorRef.current?.focus(),
                        );
                      }
                    }}
                  >
                    {isEditingPrompt ? (
                      <>
                        <IconCheck size={11} />
                        Done
                      </>
                    ) : (
                      <>
                        <IconEdit size={11} />
                        Edit
                      </>
                    )}
                  </button>
                </div>
              </div>

              {isEditingPrompt ? (
                <textarea
                  ref={seniorRef}
                  className="ib-textarea ib-textarea--prompt"
                  aria-label="Senior-level prompt"
                  value={readyResult.seniorPrompt}
                  onChange={(event) =>
                    onSeniorPromptEdit(draft.draftId, event.target.value)
                  }
                  onBlur={() => void onFlushSeniorPrompt()}
                />
              ) : (
                <PromptPreview markdown={readyResult.seniorPrompt} />
              )}
            </div>

            {/* Primary Action Bar */}
            <div className="ib-action-bar">
              {canSendMessage && (
                <button
                  type="button"
                  className="ib-btn ib-btn--primary"
                  onClick={() => void onSendToChat(includeFiles)}
                >
                  <IconSend size={12} />
                  Send to Chat
                </button>
              )}
              <button
                type="button"
                className={`ib-btn${copiedId ? " ib-btn--copied" : ""}`}
                onClick={() => void handleCopyClick()}
              >
                {copiedId ? <IconCheck size={12} /> : <IconCopy size={12} />}
                {copiedId ? "Copied" : "Copy"}
              </button>
              {canUpdateContext && (
                <button
                  type="button"
                  className="ib-btn"
                  onClick={() => void onAttachPill()}
                >
                  <IconPaperclip size={12} />
                  Attach Pill
                </button>
              )}
              {canSendMessage && canCallTools && (
                <button
                  type="button"
                  className="ib-btn ib-btn--ghost"
                  onClick={() =>
                    void onTranslate({
                      rawText: draft.rawText,
                      replyToDraftId: draft.draftId,
                    })
                  }
                >
                  <IconRefresh size={12} />
                  Re-translate
                </button>
              )}
            </div>

            {/* Quiet Secondary Details */}
            {(referencedFiles.length > 0 ||
              showGoldfishSection ||
              readyResult.suggestedGlossaryEntries.length > 0 ||
              hasSecondaryNotes) && (
              <div className="ib-details-stack">
                {referencedFiles.length > 0 && (
                  <div className="ib-row" style={{ gap: 5 }}>
                    <span className="ib-xs ib-subtle">
                      {referencedFiles.length} file
                      {referencedFiles.length === 1 ? "" : "s"}
                    </span>
                    {visibleFiles.map((file) =>
                      file.verified ? (
                        <button
                          key={file.path}
                          type="button"
                          className="ib-file-pill"
                          title={
                            file.reason
                              ? `${file.path} — ${file.reason}`
                              : `Open ${file.path}`
                          }
                          onClick={() => void onOpenFile(file.path)}
                        >
                          <span
                            className="ib-dot ib-dot--ok"
                            aria-hidden="true"
                          />
                          <span>{fileBasename(file.path)}</span>
                        </button>
                      ) : (
                        <span
                          key={file.path}
                          className="ib-file-pill ib-file-pill--unverified"
                          title={
                            file.reason
                              ? `${file.path} (not verified in repo) — ${file.reason}`
                              : `${file.path} (not verified in repo)`
                          }
                        >
                          <span
                            className="ib-dot ib-dot--warn"
                            aria-hidden="true"
                          />
                          <span>{fileBasename(file.path)}</span>
                        </span>
                      ),
                    )}
                    {hiddenFileCount > 0 && (
                      <button
                        type="button"
                        className="ib-file-pill ib-file-pill--toggle"
                        onClick={() => setShowAllFiles((prev) => !prev)}
                      >
                        {showAllFiles ? "Show less" : `+${hiddenFileCount} more`}
                      </button>
                    )}
                  </div>
                )}

                {showGoldfishSection && (
                  <details
                    key={`${draft.draftId}:${hasUrgentGoldfish ? "open" : "closed"}`}
                    className="ib-disclosure"
                    open={hasUrgentGoldfish}
                  >
                    <summary>
                      <span className="ib-disclosure-summary-left">
                        <span className="ib-disclosure-caret">▸</span>
                        <span
                          className={`ib-dot ${
                            hasUrgentGoldfish
                              ? "ib-dot--err"
                              : readyResult.goldfishFindings.length > 0
                                ? "ib-dot--warn"
                                : "ib-dot--ok"
                          }`}
                        />
                        <span>
                          Goldfish ·{" "}
                          {summarizeGoldfishFindings(
                            readyResult.goldfishFindings,
                            readyResult.clarifyingQuestions.length,
                          )}
                        </span>
                      </span>
                      {draft.goldfishModeUsed !== "deep_verified" &&
                        canSendMessage &&
                        canCallTools && (
                          <button
                            type="button"
                            className="ib-btn ib-btn--ghost ib-btn--xs"
                            onClick={(event) => {
                              event.preventDefault();
                              event.stopPropagation();
                              void onRunDeepGoldfish(draft.draftId);
                            }}
                          >
                            <IconShield size={11} />
                            Deep Audit
                          </button>
                        )}
                    </summary>

                    <div
                      style={{
                        display: "flex",
                        flexDirection: "column",
                        gap: 8,
                        marginTop: 9,
                      }}
                    >
                      {goldfishError && (
                        <div
                          className="ib-xs"
                          style={{ color: "var(--ib-err-fg)" }}
                        >
                          {goldfishError}
                        </div>
                      )}

                      {readyResult.goldfishFindings.length > 0 && (
                        <div
                          style={{
                            display: "flex",
                            flexDirection: "column",
                            gap: 5,
                          }}
                        >
                          {readyResult.goldfishFindings.map((finding, idx) => (
                            <div key={idx} className="ib-finding">
                              <span
                                className={`ib-badge ${
                                  finding.severity === "Blocker"
                                    ? "ib-badge--err"
                                    : finding.severity === "Major"
                                      ? "ib-badge--warn"
                                      : "ib-badge--info"
                                }`}
                              >
                                {finding.severity}
                              </span>
                              <div style={{ minWidth: 0 }}>
                                <span className="ib-xs ib-subtle ib-mono">
                                  {finding.lens}:{" "}
                                </span>
                                <span className="ib-finding-note">
                                  {finding.note}
                                </span>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}

                      {readyResult.clarifyingQuestions.length > 0 && (
                        <div
                          style={{
                            display: "flex",
                            flexDirection: "column",
                            gap: 7,
                          }}
                        >
                          {readyResult.clarifyingQuestions.map((item, qIdx) => (
                            <div
                              key={qIdx}
                              style={{
                                display: "flex",
                                flexDirection: "column",
                                gap: 5,
                              }}
                            >
                              <div className="ib-xs ib-strong">
                                {item.question}
                              </div>
                              <div className="ib-row">
                                {item.options.map((opt) => (
                                  <button
                                    key={opt}
                                    type="button"
                                    className="ib-chip"
                                    onClick={() => {
                                      onRefineWithOption(
                                        draft.draftId,
                                        item.question,
                                        opt,
                                      );
                                      window.requestAnimationFrame(() =>
                                        composerRef.current?.focus(),
                                      );
                                    }}
                                  >
                                    {opt}
                                  </button>
                                ))}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </details>
                )}

                {readyResult.suggestedGlossaryEntries.length > 0 && (
                  <div
                    style={{ display: "flex", flexDirection: "column", gap: 5 }}
                  >
                    <span className="ib-section-label">Suggested mappings</span>
                    {readyResult.suggestedGlossaryEntries.map((entry) => {
                      const key = mappingKey(entry);
                      const saved = savedMappingKeys.has(key);
                      return (
                        <div key={key} className="ib-mapping-row">
                          <div style={{ minWidth: 0, wordBreak: "break-word" }}>
                            <span className="ib-mono">{entry.rawPhrase}</span>
                            <span className="ib-subtle"> → </span>
                            <span>{entry.engineeringMeaning}</span>
                          </div>
                          <button
                            type="button"
                            className="ib-btn ib-btn--xs"
                            disabled={saved || !canCallTools}
                            onClick={() => void onSaveSuggestedMapping(entry)}
                          >
                            {saved ? (
                              <>
                                <IconCheck size={10} />
                                Saved
                              </>
                            ) : (
                              "Save"
                            )}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}

                {hasSecondaryNotes && (
                  <details className="ib-disclosure ib-disclosure--quiet">
                    <summary>
                      <span className="ib-disclosure-summary-left">
                        <span className="ib-disclosure-caret">▸</span>
                        <span className="ib-xs ib-subtle">
                          Workspace notes &amp; original wording
                        </span>
                      </span>
                    </summary>
                    <div
                      className="ib-disclosure-body"
                      style={{ display: "flex", flexDirection: "column", gap: 8 }}
                    >
                      {readyResult.changeSummary.trim() && (
                        <div>
                          <div className="ib-xs ib-strong" style={{ marginBottom: 2 }}>
                            Workspace state
                          </div>
                          <div className="ib-xs ib-muted">
                            {readyResult.changeSummary}
                          </div>
                        </div>
                      )}
                      {readyResult.correctedInput.trim() && (
                        <div spellCheck={false}>
                          <div className="ib-xs ib-strong" style={{ marginBottom: 2 }}>
                            Read as
                          </div>
                          <div className="ib-xs ib-muted">
                            {readyResult.correctedInput}
                          </div>
                        </div>
                      )}
                    </div>
                  </details>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Floating Pill Composer */}
      <div className="ib-composer">
        {replyToDraftId && (
          <div className="ib-row-between" style={{ padding: "0 4px" }}>
            <span className="ib-badge ib-badge--info">
              Refining current draft
            </span>
            <button
              type="button"
              className="ib-btn ib-btn--ghost ib-btn--xs"
              onClick={onClearReplyTo}
            >
              <IconClose size={10} />
              Clear
            </button>
          </div>
        )}

        <div className="ib-composer-box">
          <textarea
            ref={composerRef}
            className="ib-composer-input"
            aria-label="Rough prompt input"
            spellCheck={false}
            placeholder="Describe what you want in plain English…"
            value={composerText}
            onChange={(event) => onComposerTextChange(event.target.value)}
            onKeyDown={handleComposerKeyDown}
          />
          <div className="ib-composer-bar">
            <div className="ib-composer-controls">
              <select
                className="ib-select"
                aria-label="Translation depth"
                value={depth}
                onChange={(event) =>
                  onDepthChange(event.target.value as TranslationDepth)
                }
              >
                <option value="match_scope">Match Scope</option>
                <option value="quick_fix">Quick Fix</option>
                <option value="senior_spec">Senior Spec</option>
                <option value="architecture">Architecture</option>
              </select>

              <select
                className="ib-select"
                aria-label="Goldfish check mode"
                value={goldfishMode}
                onChange={(event) =>
                  onGoldfishModeChange(event.target.value as GoldfishMode)
                }
              >
                <option value="auto">Goldfish: Auto</option>
                <option value="deep">Goldfish: Deep</option>
                <option value="off">Goldfish: Off</option>
              </select>
            </div>

            <div className="ib-row" style={{ gap: 5 }}>
              {canCallTools && (
                <button
                  type="button"
                  className="ib-btn ib-btn--ghost ib-btn--xs"
                  disabled={!activeProject || !composerText.trim()}
                  onClick={() => void onCopyContextPack()}
                  title="Copy zero-quota Context Pack (works even when model quota is exhausted)"
                >
                  <IconCopy size={11} />
                  Context Pack
                </button>
              )}
              {canSendMessage && canCallTools ? (
                <button
                  type="button"
                  className="ib-btn ib-btn--primary ib-btn--xs ib-btn--pill"
                  disabled={
                    !activeProject || !composerText.trim() || isDispatching
                  }
                  onClick={() => void onTranslate()}
                  title="Translate (Enter)"
                >
                  <IconArrowUp size={12} />
                  {isDispatching ? "Sending…" : "Translate"}
                </button>
              ) : (
                <span className="ib-xs ib-subtle">
                  Open in chat pane to translate
                </span>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
