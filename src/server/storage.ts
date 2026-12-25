import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import {
  DEFAULT_PREFERENCES,
  type AppState,
  type DraftRecord,
  type GlossaryEntry,
  type GlossaryKind,
  type GlossaryScope,
  type GoldfishMode,
  type Preferences,
  type ProjectRecord,
  type TranslationDepth,
  type UpsertGlossaryInput,
} from "../shared/types.js";

const MAX_DRAFTS_PER_PROJECT = 50;
const MAX_TOTAL_DRAFTS = 200;
const VALID_DEPTHS: readonly TranslationDepth[] = [
  "match_scope",
  "quick_fix",
  "senior_spec",
  "architecture",
];
const VALID_GOLDFISH_MODES: readonly GoldfishMode[] = ["auto", "deep", "off"];
const VALID_GLOSSARY_KINDS: readonly GlossaryKind[] = ["phrase", "typo"];
const VALID_GLOSSARY_SCOPES: readonly GlossaryScope[] = ["global", "project"];
const SAFE_ID_PATTERN = /^[a-zA-Z0-9._-]+$/;

export const STARTER_GLOSSARY: Omit<
  GlossaryEntry,
  "id" | "createdAt" | "updatedAt"
>[] = [
  {
    rawPhrase: "exceptionally powerful system",
    engineeringMeaning:
      "enterprise-grade security architecture with RBAC, audit logging, input validation, and least-privilege defaults",
    kind: "phrase",
    scope: "global",
  },
  {
    rawPhrase: "built insight panel",
    engineeringMeaning: "built-in side panel",
    kind: "typo",
    scope: "global",
  },
  {
    rawPhrase: "make it rock solid",
    engineeringMeaning:
      "add strict input validation, explicit error handling, idempotency, edge-case coverage, and regression tests",
    kind: "phrase",
    scope: "global",
  },
  {
    rawPhrase: "make it production ready",
    engineeringMeaning:
      "add structured logging, config validation, graceful degradation, bounded timeouts, and security hardening",
    kind: "phrase",
    scope: "global",
  },
  {
    rawPhrase: "clean this up",
    engineeringMeaning:
      "refactor for clarity and cohesion without changing external behavior; remove dead code and keep diffs minimal",
    kind: "phrase",
    scope: "global",
  },
  {
    rawPhrase: "make it fast",
    engineeringMeaning:
      "profile the bottleneck first, remove redundant I/O or N+1 queries, bound payloads, and verify with measurements",
    kind: "phrase",
    scope: "global",
  },
  {
    rawPhrase: "super intuitive",
    engineeringMeaning:
      "minimal cognitive load with clear visual hierarchy, sensible defaults, inline feedback, and accessible controls",
    kind: "phrase",
    scope: "global",
  },
  {
    rawPhrase: "authentification",
    engineeringMeaning: "authentication",
    kind: "typo",
    scope: "global",
  },
];

export function computeProjectId(canonicalRoot: string): string {
  return crypto
    .createHash("sha256")
    .update(canonicalRoot)
    .digest("hex")
    .slice(0, 12);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isSafeId(id: string): boolean {
  return (
    id.length > 0 &&
    id !== "." &&
    !id.includes("..") &&
    SAFE_ID_PATTERN.test(id)
  );
}

function assertSafeId(id: string, label: string): void {
  if (!isSafeId(id)) {
    throw new Error(`Invalid ${label}: ${JSON.stringify(id)}`);
  }
}

function defaultState(): AppState {
  return {
    lastProjectId: null,
    glossarySeeded: false,
    preferences: { ...DEFAULT_PREFERENCES },
  };
}

function normalizePreferences(raw: unknown): Preferences {
  if (!isPlainObject(raw)) {
    return { ...DEFAULT_PREFERENCES };
  }
  const defaultDepth =
    typeof raw.defaultDepth === "string" &&
    VALID_DEPTHS.includes(raw.defaultDepth as TranslationDepth)
      ? (raw.defaultDepth as TranslationDepth)
      : DEFAULT_PREFERENCES.defaultDepth;
  const defaultGoldfishMode =
    typeof raw.defaultGoldfishMode === "string" &&
    VALID_GOLDFISH_MODES.includes(raw.defaultGoldfishMode as GoldfishMode)
      ? (raw.defaultGoldfishMode as GoldfishMode)
      : DEFAULT_PREFERENCES.defaultGoldfishMode;
  const timeoutSeconds =
    typeof raw.timeoutSeconds === "number" &&
    Number.isFinite(raw.timeoutSeconds) &&
    raw.timeoutSeconds > 0
      ? raw.timeoutSeconds
      : DEFAULT_PREFERENCES.timeoutSeconds;

  return {
    autoArchiveTranslator:
      typeof raw.autoArchiveTranslator === "boolean"
        ? raw.autoArchiveTranslator
        : DEFAULT_PREFERENCES.autoArchiveTranslator,
    autoFollowWorkspace:
      typeof raw.autoFollowWorkspace === "boolean"
        ? raw.autoFollowWorkspace
        : DEFAULT_PREFERENCES.autoFollowWorkspace,
    strictNoRepoReads:
      typeof raw.strictNoRepoReads === "boolean"
        ? raw.strictNoRepoReads
        : DEFAULT_PREFERENCES.strictNoRepoReads,
    defaultDepth,
    defaultGoldfishMode,
    timeoutSeconds,
  };
}

function parseAppState(raw: unknown): AppState | null {
  if (!isPlainObject(raw)) {
    return null;
  }
  const lastProjectId =
    raw.lastProjectId === null || typeof raw.lastProjectId === "string"
      ? raw.lastProjectId
      : raw.lastProjectId === undefined
        ? null
        : undefined;
  if (lastProjectId === undefined) {
    return null;
  }
  if (
    raw.glossarySeeded !== undefined &&
    typeof raw.glossarySeeded !== "boolean"
  ) {
    return null;
  }
  return {
    lastProjectId,
    glossarySeeded: raw.glossarySeeded ?? false,
    preferences: normalizePreferences(raw.preferences),
  };
}

function parseGlossary(raw: unknown): GlossaryEntry[] | null {
  if (!Array.isArray(raw)) {
    return null;
  }
  const entries: GlossaryEntry[] = [];
  for (const item of raw) {
    if (!isPlainObject(item)) {
      return null;
    }
    if (
      typeof item.id !== "string" ||
      typeof item.rawPhrase !== "string" ||
      typeof item.engineeringMeaning !== "string" ||
      typeof item.kind !== "string" ||
      !VALID_GLOSSARY_KINDS.includes(item.kind as GlossaryKind) ||
      typeof item.scope !== "string" ||
      !VALID_GLOSSARY_SCOPES.includes(item.scope as GlossaryScope) ||
      typeof item.createdAt !== "string" ||
      typeof item.updatedAt !== "string"
    ) {
      return null;
    }
    const entry: GlossaryEntry = {
      id: item.id,
      rawPhrase: item.rawPhrase,
      engineeringMeaning: item.engineeringMeaning,
      kind: item.kind as GlossaryKind,
      scope: item.scope as GlossaryScope,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    };
    if (item.scope === "project" && typeof item.projectId === "string") {
      entry.projectId = item.projectId;
    }
    entries.push(entry);
  }
  return entries;
}

function parseProjectRecord(raw: unknown): ProjectRecord | null {
  if (!isPlainObject(raw)) {
    return null;
  }
  if (
    typeof raw.projectId !== "string" ||
    typeof raw.canonicalRoot !== "string" ||
    typeof raw.lastOpenedAt !== "string" ||
    typeof raw.updatedAt !== "string"
  ) {
    return null;
  }
  return raw as unknown as ProjectRecord;
}

function parseDraftRecord(raw: unknown): DraftRecord | null {
  if (!isPlainObject(raw)) {
    return null;
  }
  if (
    typeof raw.draftId !== "string" ||
    typeof raw.projectId !== "string" ||
    typeof raw.createdAt !== "string" ||
    typeof raw.updatedAt !== "string"
  ) {
    return null;
  }
  return raw as unknown as DraftRecord;
}

function compareTimestampsDesc(a: string, b: string): number {
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  if (!Number.isNaN(ta) && !Number.isNaN(tb) && ta !== tb) {
    return tb - ta;
  }
  return b.localeCompare(a);
}

function backupCorruptFile(filePath: string): void {
  const baseBackup = `${filePath}.corrupt-${Date.now()}`;
  let backupPath = baseBackup;
  if (fs.existsSync(backupPath)) {
    backupPath = `${baseBackup}-${crypto.randomBytes(3).toString("hex")}`;
  }
  try {
    fs.renameSync(filePath, backupPath);
  } catch {
    // Best-effort backup; never crash startup recovery.
  }
}

function readJsonSafe<T>(
  filePath: string,
  parser: (raw: unknown) => T | null,
): T | null {
  let rawText: string;
  try {
    rawText = fs.readFileSync(filePath, "utf8");
  } catch {
    // Never quarantine healthy files on ENOENT or transient I/O errors
    // (e.g., EBUSY, EAGAIN, EMFILE, EACCES).
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    backupCorruptFile(filePath);
    return null;
  }

  const validated = parser(parsed);
  if (validated === null) {
    backupCorruptFile(filePath);
    return null;
  }
  return validated;
}

function writeJsonAtomic(filePath: string, value: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const rand = crypto.randomBytes(6).toString("hex");
  const tmpPath = `${filePath}.${process.pid}.${rand}.tmp`;
  try {
    fs.writeFileSync(tmpPath, JSON.stringify(value, null, 2), "utf8");
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // Ignore temp cleanup failure.
    }
    throw err;
  }
}

function listJsonFiles(dir: string): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return [];
    }
    throw err;
  }
  return entries
    .filter(
      (entry) =>
        entry.isFile() &&
        entry.name.endsWith(".json") &&
        !entry.name.startsWith("._"),
    )
    .map((entry) => path.join(dir, entry.name));
}

function cloneGlossaryEntry(entry: GlossaryEntry): GlossaryEntry {
  return { ...entry };
}

function getFileMtimeMs(filePath: string): number {
  try {
    return fs.statSync(filePath).mtimeMs;
  } catch {
    return 0;
  }
}

export class Store {
  private readonly dataDir: string;
  private readonly statePath: string;
  private readonly glossaryPath: string;
  private readonly projectsDir: string;
  private readonly draftsDir: string;
  private state: AppState;
  private glossary: GlossaryEntry[];
  private stateMtimeMs = 0;
  private glossaryMtimeMs = 0;

  constructor(dataDir: string) {
    this.dataDir = dataDir;
    this.statePath = path.join(dataDir, "state.json");
    this.glossaryPath = path.join(dataDir, "glossary.json");
    this.projectsDir = path.join(dataDir, "projects");
    this.draftsDir = path.join(dataDir, "drafts");

    fs.mkdirSync(this.dataDir, { recursive: true });

    this.state = readJsonSafe(this.statePath, parseAppState) ?? defaultState();
    this.stateMtimeMs = getFileMtimeMs(this.statePath);
    this.glossary = readJsonSafe(this.glossaryPath, parseGlossary) ?? [];
    this.glossaryMtimeMs = getFileMtimeMs(this.glossaryPath);

    if (!this.state.glossarySeeded) {
      if (this.glossary.length === 0) {
        const now = new Date().toISOString();
        this.glossary = STARTER_GLOSSARY.map((item) => ({
          ...item,
          id: crypto.randomUUID(),
          createdAt: now,
          updatedAt: now,
        }));
        writeJsonAtomic(this.glossaryPath, this.glossary);
        this.glossaryMtimeMs = getFileMtimeMs(this.glossaryPath);
      }
      this.state.glossarySeeded = true;
      this.saveState();
    }
  }

  private syncStateFromDisk(): void {
    const currentMtime = getFileMtimeMs(this.statePath);
    if (currentMtime > 0 && currentMtime !== this.stateMtimeMs) {
      const reloaded = readJsonSafe(this.statePath, parseAppState);
      if (reloaded) {
        this.state = reloaded;
        this.stateMtimeMs = currentMtime;
      }
    }
  }

  private syncGlossaryFromDisk(): void {
    const currentMtime = getFileMtimeMs(this.glossaryPath);
    if (currentMtime > 0 && currentMtime !== this.glossaryMtimeMs) {
      const reloaded = readJsonSafe(this.glossaryPath, parseGlossary);
      if (reloaded) {
        this.glossary = reloaded;
        this.glossaryMtimeMs = currentMtime;
      }
    }
  }

  getState(): AppState {
    this.syncStateFromDisk();
    return {
      ...this.state,
      preferences: { ...this.state.preferences },
    };
  }

  setLastProjectId(projectId: string | null): void {
    this.syncStateFromDisk();
    this.state.lastProjectId = projectId;
    this.saveState();
  }

  getPreferences(): Preferences {
    this.syncStateFromDisk();
    return { ...this.state.preferences };
  }

  savePreferences(patch: Partial<Preferences>): Preferences {
    this.syncStateFromDisk();
    this.state.preferences = normalizePreferences({
      ...this.state.preferences,
      ...patch,
    });
    this.saveState();
    return { ...this.state.preferences };
  }

  listProjects(): ProjectRecord[] {
    const projects: ProjectRecord[] = [];
    for (const filePath of listJsonFiles(this.projectsDir)) {
      const record = readJsonSafe(filePath, parseProjectRecord);
      if (record) {
        projects.push(record);
      }
    }
    return projects.sort((a, b) => {
      const opened = compareTimestampsDesc(a.lastOpenedAt, b.lastOpenedAt);
      if (opened !== 0) return opened;
      const updated = compareTimestampsDesc(a.updatedAt, b.updatedAt);
      if (updated !== 0) return updated;
      return a.projectId.localeCompare(b.projectId);
    });
  }

  getProject(projectId: string): ProjectRecord | null {
    if (!isSafeId(projectId)) {
      return null;
    }
    return readJsonSafe(
      path.join(this.projectsDir, `${projectId}.json`),
      parseProjectRecord,
    );
  }

  saveProject(record: ProjectRecord): void {
    assertSafeId(record.projectId, "projectId");
    writeJsonAtomic(path.join(this.projectsDir, `${record.projectId}.json`), record);
  }

  listGlossary(projectId?: string): GlossaryEntry[] {
    this.syncGlossaryFromDisk();
    const items =
      projectId === undefined
        ? this.glossary
        : this.glossary.filter(
            (entry) =>
              entry.scope === "global" ||
              (entry.scope === "project" && entry.projectId === projectId),
          );
    return items.map(cloneGlossaryEntry);
  }

  upsertGlossaryEntry(entry: UpsertGlossaryInput): GlossaryEntry {
    this.syncGlossaryFromDisk();
    const rawPhrase = entry.rawPhrase.trim();
    const engineeringMeaning = entry.engineeringMeaning.trim();
    const projectId =
      entry.scope === "project" ? entry.projectId?.trim() : undefined;

    if (entry.scope === "project" && !projectId) {
      throw new Error("Project-scoped glossary entries require a projectId");
    }

    const now = new Date().toISOString();
    const existingIndex =
      entry.id !== undefined
        ? this.glossary.findIndex((item) => item.id === entry.id)
        : -1;

    let saved: GlossaryEntry;
    if (existingIndex >= 0) {
      const existing = this.glossary[existingIndex];
      saved = {
        id: existing.id,
        rawPhrase,
        engineeringMeaning,
        kind: entry.kind,
        scope: entry.scope,
        createdAt: existing.createdAt,
        updatedAt: now,
      };
      if (projectId) {
        saved.projectId = projectId;
      }
      this.glossary[existingIndex] = saved;
    } else {
      saved = {
        id: entry.id ?? crypto.randomUUID(),
        rawPhrase,
        engineeringMeaning,
        kind: entry.kind,
        scope: entry.scope,
        createdAt: now,
        updatedAt: now,
      };
      if (projectId) {
        saved.projectId = projectId;
      }
      this.glossary.push(saved);
    }

    writeJsonAtomic(this.glossaryPath, this.glossary);
    this.glossaryMtimeMs = getFileMtimeMs(this.glossaryPath);
    return cloneGlossaryEntry(saved);
  }

  deleteGlossaryEntry(id: string): boolean {
    this.syncGlossaryFromDisk();
    const index = this.glossary.findIndex((entry) => entry.id === id);
    if (index < 0) {
      return false;
    }
    this.glossary.splice(index, 1);
    writeJsonAtomic(this.glossaryPath, this.glossary);
    this.glossaryMtimeMs = getFileMtimeMs(this.glossaryPath);
    return true;
  }

  getDraft(draftId: string): DraftRecord | null {
    if (!isSafeId(draftId)) {
      return null;
    }
    return readJsonSafe(
      path.join(this.draftsDir, `${draftId}.json`),
      parseDraftRecord,
    );
  }

  saveDraft(draft: DraftRecord): void {
    assertSafeId(draft.draftId, "draftId");
    writeJsonAtomic(path.join(this.draftsDir, `${draft.draftId}.json`), draft);
    this.trimDraftsForProject(draft.projectId);
  }

  listDraftsForProject(projectId: string, limit?: number): DraftRecord[] {
    const entries = this.readDraftEntriesForProject(projectId).map(
      (item) => item.draft,
    );
    if (limit !== undefined) {
      return entries.slice(0, Math.max(0, limit));
    }
    return entries;
  }

  getLatestDraft(projectId: string): DraftRecord | null {
    return this.listDraftsForProject(projectId, 1)[0] ?? null;
  }

  private saveState(): void {
    writeJsonAtomic(this.statePath, this.state);
    this.stateMtimeMs = getFileMtimeMs(this.statePath);
  }

  private readAllDraftEntries(): Array<{
    draft: DraftRecord;
    filePath: string;
  }> {
    const items: Array<{ draft: DraftRecord; filePath: string }> = [];
    for (const filePath of listJsonFiles(this.draftsDir)) {
      const draft = readJsonSafe(filePath, parseDraftRecord);
      if (draft) {
        items.push({ draft, filePath });
      }
    }
    return items.sort((a, b) => {
      const created = compareTimestampsDesc(
        a.draft.createdAt,
        b.draft.createdAt,
      );
      if (created !== 0) return created;
      const updated = compareTimestampsDesc(
        a.draft.updatedAt,
        b.draft.updatedAt,
      );
      if (updated !== 0) return updated;
      return b.draft.draftId.localeCompare(a.draft.draftId);
    });
  }

  private readDraftEntriesForProject(
    projectId: string,
  ): Array<{ draft: DraftRecord; filePath: string }> {
    return this.readAllDraftEntries().filter(
      (item) => item.draft.projectId === projectId,
    );
  }

  private trimDraftsForProject(projectId: string): void {
    const all = this.readAllDraftEntries();
    const removed = new Set<string>();

    const projectEntries = all.filter(
      (item) => item.draft.projectId === projectId,
    );
    for (let i = MAX_DRAFTS_PER_PROJECT; i < projectEntries.length; i++) {
      fs.rmSync(projectEntries[i].filePath, { force: true });
      removed.add(projectEntries[i].filePath);
    }

    const remaining = all.filter((item) => !removed.has(item.filePath));
    for (let i = MAX_TOTAL_DRAFTS; i < remaining.length; i++) {
      fs.rmSync(remaining[i].filePath, { force: true });
    }
  }
}
