import { useEffect, useState } from "react";
import type {
  ArchiveStatus,
  GoldfishMode,
  Preferences,
  ProjectDelta,
  ProjectRecord,
  TranslationDepth,
} from "../../shared/types";
import { IconCheck, IconCopy, IconRefresh } from "./Icons";

export interface ContextTabProps {
  activeProject: ProjectRecord | null;
  delta: ProjectDelta | null;
  preferences: Preferences;
  archiveStatus: ArchiveStatus;
  egmBootstrapCommand?: string;
  canCallTools: boolean;
  onRefreshScan: () => Promise<void>;
  onSaveProductContext: (
    productNote: string,
    writeToRepo: boolean,
  ) => Promise<void>;
  onSavePreferences: (patch: Partial<Preferences>) => Promise<void>;
  onCopyText: (text: string) => Promise<boolean>;
  onOpenFile: (relPath: string) => Promise<void>;
}

export function ContextTab({
  activeProject,
  delta,
  preferences,
  archiveStatus,
  egmBootstrapCommand,
  canCallTools,
  onRefreshScan,
  onSaveProductContext,
  onSavePreferences,
  onCopyText,
  onOpenFile,
}: ContextTabProps) {
  const [note, setNote] = useState(activeProject?.userProductNote ?? "");
  const [timeoutInput, setTimeoutInput] = useState(
    String(preferences.timeoutSeconds),
  );
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<{
    tone: "ok" | "error";
    text: string;
  } | null>(null);
  const [copiedCmd, setCopiedCmd] = useState(false);

  useEffect(() => {
    setNote(activeProject?.userProductNote ?? "");
  }, [activeProject?.projectId, activeProject?.userProductNote]);

  useEffect(() => {
    setTimeoutInput(String(preferences.timeoutSeconds));
  }, [preferences.timeoutSeconds]);

  async function runAction(
    key: string,
    fn: () => Promise<string>,
  ): Promise<void> {
    setBusyAction(key);
    setStatusMsg(null);
    try {
      const okText = await fn();
      setStatusMsg({ tone: "ok", text: okText });
    } catch (err) {
      setStatusMsg({
        tone: "error",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleCopyEgm() {
    if (!egmBootstrapCommand) return;
    const ok = await onCopyText(egmBootstrapCommand);
    if (ok) {
      setCopiedCmd(true);
      window.setTimeout(() => setCopiedCmd(false), 1600);
    }
  }

  function commitTimeout() {
    const parsed = Number.parseInt(timeoutInput, 10);
    if (Number.isNaN(parsed)) {
      setTimeoutInput(String(preferences.timeoutSeconds));
      return;
    }
    const clamped = Math.min(600, Math.max(15, parsed));
    setTimeoutInput(String(clamped));
    if (clamped !== preferences.timeoutSeconds) {
      void runAction("prefs", async () => {
        await onSavePreferences({ timeoutSeconds: clamped });
        return "Timeout preference saved.";
      });
    }
  }

  const recentFeed = [...(activeProject?.changeFeed ?? [])]
    .sort((a, b) => {
      const ta = Date.parse(a.timestamp);
      const tb = Date.parse(b.timestamp);
      if (!Number.isNaN(ta) && !Number.isNaN(tb) && ta !== tb) {
        return tb - ta;
      }
      return 0;
    })
    .slice(0, 20);

  return (
    <div className="ib-main">
      <div className="ib-scroll">
        {statusMsg && (
          <div
            className={`ib-banner ${
              statusMsg.tone === "ok" ? "ib-banner--ok" : "ib-banner--error"
            }`}
          >
            <span>{statusMsg.text}</span>
          </div>
        )}

        {/* Archive Hygiene */}
        <div className="ib-card">
          <div className="ib-row-between">
            <span className="ib-section-label">Translator hygiene</span>
            <span
              className={`ib-badge ${
                archiveStatus === "active" ? "ib-badge--ok" : "ib-badge--warn"
              }`}
            >
              {archiveStatus === "active"
                ? "Auto-archive active"
                : "Manual cleanup — [IB] titles"}
            </span>
          </div>
          <div className="ib-xs ib-muted">
            {archiveStatus === "active"
              ? "Completed background translator conversations are archived automatically."
              : "This host build does not expose auto-archive credentials to the plugin server. Background runs are prefixed with [IB] for easy manual cleanup."}
          </div>
        </div>

        {/* Active Project Overview */}
        {!activeProject ? (
          <div className="ib-card">
            <div className="ib-sm ib-muted">
              Select a project folder in the header to view stack details, git
              status, and product context.
            </div>
          </div>
        ) : (
          <>
            <div className="ib-card">
              <div className="ib-row-between">
                <span className="ib-section-label">Project profile</span>
                <button
                  type="button"
                  className="ib-btn ib-btn--xs"
                  disabled={!canCallTools || busyAction !== null}
                  onClick={() =>
                    void runAction("scan", async () => {
                      await onRefreshScan();
                      return "Project scan refreshed.";
                    })
                  }
                >
                  <IconRefresh size={11} />
                  {busyAction === "scan" ? "Scanning…" : "Refresh Scan"}
                </button>
              </div>

              <div className="ib-strong">{activeProject.name}</div>
              <div
                className="ib-mono ib-xs ib-subtle"
                style={{ wordBreak: "break-all" }}
              >
                {activeProject.canonicalRoot}
              </div>

              <div className="ib-row">
                <span className="ib-badge ib-badge--mono">
                  {activeProject.git.isGitRepo
                    ? `${activeProject.git.branch ?? "detached"}${
                        activeProject.git.head
                          ? ` · ${activeProject.git.head.slice(0, 7)}`
                          : ""
                      }`
                    : "Not a git repository"}
                </span>
                {activeProject.brief.stack.map((tech) => (
                  <span key={tech} className="ib-badge">
                    {tech}
                  </span>
                ))}
              </div>
            </div>

            {/* Product Brief */}
            <div className="ib-card">
              <span className="ib-section-label">
                Product brief (what is this product about?)
              </span>
              <textarea
                className="ib-textarea"
                rows={4}
                placeholder="Describe your product's goal, audience, and key constraints in plain English…"
                value={note}
                onChange={(event) => setNote(event.target.value)}
              />
              <div className="ib-row" style={{ justifyContent: "flex-end" }}>
                <button
                  type="button"
                  className="ib-btn ib-btn--xs"
                  disabled={!canCallTools || busyAction !== null}
                  onClick={() =>
                    void runAction("save-note", async () => {
                      await onSaveProductContext(note, false);
                      return "Product note saved in plugin data.";
                    })
                  }
                >
                  {busyAction === "save-note" ? "Saving…" : "Save Note"}
                </button>
                <button
                  type="button"
                  className="ib-btn ib-btn--primary ib-btn--xs"
                  disabled={!canCallTools || busyAction !== null}
                  onClick={() =>
                    void runAction("save-repo", async () => {
                      await onSaveProductContext(note, true);
                      return "Saved .intent-bridge/context.md.";
                    })
                  }
                >
                  {busyAction === "save-repo"
                    ? "Writing…"
                    : "Save .intent-bridge/context.md"}
                </button>
              </div>
            </div>

            {/* EGM Bootstrap */}
            {egmBootstrapCommand && (
              <div className="ib-card">
                <div className="ib-row-between">
                  <span className="ib-section-label">
                    EGM Bootstrap (EGM.md)
                  </span>
                  <button
                    type="button"
                    className="ib-btn ib-btn--xs"
                    onClick={() => void handleCopyEgm()}
                  >
                    {copiedCmd ? (
                      <>
                        <IconCheck size={11} />
                        Copied
                      </>
                    ) : (
                      <>
                        <IconCopy size={11} />
                        Copy
                      </>
                    )}
                  </button>
                </div>
                <pre className="ib-codeblock">{egmBootstrapCommand}</pre>
                <div className="ib-xs ib-muted">
                  <code>egm-bootstrap</code> is manual-only (
                  <code>disable-model-invocation</code>). Paste this into chat
                  to generate <code>EGM.md</code> without overwriting your
                  existing <code>README.md</code>.
                </div>
              </div>
            )}

            {/* Recent Changes */}
            <div className="ib-card">
              <div className="ib-row-between">
                <span className="ib-section-label">Recent changes</span>
                {delta && (
                  <span className="ib-xs ib-subtle">
                    {delta.modifiedFiles.length}M · {delta.addedFiles.length}A ·{" "}
                    {delta.deletedFiles.length}D
                  </span>
                )}
              </div>
              {recentFeed.length === 0 ? (
                <div className="ib-xs ib-subtle">
                  No file events recorded yet since binding this folder.
                </div>
              ) : (
                <div className="ib-change-list">
                  {recentFeed.map((event, idx) => (
                    <div
                      key={`${event.path}:${event.timestamp}:${idx}`}
                      className="ib-change-row"
                    >
                      <span className={`ib-kind-tag ib-kind-tag--${event.kind}`}>
                        {event.kind === "added"
                          ? "A"
                          : event.kind === "deleted"
                            ? "D"
                            : "M"}
                      </span>
                      {event.kind === "deleted" ? (
                        <span
                          className="ib-mono ib-xs ib-subtle"
                          style={{
                            flex: 1,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {event.path}
                        </span>
                      ) : (
                        <button
                          type="button"
                          className="ib-change-path"
                          style={{ flex: 1 }}
                          onClick={() => void onOpenFile(event.path)}
                          title={`Open ${event.path}`}
                        >
                          {event.path}
                        </button>
                      )}
                      <span className="ib-xs ib-subtle">
                        {new Date(event.timestamp).toLocaleTimeString([], {
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </>
        )}

        {/* Preferences */}
        <div className="ib-card">
          <span className="ib-section-label">Preferences</span>
          <div className="ib-form-grid">
            <div className="ib-field">
              <label htmlFor="ib-pref-depth">Default depth</label>
              <select
                id="ib-pref-depth"
                className="ib-select"
                style={{ width: "100%" }}
                disabled={!canCallTools}
                value={preferences.defaultDepth}
                onChange={(event) =>
                  void runAction("prefs", async () => {
                    await onSavePreferences({
                      defaultDepth: event.target.value as TranslationDepth,
                    });
                    return "Default depth saved.";
                  })
                }
              >
                <option value="match_scope">Match Scope</option>
                <option value="quick_fix">Quick Fix</option>
                <option value="senior_spec">Senior Spec</option>
                <option value="architecture">Architecture</option>
              </select>
            </div>

            <div className="ib-field">
              <label htmlFor="ib-pref-goldfish">Default Goldfish</label>
              <select
                id="ib-pref-goldfish"
                className="ib-select"
                style={{ width: "100%" }}
                disabled={!canCallTools}
                value={preferences.defaultGoldfishMode}
                onChange={(event) =>
                  void runAction("prefs", async () => {
                    await onSavePreferences({
                      defaultGoldfishMode: event.target.value as GoldfishMode,
                    });
                    return "Default Goldfish mode saved.";
                  })
                }
              >
                <option value="auto">Auto</option>
                <option value="deep">Deep</option>
                <option value="off">Off</option>
              </select>
            </div>
          </div>

          <div className="ib-row-between">
            <div className="ib-field" style={{ width: 120 }}>
              <label htmlFor="ib-pref-timeout">Timeout (seconds)</label>
              <input
                id="ib-pref-timeout"
                type="number"
                min={15}
                max={600}
                className="ib-input"
                disabled={!canCallTools}
                value={timeoutInput}
                onChange={(event) => setTimeoutInput(event.target.value)}
                onBlur={commitTimeout}
                onKeyDown={(event) => {
                  if (event.key === "Enter") commitTimeout();
                }}
              />
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 6, paddingTop: 10 }}>
              <label className="ib-checkbox">
                <input
                  type="checkbox"
                  disabled={!canCallTools}
                  checked={preferences.autoFollowWorkspace}
                  onChange={(event) =>
                    void runAction("prefs", async () => {
                      await onSavePreferences({
                        autoFollowWorkspace: event.target.checked,
                      });
                      return "Workspace auto-follow preference saved.";
                    })
                  }
                />
                <span>Auto-follow active workspace</span>
              </label>
              <label className="ib-checkbox">
                <input
                  type="checkbox"
                  disabled={!canCallTools}
                  checked={preferences.autoArchiveTranslator}
                  onChange={(event) =>
                    void runAction("prefs", async () => {
                      await onSavePreferences({
                        autoArchiveTranslator: event.target.checked,
                      });
                      return "Auto-archive preference saved.";
                    })
                  }
                />
                <span>Auto-archive runs</span>
              </label>
              <label className="ib-checkbox">
                <input
                  type="checkbox"
                  disabled={!canCallTools}
                  checked={preferences.strictNoRepoReads}
                  onChange={(event) =>
                    void runAction("prefs", async () => {
                      await onSavePreferences({
                        strictNoRepoReads: event.target.checked,
                      });
                      return "Strict mode preference saved.";
                    })
                  }
                />
                <span>Strict mode (no repo reads)</span>
              </label>
            </div>
          </div>

          <div className="ib-xs ib-muted" style={{ marginTop: 4 }}>
            Note: Background translator runs rely on prompt instructions rather
            than host-enforced tool sandboxing. Enable{" "}
            <strong>Strict mode</strong> to instruct the translator not to open
            any repo files directly and work purely from the redacted Elephant
            Engine brief.
          </div>
        </div>
      </div>
    </div>
  );
}
