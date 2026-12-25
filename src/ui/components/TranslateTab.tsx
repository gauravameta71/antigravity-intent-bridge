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
  IconCheck,
  IconClose,
  IconCopy,
  IconFile,
  IconFolder,
  IconPaperclip,
  IconRefresh,
  IconSend,
  IconShield,
} from "./Icons";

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

function getProductSummary(project: ProjectRecord): string {
  const note = project.userProductNote?.trim();
  if (note) {
    return note.length > 220 ? `${note.slice(0, 217)}…` : note;
  }
  const readme = project.brief.readmeExcerpt?.replace(/\s+/g, " ").trim();
  if (readme) {
    return readme.length > 220 ? `${readme.slice(0, 217)}…` : readme;
  }
  if (project.brief.stack.length > 0) {
    return `Watching ${project.name} (${project.brief.stack.slice(0, 4).join(", ")}). Describe roughly what you want and I will ground it in your repo.`;
  }
  return `Watching ${project.name}. Drop a rough thought or typo-heavy request below to turn it into a crisp senior-engineer prompt.`;
}

function formatElapsed(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = Math.max(0, seconds % 60);
  return mins > 0 ? `${mins}m ${String(secs).padStart(2, "0")}s` : `${secs}s`;
}

function mappingKey(entry: SuggestedGlossaryEntry): string {
  return `${entry.kind}:${entry.rawPhrase.trim().toLowerCase()}`;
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
  const [bindPath, setBindPath] = useState("");
  const [bindError, setBindError] = useState<string | null>(null);
  const [binding, setBinding] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const seniorRef = useRef<HTMLTextAreaElement | null>(null);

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
    el.style.height = `${Math.min(140, Math.max(44, el.scrollHeight))}px`;
  }, [composerText]);

  // Auto-size senior prompt textarea
  const seniorText = draft?.result?.seniorPrompt ?? "";
  useEffect(() => {
    const el = seniorRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(340, Math.max(104, el.scrollHeight))}px`;
  }, [seniorText, draft?.draftId]);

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

  const goldfishBadge = draft?.goldfishModeUsed
    ? draft.goldfishModeUsed === "deep_verified"
      ? { label: "Deep Goldfish Verified", cls: "ib-badge--ok" }
      : draft.goldfishModeUsed === "self_checked"
        ? { label: "Self-checked", cls: "ib-badge--info" }
        : { label: "Goldfish Off", cls: "" }
    : draft?.goldfishMode === "off"
      ? { label: "Goldfish Off", cls: "" }
      : null;

  const confidenceBadgeClass =
    draft?.result?.confidence === "high"
      ? "ib-badge--ok"
      : draft?.result?.confidence === "medium"
        ? "ib-badge--warn"
        : draft?.result?.confidence === "low"
          ? "ib-badge--err"
          : "";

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
                  <summary style={{ fontSize: 11 }}>
                    Or paste a folder path manually…
                  </summary>
                  <form
                    onSubmit={handleBindSubmit}
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: 6,
                      marginTop: 6,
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

        {activeProject && !draft && (
          <div className="ib-empty">
            <p className="ib-empty-title">{activeProject.name}</p>
            <p className="ib-empty-desc">{getProductSummary(activeProject)}</p>

            {changedItems.length > 0 && (
              <details className="ib-disclosure">
                <summary>
                  <span className="ib-dot ib-dot--live" />
                  <span>
                    Since last prompt: {changedItems.length} changed
                  </span>
                </summary>
                <div className="ib-change-list" style={{ marginTop: 6 }}>
                  {changedItems.slice(0, 14).map((item) => (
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
                  {changedItems.length > 14 && (
                    <span className="ib-xs ib-subtle">
                      +{changedItems.length - 14} more in Context tab
                    </span>
                  )}
                </div>
              </details>
            )}

            <div className="ib-row" style={{ marginTop: 2 }}>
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
          </div>
        )}

        {draft && isInFlight && (
          <div className="ib-card" role="status" aria-live="polite">
            <div className="ib-row-between">
              <div className="ib-row" style={{ gap: 8 }}>
                <span className="ib-spinner" aria-hidden="true" />
                <span className="ib-strong">
                  {draft.status === "goldfish_pending"
                    ? "Running Deep Goldfish Audit…"
                    : "Reading project files & decoding intent…"}
                </span>
              </div>
              <span className="ib-mono ib-xs ib-subtle">
                {formatElapsed(elapsedSeconds)}
              </span>
            </div>

            <div className="ib-xs ib-muted" style={{ wordBreak: "break-word" }}>
              {draft.rawText}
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
                {!translatorPromptAvailable && (
                  <div className="ib-xs ib-subtle">
                    Copy Translator Prompt is unavailable after reloading the
                    pane mid-flight; Retry or Fallback still work.
                  </div>
                )}
              </div>
            )}

            <div className="ib-row" style={{ justifyContent: "flex-end" }}>
              <button
                type="button"
                className="ib-btn ib-btn--xs ib-btn--danger"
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

        {draft && draft.status === "ready" && draft.result && (
          <div className="ib-card">
            {/* Review header badges */}
            <div className="ib-row-between">
              <div className="ib-row">
                <span className="ib-badge ib-badge--info">
                  {draft.result.scopeLabel}
                </span>
                <span className={`ib-badge ${confidenceBadgeClass}`}>
                  {draft.result.confidence} confidence
                </span>
                {goldfishBadge && (
                  <span className={`ib-badge ${goldfishBadge.cls}`}>
                    <IconShield size={10} />
                    {goldfishBadge.label}
                  </span>
                )}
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

            {/* Subtle collapsed Read as... disclosure */}
            {draft.result.correctedInput.trim() && (
              <details className="ib-disclosure">
                <summary>Read as…</summary>
                <div className="ib-disclosure-body" spellCheck={false}>
                  {draft.result.correctedInput}
                </div>
              </details>
            )}

            {/* What I understood */}
            <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
              <span className="ib-section-label">What I understood</span>
              <div className="ib-sm" style={{ wordBreak: "break-word" }}>
                {draft.result.understoodSummary}
              </div>
            </div>

            {/* Referenced files + change summary */}
            {(draft.result.referencedFiles.length > 0 ||
              draft.result.changeSummary.trim()) && (
              <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                <span className="ib-section-label">Matched context</span>
                {draft.result.referencedFiles.length > 0 && (
                  <div className="ib-row">
                    {draft.result.referencedFiles.map((file) =>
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
                          <IconFile size={10} />
                          <span>{file.path}</span>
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
                          <IconFile size={10} />
                          <span>{file.path}</span>
                          <span style={{ opacity: 0.8 }}>· unverified</span>
                        </span>
                      ),
                    )}
                  </div>
                )}
                {draft.result.changeSummary.trim() && (
                  <div className="ib-xs ib-muted">
                    {draft.result.changeSummary}
                  </div>
                )}
              </div>
            )}

            {/* Editable Senior Prompt */}
            <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
              <div className="ib-row-between">
                <div className="ib-row" style={{ gap: 6 }}>
                  <span className="ib-section-label">Senior-level prompt</span>
                  <span className="ib-xs ib-subtle ib-mono">
                    {seniorWordCount}w
                  </span>
                </div>
                <label className="ib-checkbox">
                  <input
                    type="checkbox"
                    checked={includeFiles}
                    onChange={(event) => setIncludeFiles(event.target.checked)}
                  />
                  <span>Include referenced file list</span>
                </label>
              </div>
              <textarea
                ref={seniorRef}
                className="ib-textarea"
                aria-label="Senior-level prompt"
                value={draft.result.seniorPrompt}
                onChange={(event) =>
                  onSeniorPromptEdit(draft.draftId, event.target.value)
                }
                onBlur={() => void onFlushSeniorPrompt()}
              />
            </div>

            {/* Goldfish Check */}
            {(draft.result.goldfishFindings.length > 0 ||
              draft.result.clarifyingQuestions.length > 0 ||
              goldfishError ||
              (draft.goldfishModeUsed !== "deep_verified" &&
                canSendMessage &&
                canCallTools)) && (
              <div className="ib-card ib-card--subtle">
                <div className="ib-row-between">
                  <span className="ib-section-label">Goldfish Check</span>
                  {draft.goldfishModeUsed !== "deep_verified" &&
                    canSendMessage &&
                    canCallTools && (
                      <button
                        type="button"
                        className="ib-btn ib-btn--xs"
                        onClick={() => void onRunDeepGoldfish(draft.draftId)}
                      >
                        <IconShield size={11} />
                        Deep Goldfish Audit
                      </button>
                    )}
                </div>

                {goldfishError && (
                  <div className="ib-xs" style={{ color: "var(--ib-err-fg)" }}>
                    {goldfishError}
                  </div>
                )}

                {draft.result.goldfishFindings.length > 0 && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    {draft.result.goldfishFindings.map((finding, idx) => (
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
                          <span className="ib-finding-note">{finding.note}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {draft.result.clarifyingQuestions.length > 0 && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                    {draft.result.clarifyingQuestions.map((item, qIdx) => (
                      <div
                        key={qIdx}
                        style={{ display: "flex", flexDirection: "column", gap: 4 }}
                      >
                        <div className="ib-xs ib-strong">{item.question}</div>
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
            )}

            {/* Suggested Glossary Mappings */}
            {draft.result.suggestedGlossaryEntries.length > 0 && (
              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                <span className="ib-section-label">Suggested mappings</span>
                {draft.result.suggestedGlossaryEntries.map((entry) => {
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

            {/* Action bar */}
            <div className="ib-row" style={{ paddingTop: 2 }}>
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
              <button
                type="button"
                className="ib-btn"
                onClick={() => void handleCopyClick()}
              >
                {copiedId ? <IconCheck size={12} /> : <IconCopy size={12} />}
                {copiedId ? "Copied" : "Copy"}
              </button>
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
          </div>
        )}
      </div>

      {/* Pinned bottom composer */}
      <div className="ib-composer">
        {replyToDraftId && (
          <div className="ib-row-between">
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
            placeholder="Vent or describe roughly what you want — typos are totally fine…"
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

            <div className="ib-row" style={{ gap: 6 }}>
              {canCallTools && (
                <button
                  type="button"
                  className="ib-btn ib-btn--xs"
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
                  className="ib-btn ib-btn--primary ib-btn--xs"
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
