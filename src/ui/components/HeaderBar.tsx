import { useEffect, useRef, useState, type FormEvent } from "react";
import type {
  ProjectDelta,
  ProjectRecord,
  ProjectSummary,
} from "../../shared/types";
import { IconBrandMark, IconChevronDown, IconFolder } from "./Icons";

export type TabId = "translate" | "context" | "glossary" | "history";

const TABS: Array<{ id: TabId; label: string }> = [
  { id: "translate", label: "Translate" },
  { id: "context", label: "Context" },
  { id: "glossary", label: "Glossary" },
  { id: "history", label: "History" },
];

export interface HeaderBarProps {
  activeProject: ProjectRecord | null;
  recentProjects: ProjectSummary[];
  delta: ProjectDelta | null;
  activeTab: TabId;
  canCallTools: boolean;
  onTabChange: (tab: TabId) => void;
  onSelectProject: (projectRoot: string) => Promise<void>;
}

function getLiveChangedCount(
  project: ProjectRecord | null,
  delta: ProjectDelta | null,
): number {
  if (!project) return 0;
  const files = new Set<string>(project.git.dirtyFiles);
  if (delta) {
    for (const p of delta.modifiedFiles) files.add(p);
    for (const p of delta.addedFiles) files.add(p);
    for (const p of delta.deletedFiles) files.add(p);
    for (const p of delta.dirtyFiles) files.add(p);
  }
  return files.size;
}

export function HeaderBar({
  activeProject,
  recentProjects,
  delta,
  activeTab,
  canCallTools,
  onTabChange,
  onSelectProject,
}: HeaderBarProps) {
  const [open, setOpen] = useState(false);
  const [manualPath, setManualPath] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) {
        setOpen(false);
        setError(null);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        setError(null);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const changedCount = getLiveChangedCount(activeProject, delta);

  async function handleChoosePath(rootPath: string) {
    const trimmed = rootPath.trim();
    if (!trimmed) {
      setError("Enter an absolute project folder path.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await onSelectProject(trimmed);
      setManualPath("");
      setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    void handleChoosePath(manualPath);
  }

  const statusLabel = !activeProject
    ? "No project"
    : !activeProject.git.isGitRepo
      ? "No git"
      : `Watching · ${changedCount} changed`;

  const dotClass = !activeProject
    ? "ib-dot"
    : !activeProject.git.isGitRepo
      ? "ib-dot ib-dot--warn"
      : "ib-dot ib-dot--live";

  return (
    <header className="ib-header">
      <div className="ib-header-row">
        <div className="ib-header-left">
          <span className="ib-brand-icon" title="Intent Bridge">
            <IconBrandMark size={16} />
          </span>

          <div className="ib-project-wrap" ref={wrapRef}>
            <button
              type="button"
              className="ib-project-pill"
              aria-expanded={open}
              aria-haspopup="dialog"
              disabled={!canCallTools}
              onClick={() => {
                setOpen((prev) => !prev);
                setError(null);
              }}
              title={activeProject?.canonicalRoot ?? "Switch or bind project folder"}
            >
              <IconFolder size={12} />
              <span className="ib-project-name">
                {activeProject?.name ?? "Select project"}
              </span>
              <IconChevronDown size={11} />
            </button>

            {open && (
              <div className="ib-popover" role="dialog" aria-label="Switch project">
                {recentProjects.length > 0 && (
                  <>
                    <div className="ib-popover-title">Recent projects</div>
                    <div className="ib-project-list">
                      {recentProjects.map((project) => {
                        const isActive =
                          project.projectId === activeProject?.projectId;
                        return (
                          <button
                            key={project.projectId}
                            type="button"
                            disabled={submitting}
                            className={`ib-project-item${
                              isActive ? " ib-project-item--active" : ""
                            }`}
                            onClick={() =>
                              void handleChoosePath(project.canonicalRoot)
                            }
                          >
                            <div className="ib-project-item-top">
                              <span className="ib-project-item-name">
                                {project.name}
                              </span>
                              <span className="ib-project-item-meta">
                                {project.isGitRepo
                                  ? `${project.changedCount} changed`
                                  : "No git"}
                              </span>
                            </div>
                            <div className="ib-project-item-path">
                              {project.canonicalRoot}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                    <div className="ib-divider" />
                  </>
                )}

                <form
                  onSubmit={handleSubmit}
                  style={{ display: "flex", flexDirection: "column", gap: 6 }}
                >
                  <label className="ib-popover-title" htmlFor="ib-folder-input">
                    Bind project folder
                  </label>
                  <input
                    id="ib-folder-input"
                    ref={inputRef}
                    type="text"
                    className="ib-input ib-input--mono"
                    placeholder="/path/to/your/project"
                    value={manualPath}
                    onChange={(event) => {
                      setManualPath(event.target.value);
                      if (error) setError(null);
                    }}
                    disabled={submitting}
                    autoFocus
                  />
                  {error && (
                    <div
                      style={{
                        fontSize: 11,
                        color: "var(--ib-err-fg)",
                        wordBreak: "break-word",
                      }}
                    >
                      {error}
                    </div>
                  )}
                  <div className="ib-row" style={{ justifyContent: "flex-end" }}>
                    <button
                      type="button"
                      className="ib-btn ib-btn--ghost ib-btn--xs"
                      onClick={() => {
                        setOpen(false);
                        setError(null);
                      }}
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="ib-btn ib-btn--primary ib-btn--xs"
                      disabled={submitting || !manualPath.trim()}
                    >
                      {submitting ? "Opening…" : "Open"}
                    </button>
                  </div>
                </form>
              </div>
            )}
          </div>
        </div>

        <span
          className="ib-status-pill"
          title={
            activeProject?.git.branch
              ? `Branch: ${activeProject.git.branch}`
              : statusLabel
          }
        >
          <span className={dotClass} />
          <span>{statusLabel}</span>
        </span>
      </div>

      <nav className="ib-tabs" role="tablist" aria-label="Intent Bridge sections">
        {TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            className="ib-tab"
            aria-selected={activeTab === tab.id}
            onClick={() => onTabChange(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </nav>
    </header>
  );
}
