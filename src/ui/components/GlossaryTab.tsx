import { useMemo, useState, type FormEvent } from "react";
import type {
  GlossaryEntry,
  GlossaryKind,
  GlossaryScope,
  ProjectRecord,
  UpsertGlossaryInput,
} from "../../shared/types";
import { IconEdit, IconPlus, IconSearch, IconTrash } from "./Icons";

export interface GlossaryTabProps {
  entries: GlossaryEntry[];
  activeProject: ProjectRecord | null;
  canCallTools: boolean;
  onUpsert: (input: UpsertGlossaryInput) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}

export function GlossaryTab({
  entries,
  activeProject,
  canCallTools,
  onUpsert,
  onDelete,
}: GlossaryTabProps) {
  const [query, setQuery] = useState("");
  const [rawPhrase, setRawPhrase] = useState("");
  const [meaning, setMeaning] = useState("");
  const [kind, setKind] = useState<GlossaryKind>("phrase");
  const [scope, setScope] = useState<GlossaryScope>(
    activeProject ? "project" : "global",
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editRaw, setEditRaw] = useState("");
  const [editMeaning, setEditMeaning] = useState("");
  const [editKind, setEditKind] = useState<GlossaryKind>("phrase");

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter(
      (entry) =>
        entry.rawPhrase.toLowerCase().includes(q) ||
        entry.engineeringMeaning.toLowerCase().includes(q) ||
        entry.kind.toLowerCase().includes(q) ||
        entry.scope.toLowerCase().includes(q),
    );
  }, [entries, query]);

  const globalEntries = filtered.filter((entry) => entry.scope === "global");
  const projectEntries = filtered.filter((entry) => entry.scope === "project");

  async function handleAdd(event: FormEvent) {
    event.preventDefault();
    if (!rawPhrase.trim() || !meaning.trim()) {
      setError("Enter both a raw phrase/typo and its meaning.");
      return;
    }
    const effectiveScope: GlossaryScope =
      scope === "project" && !activeProject ? "global" : scope;
    setSaving(true);
    setError(null);
    try {
      await onUpsert({
        rawPhrase: rawPhrase.trim(),
        engineeringMeaning: meaning.trim(),
        kind,
        scope: effectiveScope,
        ...(effectiveScope === "project" && activeProject
          ? { projectId: activeProject.projectId }
          : {}),
      });
      setRawPhrase("");
      setMeaning("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  function startEdit(entry: GlossaryEntry) {
    setEditingId(entry.id);
    setEditRaw(entry.rawPhrase);
    setEditMeaning(entry.engineeringMeaning);
    setEditKind(entry.kind);
    setError(null);
  }

  async function saveEdit(entry: GlossaryEntry) {
    if (!editRaw.trim() || !editMeaning.trim()) {
      setError("Both fields are required.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onUpsert({
        id: entry.id,
        rawPhrase: editRaw.trim(),
        engineeringMeaning: editMeaning.trim(),
        kind: editKind,
        scope: entry.scope,
        ...(entry.projectId ? { projectId: entry.projectId } : {}),
      });
      setEditingId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(id: string) {
    setError(null);
    try {
      await onDelete(id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  function renderSection(title: string, items: GlossaryEntry[]) {
    return (
      <div className="ib-card">
        <div className="ib-row-between">
          <span className="ib-section-label">{title}</span>
          <span className="ib-xs ib-subtle">{items.length}</span>
        </div>
        {items.length === 0 ? (
          <div className="ib-xs ib-subtle">No matching entries.</div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {items.map((entry) => {
              const isEditing = editingId === entry.id;
              if (isEditing) {
                return (
                  <div key={entry.id} className="ib-gloss-item">
                    <input
                      type="text"
                      className="ib-input ib-input--mono"
                      aria-label="Edit raw phrase"
                      value={editRaw}
                      onChange={(event) => setEditRaw(event.target.value)}
                    />
                    <input
                      type="text"
                      className="ib-input"
                      aria-label="Edit engineering meaning"
                      value={editMeaning}
                      onChange={(event) => setEditMeaning(event.target.value)}
                    />
                    <div className="ib-row-between">
                      <select
                        className="ib-select"
                        aria-label="Edit mapping kind"
                        value={editKind}
                        onChange={(event) =>
                          setEditKind(event.target.value as GlossaryKind)
                        }
                      >
                        <option value="phrase">phrase</option>
                        <option value="typo">typo</option>
                      </select>
                      <div className="ib-row">
                        <button
                          type="button"
                          className="ib-btn ib-btn--ghost ib-btn--xs"
                          onClick={() => setEditingId(null)}
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          className="ib-btn ib-btn--primary ib-btn--xs"
                          disabled={saving}
                          onClick={() => void saveEdit(entry)}
                        >
                          Save
                        </button>
                      </div>
                    </div>
                  </div>
                );
              }

              return (
                <div key={entry.id} className="ib-gloss-item">
                  <div className="ib-row-between" style={{ alignItems: "flex-start" }}>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div className="ib-row" style={{ gap: 5 }}>
                        <span className="ib-mono ib-xs ib-strong">
                          {entry.rawPhrase}
                        </span>
                        <span
                          className={`ib-badge ${
                            entry.kind === "typo" ? "ib-badge--warn" : "ib-badge--info"
                          }`}
                        >
                          {entry.kind}
                        </span>
                      </div>
                      <div
                        className="ib-xs ib-muted"
                        style={{ marginTop: 2, wordBreak: "break-word" }}
                      >
                        → {entry.engineeringMeaning}
                      </div>
                    </div>
                    {canCallTools && (
                      <div className="ib-row" style={{ gap: 2, flexShrink: 0 }}>
                        <button
                          type="button"
                          className="ib-icon-btn"
                          aria-label={`Edit ${entry.rawPhrase}`}
                          title="Edit"
                          onClick={() => startEdit(entry)}
                        >
                          <IconEdit size={12} />
                        </button>
                        <button
                          type="button"
                          className="ib-icon-btn ib-icon-btn--danger"
                          aria-label={`Delete ${entry.rawPhrase}`}
                          title="Delete"
                          onClick={() => void handleDelete(entry.id)}
                        >
                          <IconTrash size={12} />
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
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
            aria-label="Search glossary"
            placeholder="Search phrases or typos…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>

        {error && (
          <div className="ib-banner ib-banner--error">
            <span>{error}</span>
          </div>
        )}

        {canCallTools && (
          <form className="ib-card" onSubmit={handleAdd}>
            <span className="ib-section-label">Add mapping</span>
            <input
              type="text"
              className="ib-input ib-input--mono"
              placeholder='Raw phrase or typo (e.g. "built insight")'
              value={rawPhrase}
              onChange={(event) => setRawPhrase(event.target.value)}
            />
            <input
              type="text"
              className="ib-input"
              placeholder='Engineering meaning (e.g. "built-in side panel")'
              value={meaning}
              onChange={(event) => setMeaning(event.target.value)}
            />
            <div className="ib-row-between">
              <div className="ib-row">
                <select
                  className="ib-select"
                  aria-label="Mapping kind"
                  value={kind}
                  onChange={(event) =>
                    setKind(event.target.value as GlossaryKind)
                  }
                >
                  <option value="phrase">Phrase</option>
                  <option value="typo">Typo</option>
                </select>
                <select
                  className="ib-select"
                  aria-label="Mapping scope"
                  value={scope === "project" && !activeProject ? "global" : scope}
                  onChange={(event) =>
                    setScope(event.target.value as GlossaryScope)
                  }
                >
                  <option value="global">Global</option>
                  <option value="project" disabled={!activeProject}>
                    {activeProject ? `Project: ${activeProject.name}` : "Project"}
                  </option>
                </select>
              </div>
              <button
                type="submit"
                className="ib-btn ib-btn--primary ib-btn--xs"
                disabled={saving || !rawPhrase.trim() || !meaning.trim()}
              >
                <IconPlus size={11} />
                {saving ? "Saving…" : "Add"}
              </button>
            </div>
          </form>
        )}

        {activeProject &&
          renderSection(`Project (${activeProject.name})`, projectEntries)}
        {renderSection("Global", globalEntries)}
      </div>
    </div>
  );
}
