import { useMemo, useState } from "react";
import type { HistorySummary, ProjectRecord } from "../../shared/types";
import { IconCheck, IconCopy, IconSearch } from "./Icons";

export interface HistoryTabProps {
  activeProject: ProjectRecord | null;
  history: HistorySummary[];
  canCallTools: boolean;
  onRestoreDraft: (draftId: string) => Promise<void>;
  onCopyText: (text: string) => Promise<boolean>;
}

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function HistoryTab({
  activeProject,
  history,
  canCallTools,
  onRestoreDraft,
  onCopyText,
}: HistoryTabProps) {
  const [query, setQuery] = useState("");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [restoringId, setRestoringId] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return history;
    return history.filter((item) => {
      return (
        item.rawText.toLowerCase().includes(q) ||
        (item.understoodSummary?.toLowerCase().includes(q) ?? false) ||
        (item.seniorPrompt?.toLowerCase().includes(q) ?? false) ||
        (item.scopeLabel?.toLowerCase().includes(q) ?? false) ||
        item.status.toLowerCase().includes(q)
      );
    });
  }, [history, query]);

  async function handleCopy(item: HistorySummary) {
    const text = item.seniorPrompt ?? item.rawText;
    const ok = await onCopyText(text);
    if (ok) {
      setCopiedId(item.draftId);
      window.setTimeout(() => setCopiedId(null), 1500);
    }
  }

  async function handleRestore(draftId: string) {
    setRestoringId(draftId);
    try {
      await onRestoreDraft(draftId);
    } finally {
      setRestoringId(null);
    }
  }

  return (
    <div className="ib-main">
      <div className="ib-scroll">
        <div className="ib-search-wrap">
          <span className="ib-search-icon">
            <IconSearch size={12} />
          </span>
          <input
            type="search"
            className="ib-input"
            aria-label="Search translation history"
            placeholder="Search past translations…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>

        {!activeProject ? (
          <div className="ib-card">
            <div className="ib-sm ib-muted">
              Select a project to browse its translation history.
            </div>
          </div>
        ) : filtered.length === 0 ? (
          <div className="ib-card">
            <div className="ib-sm ib-muted">
              {history.length === 0
                ? `No translations recorded yet for ${activeProject.name}.`
                : "No translations match your search."}
            </div>
          </div>
        ) : (
          filtered.map((item) => (
            <div key={item.draftId} className="ib-history-item">
              <div className="ib-row-between">
                <div className="ib-row">
                  {item.scopeLabel && (
                    <span className="ib-badge ib-badge--info">
                      {item.scopeLabel}
                    </span>
                  )}
                  <span
                    className={`ib-badge ${
                      item.status === "ready"
                        ? "ib-badge--ok"
                        : item.status === "failed"
                          ? "ib-badge--err"
                          : item.status === "cancelled"
                            ? "ib-badge--warn"
                            : ""
                    }`}
                  >
                    {item.status === "goldfish_pending"
                      ? "auditing"
                      : item.status}
                  </span>
                </div>
                <span className="ib-xs ib-subtle">
                  {formatTimestamp(item.completedAt ?? item.createdAt)}
                </span>
              </div>

              <div
                className="ib-xs ib-subtle"
                style={{ wordBreak: "break-word" }}
              >
                {item.rawText.length > 140
                  ? `${item.rawText.slice(0, 137)}…`
                  : item.rawText}
              </div>

              {(item.understoodSummary || item.seniorPrompt) && (
                <div className="ib-sm" style={{ wordBreak: "break-word" }}>
                  →{" "}
                  {item.understoodSummary ??
                    (item.seniorPrompt && item.seniorPrompt.length > 160
                      ? `${item.seniorPrompt.slice(0, 157)}…`
                      : item.seniorPrompt)}
                </div>
              )}

              <div className="ib-row" style={{ justifyContent: "flex-end" }}>
                <button
                  type="button"
                  className="ib-btn ib-btn--xs"
                  onClick={() => void handleCopy(item)}
                >
                  {copiedId === item.draftId ? (
                    <>
                      <IconCheck size={10} />
                      Copied
                    </>
                  ) : (
                    <>
                      <IconCopy size={10} />
                      Copy
                    </>
                  )}
                </button>
                {canCallTools && (
                  <button
                    type="button"
                    className="ib-btn ib-btn--primary ib-btn--xs"
                    disabled={restoringId === item.draftId}
                    onClick={() => void handleRestore(item.draftId)}
                  >
                    {restoringId === item.draftId ? "Opening…" : "Restore"}
                  </button>
                )}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
