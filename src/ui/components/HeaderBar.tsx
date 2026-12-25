import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type {
  DiscoveredProject,
  ProjectDelta,
  ProjectRecord,
  ProjectSummary,
} from "../../shared/types";
import {
  IconBrandMark,
  IconChevronDown,
  IconFolder,
  IconRefresh,
} from "./Icons";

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
  discoveredProjects: DiscoveredProject[];
  detectedWorkspaceRoots: string[];
  discoveringProjects: boolean;
  canPickFolder: boolean;
  delta: ProjectDelta | null;
  activeTab: TabId;
  canCallTools: boolean;
  onTabChange: (tab: TabId) => void;
  onSelectProject: (projectRoot: string) => Promise<void>;
  onBrowseFolder: () => Promise<void>;
  onRefreshDiscovery: () => Promise<void>;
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
  discoveredProjects,
  detectedWorkspaceRoots,
  discoveringProjects,
  canPickFolder,
  delta,
  activeTab,
  canCallTools,
  onTabChange,
  onSelectProject,
  onBrowseFolder,
  onRefreshDiscovery,
}: HeaderBarProps) {
  const [open, setOpen] = useState(false);
  const [filterText, setFilterText] = useState("");
  const [manualPath, setManualPath] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    if (canCallTools) {
      void onRefreshDiscovery();
    }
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
  }, [open, canCallTools, onRefreshDiscovery]);

  const changedCount = getLiveChangedCount(activeProject, delta);
  const normalizedFilter = filterText.trim().toLowerCase();

  const workspaceRootSet = useMemo(
    () => new Set(detectedWorkspaceRoots),
    [detectedWorkspaceRoots],
  );
  const recentRootSet = useMemo(
    () => new Set(recentProjects.map((p) => p.canonicalRoot)),
    [recentProjects],
  );

  const filteredWorkspaceRoots = useMemo(() => {
    if (!normalizedFilter) return detectedWorkspaceRoots;
    return detectedWorkspaceRoots.filter((root) =>
      root.toLowerCase().includes(normalizedFilter),
    );
  }, [detectedWorkspaceRoots, normalizedFilter]);

  const filteredRecent = useMemo(() => {
    return recentProjects.filter((project) => {
      if (!normalizedFilter) return true;
      return (
        project.name.toLowerCase().includes(normalizedFilter) ||
        project.canonicalRoot.toLowerCase().includes(normalizedFilter)
      );
    });
  }, [recentProjects, normalizedFilter]);

  const filteredDiscovered = useMemo(() => {
    return discoveredProjects.filter((project) => {
      if (
        workspaceRootSet.has(project.canonicalRoot) ||
        recentRootSet.has(project.canonicalRoot)
      ) {
        return false;
      }
      if (!normalizedFilter) return true;
      return (
        project.name.toLowerCase().includes(normalizedFilter) ||
        project.canonicalRoot.toLowerCase().includes(normalizedFilter) ||
        project.markers.some((m) => m.toLowerCase().includes(normalizedFilter))
      );
    });
  }, [discoveredProjects, workspaceRootSet, recentRootSet, normalizedFilter]);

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
      setFilterText("");
      setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleBrowseClick() {
    setBrowsing(true);
    setError(null);
    try {
      await onBrowseFolder();
      setFilterText("");
      setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBrowsing(false);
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
              title={activeProject?.canonicalRoot ?? "Switch or browse project folder"}
            >
              <IconFolder size={12} />
              <span className="ib-project-name">
                {activeProject?.name ?? "Select project"}
              </span>
              <IconChevronDown size={11} />
            </button>

            {open && (
              <div className="ib-popover" role="dialog" aria-label="Switch project">
                {/* Quick action bar: Browse + Filter + Refresh */}
                <div className="ib-row" style={{ gap: 6 }}>
                  {canPickFolder && (
                    <button
                      type="button"
                      className="ib-btn ib-btn--primary ib-btn--xs"
                      disabled={browsing || submitting}
                      onClick={() => void handleBrowseClick()}
                    >
                      <IconFolder size={11} />
                      {browsing ? "Choosing…" : "Browse…"}
                    </button>
                  )}
                  <input
                    type="text"
                    className="ib-input"
                    style={{ flex: 1, minWidth: 0, height: 26, fontSize: 11 }}
                    placeholder="Filter projects…"
                    aria-label="Filter projects"
                    value={filterText}
                    onChange={(event) => setFilterText(event.target.value)}
                    autoFocus
                  />
                  <button
                    type="button"
                    className="ib-icon-btn"
                    title="Rescan local projects"
                    aria-label="Rescan local projects"
                    disabled={discoveringProjects}
                    onClick={() => void onRefreshDiscovery()}
                  >
                    <IconRefresh size={11} />
                  </button>
                </div>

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

                {filteredWorkspaceRoots.length > 0 && (
                  <>
                    <div className="ib-popover-title">Active workspace</div>
                    <div className="ib-project-list">
                      {filteredWorkspaceRoots.map((root) => {
                        const isActive = activeProject?.canonicalRoot === root;
                        const folderName = root.split("/").filter(Boolean).pop() ?? root;
                        return (
                          <button
                            key={root}
                            type="button"
                            disabled={submitting || browsing}
                            className={`ib-project-item${
                              isActive ? " ib-project-item--active" : ""
                            }`}
                            onClick={() => void handleChoosePath(root)}
                          >
                            <div className="ib-project-item-top">
                              <span className="ib-project-item-name">
                                {folderName}
                              </span>
                              <span className="ib-badge ib-badge--ok">Live</span>
                            </div>
                            <div className="ib-project-item-path">{root}</div>
                          </button>
                        );
                      })}
                    </div>
                  </>
                )}

                {filteredRecent.length > 0 && (
                  <>
                    <div className="ib-popover-title">Recent projects</div>
                    <div className="ib-project-list">
                      {filteredRecent.map((project) => {
                        const isActive =
                          project.projectId === activeProject?.projectId;
                        return (
                          <button
                            key={project.projectId}
                            type="button"
                            disabled={submitting || browsing}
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
                  </>
                )}

                {(filteredDiscovered.length > 0 || discoveringProjects) && (
                  <>
                    <div className="ib-popover-title">
                      Detected on this Mac
                      {discoveringProjects ? " (scanning…)" : ""}
                    </div>
                    <div className="ib-project-list" style={{ maxHeight: 150, overflowY: "auto" }}>
                      {filteredDiscovered.map((project) => (
                        <button
                          key={project.canonicalRoot}
                          type="button"
                          disabled={submitting || browsing}
                          className="ib-project-item"
                          onClick={() =>
                            void handleChoosePath(project.canonicalRoot)
                          }
                        >
                          <div className="ib-project-item-top">
                            <span className="ib-project-item-name">
                              {project.name}
                            </span>
                            <span className="ib-project-item-meta">
                              {project.markers.slice(0, 2).join(" · ") ||
                                (project.isGitRepo ? "Git" : "Folder")}
                            </span>
                          </div>
                          <div className="ib-project-item-path">
                            {project.canonicalRoot}
                          </div>
                        </button>
                      ))}
                    </div>
                  </>
                )}

                <div className="ib-divider" />

                <details className="ib-disclosure">
                  <summary style={{ fontSize: 11 }}>
                    Or paste a folder path manually…
                  </summary>
                  <form
                    onSubmit={handleSubmit}
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      gap: 6,
                      marginTop: 6,
                    }}
                  >
                    <input
                      id="ib-folder-input"
                      type="text"
                      className="ib-input ib-input--mono"
                      placeholder="/path/to/your/project"
                      value={manualPath}
                      onChange={(event) => {
                        setManualPath(event.target.value);
                        if (error) setError(null);
                      }}
                      disabled={submitting || browsing}
                    />
                    <div className="ib-row" style={{ justifyContent: "flex-end" }}>
                      <button
                        type="submit"
                        className="ib-btn ib-btn--primary ib-btn--xs"
                        disabled={submitting || browsing || !manualPath.trim()}
                      >
                        {submitting ? "Opening…" : "Open Path"}
                      </button>
                    </div>
                  </form>
                </details>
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
