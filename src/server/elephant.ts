import fs from "node:fs";
import path from "node:path";

import type {
  ChangeEvent,
  DocExcerpt,
  ElephantBrief,
  FileFingerprint,
  GitSnapshot,
  ProjectDelta,
  ProjectRecord,
  PromptSnapshot,
} from "../shared/types.js";
import { readGitSnapshot, truncateUtf8Bytes } from "./git.js";
import {
  isExcludedPath,
  isSecretPath,
  redactText,
  verifyChildPath,
} from "./redaction.js";
import { Store } from "./storage.js";

const MAX_FOLDER_MAP = 200;
const MAX_FOLDER_FILE_BYTES = 256 * 1024;
const MAX_DOC_BYTES = 4 * 1024;
const MAX_DOC_READ_BYTES = 64 * 1024;
const MAX_EGM_DOCS = 50;
const MAX_FINGERPRINTS = 5000;
const MAX_CHANGE_FEED = 30;
const DOC_TRUNCATION_MARKER = "\n... [truncated at 4 KB]";

const DEFAULT_MAX_WATCHERS = 5;
const DEFAULT_IDLE_MS = 30 * 60 * 1000;
const DEFAULT_DEBOUNCE_MS = 1500;
const DEFAULT_DRIFT_POLL_MS = 15_000;

const EXCLUDED_WALK_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "out",
  ".next",
  ".turbo",
  ".dart_tool",
  "pods",
  "deriveddata",
  "coverage",
  "__pycache__",
  ".venv",
  "secret",
  "secrets",
  "credential",
  "credentials",
]);

const RULE_FILE_CANDIDATES = [
  "AGENTS.md",
  "CLAUDE.md",
  "GEMINI.md",
  ".cursorrules",
  ".github/copilot-instructions.md",
];

function tryRealpath(dirPath: string): string {
  try {
    return fs.realpathSync(dirPath);
  } catch {
    return path.resolve(dirPath);
  }
}

function isAppleDouble(name: string): boolean {
  return name.startsWith("._");
}

function isDisallowedRelPath(relPosix: string): boolean {
  const normalized = relPosix.replace(/\\/g, "/");
  return (
    isSecretPath(normalized) ||
    isExcludedPath(normalized) ||
    isAppleDouble(path.posix.basename(normalized))
  );
}

function readBoundedUtf8(filePath: string, maxBytes: number): string | null {
  let fd: number | null = null;
  try {
    const stats = fs.statSync(filePath);
    if (!stats.isFile()) return null;
    const toRead = Math.min(stats.size, maxBytes);
    if (toRead <= 0) return "";
    fd = fs.openSync(filePath, "r");
    const buffer = Buffer.allocUnsafe(toRead);
    const bytesRead = fs.readSync(fd, buffer, 0, toRead, 0);
    return buffer.subarray(0, bytesRead).toString("utf8");
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close error.
      }
    }
  }
}

function hasSymlinkSegment(canonicalRoot: string, relPosix: string): boolean {
  const segments = relPosix.split("/").filter(Boolean);
  let current = canonicalRoot;
  for (const segment of segments) {
    current = path.join(current, segment);
    try {
      if (fs.lstatSync(current).isSymbolicLink()) {
        return true;
      }
    } catch {
      return true;
    }
  }
  return false;
}

function resolveSafeRegularPath(
  canonicalRoot: string,
  relPosix: string,
): string | null {
  if (
    isDisallowedRelPath(relPosix) ||
    hasSymlinkSegment(canonicalRoot, relPosix)
  ) {
    return null;
  }
  const check = verifyChildPath(canonicalRoot, relPosix);
  if (!check.safe || !check.exists || !check.resolved) {
    return null;
  }
  const resolvedRel = path
    .relative(canonicalRoot, check.resolved)
    .replace(/\\/g, "/");
  if (!resolvedRel || isDisallowedRelPath(resolvedRel)) {
    return null;
  }
  return check.resolved;
}

function readDocExcerpt(canonicalRoot: string, relPosix: string): string | null {
  const resolved = resolveSafeRegularPath(canonicalRoot, relPosix);
  if (!resolved) {
    return null;
  }
  const raw = readBoundedUtf8(resolved, MAX_DOC_READ_BYTES);
  if (raw === null) return null;
  const redacted = redactText(raw);
  return truncateUtf8Bytes(redacted, MAX_DOC_BYTES, DOC_TRUNCATION_MARKER);
}

function findReadmePath(canonicalRoot: string): string | null {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(canonicalRoot, { withFileTypes: true });
  } catch {
    return null;
  }
  const exact = entries.find((entry) => entry.isFile() && entry.name === "README.md");
  if (exact) return exact.name;
  const fallback = entries.find(
    (entry) => entry.isFile() && entry.name.toLowerCase() === "readme.md",
  );
  return fallback?.name ?? null;
}

function detectStack(canonicalRoot: string): string[] {
  const stack: string[] = [];
  const add = (label: string) => {
    if (!stack.includes(label)) stack.push(label);
  };

  let rootNames = new Set<string>();
  try {
    rootNames = new Set(fs.readdirSync(canonicalRoot));
  } catch {
    return stack;
  }

  if (rootNames.has("package.json")) {
    const pkgResolved = resolveSafeRegularPath(canonicalRoot, "package.json");
    if (pkgResolved) {
      const pkgText = readBoundedUtf8(pkgResolved, MAX_FOLDER_FILE_BYTES);
      let deps: Record<string, unknown> = {};
      if (pkgText) {
        try {
          const parsed = JSON.parse(pkgText) as {
            dependencies?: Record<string, unknown>;
            devDependencies?: Record<string, unknown>;
            peerDependencies?: Record<string, unknown>;
          };
          deps = {
            ...(parsed.dependencies ?? {}),
            ...(parsed.devDependencies ?? {}),
            ...(parsed.peerDependencies ?? {}),
          };
        } catch {
          // Ignore malformed package.json during stack detection.
        }
      }

      const isTs =
        rootNames.has("tsconfig.json") ||
        Object.prototype.hasOwnProperty.call(deps, "typescript");
      add(isTs ? "Node.js / TypeScript" : "Node.js");

      if (Object.prototype.hasOwnProperty.call(deps, "react")) add("React");
      if (Object.prototype.hasOwnProperty.call(deps, "next")) add("Next.js");
      if (Object.prototype.hasOwnProperty.call(deps, "vite")) add("Vite");
      if (Object.prototype.hasOwnProperty.call(deps, "vue")) add("Vue");
      if (Object.prototype.hasOwnProperty.call(deps, "svelte")) add("Svelte");
      if (Object.prototype.hasOwnProperty.call(deps, "express")) add("Express");
      if (Object.prototype.hasOwnProperty.call(deps, "electron")) add("Electron");
    }
  }

  if (rootNames.has("pubspec.yaml")) add("Flutter / Dart");
  if (rootNames.has("pyproject.toml") || rootNames.has("requirements.txt")) {
    add("Python");
  }
  if (rootNames.has("Cargo.toml")) add("Rust");
  if (rootNames.has("go.mod")) add("Go");
  if (
    rootNames.has("Package.swift") ||
    Array.from(rootNames).some(
      (name) => name.endsWith(".xcodeproj") || name.endsWith(".xcworkspace"),
    )
  ) {
    add("Swift");
  }
  if (rootNames.has("build.gradle") || rootNames.has("build.gradle.kts")) {
    add("JVM / Gradle");
  }
  if (rootNames.has("Gemfile")) add("Ruby");
  if (rootNames.has("composer.json")) add("PHP");

  return stack;
}

function walkProjectFiles(
  canonicalRoot: string,
  visitor: (relPosix: string, stats: fs.Stats) => boolean | void,
): void {
  const visitDir = (absDir: string, relDir: string): boolean => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      return true;
    }

    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (isAppleDouble(entry.name) || entry.isSymbolicLink()) {
        continue;
      }

      const relPosix = relDir ? `${relDir}/${entry.name}` : entry.name;
      const absPath = path.join(absDir, entry.name);

      if (entry.isDirectory()) {
        if (EXCLUDED_WALK_DIRS.has(entry.name.toLowerCase())) {
          continue;
        }
        if (!visitDir(absPath, relPosix)) {
          return false;
        }
        continue;
      }

      if (!entry.isFile()) continue;
      if (isDisallowedRelPath(relPosix)) continue;

      let stats: fs.Stats;
      try {
        stats = fs.statSync(absPath);
      } catch {
        continue;
      }
      if (!stats.isFile()) continue;

      if (visitor(relPosix, stats) === false) {
        return false;
      }
    }

    return true;
  };

  visitDir(canonicalRoot, "");
}

function collectEgmDocs(canonicalRoot: string): string[] {
  const resolvedDocsDir = resolveSafeRegularPath(canonicalRoot, "docs");
  if (!resolvedDocsDir) {
    return [];
  }

  let stats: fs.Stats;
  try {
    stats = fs.statSync(resolvedDocsDir);
  } catch {
    return [];
  }
  if (!stats.isDirectory()) return [];

  const found: string[] = [];
  walkProjectFiles(resolvedDocsDir, (relFromDocs) => {
    if (!relFromDocs.toLowerCase().endsWith(".md")) return;
    found.push(`docs/${relFromDocs}`);
    if (found.length >= MAX_EGM_DOCS) return false;
  });

  return found.sort();
}

export function scanElephantBrief(
  projectRoot: string,
  userProductNote?: string,
): ElephantBrief {
  const canonicalRoot = tryRealpath(projectRoot);
  const projectName = path.basename(canonicalRoot);
  const stack = detectStack(canonicalRoot);

  const folderMap: string[] = [];
  walkProjectFiles(canonicalRoot, (relPosix, stats) => {
    if (stats.size > MAX_FOLDER_FILE_BYTES) return;
    folderMap.push(relPosix);
    if (folderMap.length >= MAX_FOLDER_MAP) return false;
  });

  const readmePath = findReadmePath(canonicalRoot);
  const readmeExcerpt = readmePath
    ? readDocExcerpt(canonicalRoot, readmePath)
    : null;
  const egmExcerpt = readDocExcerpt(canonicalRoot, "EGM.md");
  const egmSitemapExcerpt = readDocExcerpt(
    canonicalRoot,
    "docs/designs/SITEMAP.md",
  );
  const egmDocs = collectEgmDocs(canonicalRoot);

  const ruleFiles: DocExcerpt[] = [];
  for (const relPath of RULE_FILE_CANDIDATES) {
    const excerpt = readDocExcerpt(canonicalRoot, relPath);
    if (excerpt !== null) {
      ruleFiles.push({ path: relPath, excerpt });
    }
  }

  const contextFileExcerpt = readDocExcerpt(
    canonicalRoot,
    ".intent-bridge/context.md",
  );
  const trimmedNote = userProductNote?.trim() ?? "";
  let productContext: string | null = null;
  if (contextFileExcerpt && trimmedNote) {
    productContext = truncateUtf8Bytes(
      `${contextFileExcerpt}\n\n---\n\n${redactText(trimmedNote)}`,
      MAX_DOC_BYTES,
      DOC_TRUNCATION_MARKER,
    );
  } else if (contextFileExcerpt) {
    productContext = contextFileExcerpt;
  } else if (trimmedNote) {
    productContext = truncateUtf8Bytes(
      redactText(trimmedNote),
      MAX_DOC_BYTES,
      DOC_TRUNCATION_MARKER,
    );
  }

  return {
    projectName,
    canonicalRoot,
    stack,
    folderMap,
    readmeExcerpt,
    egmExcerpt,
    ruleFiles,
    egmDocs,
    egmSitemapExcerpt,
    productContext,
    scannedAt: new Date().toISOString(),
  };
}

export function buildFileFingerprintMap(
  projectRoot: string,
): Record<string, FileFingerprint> {
  const canonicalRoot = tryRealpath(projectRoot);
  const entries: Array<[string, FileFingerprint]> = [];

  walkProjectFiles(canonicalRoot, (relPosix, stats) => {
    entries.push([
      relPosix,
      { mtimeMs: stats.mtimeMs, size: stats.size },
    ]);
    if (entries.length >= MAX_FINGERPRINTS) return false;
  });

  entries.sort(([a], [b]) => a.localeCompare(b));
  const map: Record<string, FileFingerprint> = {};
  for (const [relPosix, fingerprint] of entries) {
    map[relPosix] = fingerprint;
  }
  return map;
}

function computeNewCommits(
  prevHead: string | null,
  currHead: string | null,
  recentCommits: string[],
): string[] {
  if (prevHead === null) {
    return [...recentCommits];
  }
  if (currHead === prevHead) {
    return [];
  }

  const created: string[] = [];
  for (const line of recentCommits) {
    const hash = line.split(/\s+/, 1)[0] ?? "";
    if (
      hash.length >= 4 &&
      (prevHead.startsWith(hash) || hash.startsWith(prevHead))
    ) {
      break;
    }
    created.push(line);
  }
  return created;
}

export function computeDelta(
  prev: PromptSnapshot | null,
  curr: PromptSnapshot,
  git: GitSnapshot,
): ProjectDelta {
  if (prev === null) {
    return {
      since: null,
      modifiedFiles: [],
      addedFiles: [],
      deletedFiles: [],
      dirtyFiles: [...git.dirtyFiles],
      newCommits: [...git.recentCommits],
      diffExcerpt: git.diffExcerpt,
    };
  }

  const modifiedFiles: string[] = [];
  const addedFiles: string[] = [];
  const deletedFiles: string[] = [];

  for (const [relPath, currFp] of Object.entries(curr.files)) {
    if (isDisallowedRelPath(relPath)) continue;
    const prevFp = prev.files[relPath];
    if (!prevFp) {
      addedFiles.push(relPath);
    } else if (
      prevFp.mtimeMs !== currFp.mtimeMs ||
      prevFp.size !== currFp.size
    ) {
      modifiedFiles.push(relPath);
    }
  }

  for (const relPath of Object.keys(prev.files)) {
    if (isDisallowedRelPath(relPath)) continue;
    if (!Object.prototype.hasOwnProperty.call(curr.files, relPath)) {
      deletedFiles.push(relPath);
    }
  }

  modifiedFiles.sort();
  addedFiles.sort();
  deletedFiles.sort();

  return {
    since: prev.capturedAt,
    modifiedFiles,
    addedFiles,
    deletedFiles,
    dirtyFiles: [...git.dirtyFiles],
    newCommits: computeNewCommits(prev.head, curr.head, git.recentCommits),
    diffExcerpt: git.diffExcerpt,
  };
}

function diffFingerprints(
  prev: Record<string, FileFingerprint>,
  curr: Record<string, FileFingerprint>,
  timestamp: string,
): ChangeEvent[] {
  const events: ChangeEvent[] = [];

  for (const [relPath, currFp] of Object.entries(curr)) {
    if (isDisallowedRelPath(relPath)) continue;
    const prevFp = prev[relPath];
    if (!prevFp) {
      events.push({ path: relPath, kind: "added", timestamp });
    } else if (
      prevFp.mtimeMs !== currFp.mtimeMs ||
      prevFp.size !== currFp.size
    ) {
      events.push({ path: relPath, kind: "modified", timestamp });
    }
  }

  for (const relPath of Object.keys(prev)) {
    if (isDisallowedRelPath(relPath)) continue;
    if (!Object.prototype.hasOwnProperty.call(curr, relPath)) {
      events.push({ path: relPath, kind: "deleted", timestamp });
    }
  }

  events.sort((a, b) => a.path.localeCompare(b.path));
  return events;
}

interface WatcherEntry {
  projectId: string;
  canonicalRoot: string;
  watcher: fs.FSWatcher | null;
  debounceTimer: NodeJS.Timeout | null;
  idleTimer: NodeJS.Timeout | null;
  driftTimer: NodeJS.Timeout | null;
  lastFingerprints: Record<string, FileFingerprint>;
  lastHead: string | null;
  lastUsedAt: number;
}

export interface WatcherManagerOptions {
  maxWatchers?: number;
  idleMs?: number;
  debounceMs?: number;
  driftPollMs?: number;
}

function scanBriefAndFingerprints(
  projectRoot: string,
  userProductNote?: string,
): { brief: ElephantBrief; fingerprints: Record<string, FileFingerprint> } {
  const canonicalRoot = tryRealpath(projectRoot);
  const projectName = path.basename(canonicalRoot);
  const stack = detectStack(canonicalRoot);

  const folderMap: string[] = [];
  const entries: Array<[string, FileFingerprint]> = [];

  walkProjectFiles(canonicalRoot, (relPosix, stats) => {
    if (folderMap.length < MAX_FOLDER_MAP && stats.size <= MAX_FOLDER_FILE_BYTES) {
      folderMap.push(relPosix);
    }
    entries.push([relPosix, { mtimeMs: stats.mtimeMs, size: stats.size }]);
    if (entries.length >= MAX_FINGERPRINTS) return false;
  });

  entries.sort(([a], [b]) => a.localeCompare(b));
  const fingerprints: Record<string, FileFingerprint> = {};
  for (const [relPosix, fingerprint] of entries) {
    fingerprints[relPosix] = fingerprint;
  }

  const readmePath = findReadmePath(canonicalRoot);
  const readmeExcerpt = readmePath
    ? readDocExcerpt(canonicalRoot, readmePath)
    : null;
  const egmExcerpt = readDocExcerpt(canonicalRoot, "EGM.md");
  const egmSitemapExcerpt = readDocExcerpt(
    canonicalRoot,
    "docs/designs/SITEMAP.md",
  );
  const egmDocs = collectEgmDocs(canonicalRoot);

  const ruleFiles: DocExcerpt[] = [];
  for (const relPath of RULE_FILE_CANDIDATES) {
    const excerpt = readDocExcerpt(canonicalRoot, relPath);
    if (excerpt !== null) {
      ruleFiles.push({ path: relPath, excerpt });
    }
  }

  const contextFileExcerpt = readDocExcerpt(
    canonicalRoot,
    ".intent-bridge/context.md",
  );
  const trimmedNote = userProductNote?.trim() ?? "";
  let productContext: string | null = null;
  if (contextFileExcerpt && trimmedNote) {
    productContext = truncateUtf8Bytes(
      `${contextFileExcerpt}\n\n---\n\n${redactText(trimmedNote)}`,
      MAX_DOC_BYTES,
      DOC_TRUNCATION_MARKER,
    );
  } else if (contextFileExcerpt) {
    productContext = contextFileExcerpt;
  } else if (trimmedNote) {
    productContext = truncateUtf8Bytes(
      redactText(trimmedNote),
      MAX_DOC_BYTES,
      DOC_TRUNCATION_MARKER,
    );
  }

  return {
    brief: {
      projectName,
      canonicalRoot,
      stack,
      folderMap,
      readmeExcerpt,
      egmExcerpt,
      ruleFiles,
      egmDocs,
      egmSitemapExcerpt,
      productContext,
      scannedAt: new Date().toISOString(),
    },
    fingerprints,
  };
}

export class WatcherManager {
  private readonly store: Store;
  private readonly maxWatchers: number;
  private readonly idleMs: number;
  private readonly debounceMs: number;
  private readonly driftPollMs: number;
  private readonly watchers = new Map<string, WatcherEntry>();
  private readonly locks = new Map<string, Promise<unknown>>();
  private disposed = false;

  constructor(store: Store, opts?: WatcherManagerOptions) {
    this.store = store;
    this.maxWatchers = Math.max(1, opts?.maxWatchers ?? DEFAULT_MAX_WATCHERS);
    this.idleMs = opts?.idleMs ?? DEFAULT_IDLE_MS;
    this.debounceMs = opts?.debounceMs ?? DEFAULT_DEBOUNCE_MS;
    this.driftPollMs = opts?.driftPollMs ?? DEFAULT_DRIFT_POLL_MS;
  }

  get activeWatcherCount(): number {
    return this.watchers.size;
  }

  getCachedFingerprints(
    projectId: string,
  ): Record<string, FileFingerprint> | null {
    const entry = this.watchers.get(projectId);
    return entry ? entry.lastFingerprints : null;
  }

  async ensureWatching(
    projectId: string,
    canonicalRoot: string,
  ): Promise<ProjectRecord> {
    if (this.disposed) {
      throw new Error("WatcherManager has been disposed.");
    }

    const realRoot = tryRealpath(canonicalRoot);
    return this.withProjectLock(projectId, async () => {
      const now = new Date().toISOString();
      const existing = this.store.getProject(projectId);
      const gitPromise = readGitSnapshot(realRoot);
      const { brief, fingerprints } = scanBriefAndFingerprints(
        realRoot,
        existing?.userProductNote,
      );
      const git = await gitPromise;

      const changeFeed = existing ? existing.changeFeed.slice(0, MAX_CHANGE_FEED) : [];
      const record: ProjectRecord = {
        projectId,
        canonicalRoot: realRoot,
        name: brief.projectName,
        ...(existing?.userProductNote !== undefined
          ? { userProductNote: existing.userProductNote }
          : {}),
        brief,
        git,
        changeFeed,
        lastPromptSnapshot: existing?.lastPromptSnapshot ?? null,
        lastOpenedAt: now,
        updatedAt: now,
      };

      if (!this.disposed) {
        this.store.saveProject(record);
        this.attachOrTouchWatcher(projectId, realRoot, fingerprints, git.head);
      }

      return record;
    });
  }

  async refreshNow(projectId: string): Promise<ProjectRecord> {
    return this.refreshProject(projectId, true);
  }

  private async refreshProject(
    projectId: string,
    touchActivity: boolean,
  ): Promise<ProjectRecord> {
    return this.withProjectLock(projectId, async () => {
      const entry = this.watchers.get(projectId);
      const existing = this.store.getProject(projectId);
      if (!existing && !entry) {
        throw new Error(`Unknown projectId: ${projectId}`);
      }

      const canonicalRoot = entry?.canonicalRoot ?? existing!.canonicalRoot;
      const now = new Date().toISOString();
      const gitPromise = readGitSnapshot(canonicalRoot);
      const { brief, fingerprints: currFingerprints } = scanBriefAndFingerprints(
        canonicalRoot,
        existing?.userProductNote,
      );
      const git = await gitPromise;

      let changeFeed = existing ? [...existing.changeFeed] : [];
      if (entry) {
        const newEvents = diffFingerprints(
          entry.lastFingerprints,
          currFingerprints,
          now,
        );
        if (newEvents.length > 0) {
          changeFeed = [...newEvents, ...changeFeed].slice(0, MAX_CHANGE_FEED);
        }
        entry.lastFingerprints = currFingerprints;
        entry.lastHead = git.head;
        if (touchActivity) {
          this.touchEntry(entry);
        }
      } else {
        changeFeed = changeFeed.slice(0, MAX_CHANGE_FEED);
      }

      const record: ProjectRecord = {
        projectId,
        canonicalRoot,
        name: brief.projectName,
        ...(existing?.userProductNote !== undefined
          ? { userProductNote: existing.userProductNote }
          : {}),
        brief,
        git,
        changeFeed,
        lastPromptSnapshot: existing?.lastPromptSnapshot ?? null,
        lastOpenedAt: existing?.lastOpenedAt ?? now,
        updatedAt: now,
      };

      if (!this.disposed) {
        this.store.saveProject(record);
      }

      return record;
    });
  }

  async recordPromptSnapshot(projectId: string): Promise<{
    delta: ProjectDelta;
    git: GitSnapshot;
    brief: ElephantBrief;
    allFiles: string[];
  }> {
    return this.withProjectLock(projectId, async () => {
      const entry = this.watchers.get(projectId);
      const existing = this.store.getProject(projectId);
      if (!existing && !entry) {
        throw new Error(`Unknown projectId: ${projectId}`);
      }

      const canonicalRoot = entry?.canonicalRoot ?? existing!.canonicalRoot;
      const now = new Date().toISOString();
      const gitPromise = readGitSnapshot(canonicalRoot);
      const { brief, fingerprints: files } = scanBriefAndFingerprints(
        canonicalRoot,
        existing?.userProductNote,
      );
      const git = await gitPromise;

      const currSnapshot: PromptSnapshot = {
        capturedAt: now,
        head: git.head,
        dirtyFiles: [...git.dirtyFiles],
        files,
      };

      const delta = computeDelta(
        existing?.lastPromptSnapshot ?? null,
        currSnapshot,
        git,
      );

      let changeFeed = existing ? [...existing.changeFeed] : [];
      if (entry) {
        const newEvents = diffFingerprints(entry.lastFingerprints, files, now);
        if (newEvents.length > 0) {
          changeFeed = [...newEvents, ...changeFeed].slice(0, MAX_CHANGE_FEED);
        }
        entry.lastFingerprints = files;
        entry.lastHead = git.head;
        this.touchEntry(entry);
      } else {
        changeFeed = changeFeed.slice(0, MAX_CHANGE_FEED);
      }

      const updated: ProjectRecord = {
        projectId,
        canonicalRoot,
        name: brief.projectName,
        ...(existing?.userProductNote !== undefined
          ? { userProductNote: existing.userProductNote }
          : {}),
        brief,
        git,
        changeFeed,
        lastPromptSnapshot: currSnapshot,
        lastOpenedAt: existing?.lastOpenedAt ?? now,
        updatedAt: now,
      };

      if (!this.disposed) {
        this.store.saveProject(updated);
      }

      return { delta, git, brief, allFiles: Object.keys(files) };
    });
  }

  dispose(): void {
    this.disposed = true;
    for (const projectId of Array.from(this.watchers.keys())) {
      this.evictWatcher(projectId);
    }
  }

  private withProjectLock<T>(
    projectId: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    const prev = this.locks.get(projectId) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    const settled = run.then(
      () => undefined,
      () => undefined,
    );
    this.locks.set(projectId, settled);
    void settled.finally(() => {
      if (this.locks.get(projectId) === settled) {
        this.locks.delete(projectId);
      }
    });
    return run;
  }

  private attachOrTouchWatcher(
    projectId: string,
    canonicalRoot: string,
    fingerprints: Record<string, FileFingerprint>,
    head: string | null,
  ): void {
    const existing = this.watchers.get(projectId);
    if (existing && existing.canonicalRoot === canonicalRoot) {
      existing.lastFingerprints = fingerprints;
      existing.lastHead = head;
      this.touchEntry(existing);
      return;
    }

    if (existing) {
      this.evictWatcher(projectId);
    }

    while (this.watchers.size >= this.maxWatchers) {
      const oldestKey = this.watchers.keys().next().value;
      if (oldestKey === undefined) break;
      this.evictWatcher(oldestKey);
    }

    const entry: WatcherEntry = {
      projectId,
      canonicalRoot,
      watcher: null,
      debounceTimer: null,
      idleTimer: null,
      driftTimer: null,
      lastFingerprints: fingerprints,
      lastHead: head,
      lastUsedAt: Date.now(),
    };

    try {
      const fsWatcher = fs.watch(
        canonicalRoot,
        { recursive: true },
        (_eventType, filename) => {
          if (this.disposed) return;
          if (filename) {
            const relPosix = String(filename).replace(/\\/g, "/");
            if (isDisallowedRelPath(relPosix)) {
              return;
            }
          }
          this.scheduleDebouncedRefresh(entry);
        },
      );
      fsWatcher.on("error", () => {
        // Gracefully close failed watcher and rely on the drift poll fallback.
        try {
          fsWatcher.close();
        } catch {
          // Ignore close error.
        }
        if (entry.watcher === fsWatcher) {
          entry.watcher = null;
        }
      });
      entry.watcher = fsWatcher;
    } catch {
      // macOS/FS recursive watch unsupported or failed; rely on drift poll.
      entry.watcher = null;
    }

    entry.driftTimer = setInterval(() => {
      if (this.disposed || this.watchers.get(projectId) !== entry) return;
      void this.refreshProject(projectId, false).catch(() => {
        // Best-effort drift poll; ignore transient errors.
      });
    }, this.driftPollMs);
    entry.driftTimer.unref();

    this.watchers.set(projectId, entry);
    this.resetIdleTimer(entry);
  }

  private touchEntry(entry: WatcherEntry): void {
    if (this.watchers.get(entry.projectId) !== entry) return;
    entry.lastUsedAt = Date.now();
    // Refresh insertion order so Map.keys().next() is always the LRU entry.
    this.watchers.delete(entry.projectId);
    this.watchers.set(entry.projectId, entry);
    this.resetIdleTimer(entry);
  }

  private resetIdleTimer(entry: WatcherEntry): void {
    if (entry.idleTimer) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = null;
    }
    if (this.idleMs <= 0) return;
    entry.idleTimer = setTimeout(() => {
      if (this.watchers.get(entry.projectId) === entry) {
        this.evictWatcher(entry.projectId);
      }
    }, this.idleMs);
    entry.idleTimer.unref();
  }

  private scheduleDebouncedRefresh(entry: WatcherEntry): void {
    if (entry.debounceTimer) {
      clearTimeout(entry.debounceTimer);
    }
    entry.debounceTimer = setTimeout(() => {
      entry.debounceTimer = null;
      if (this.disposed || this.watchers.get(entry.projectId) !== entry) return;
      void this.refreshProject(entry.projectId, false).catch(() => {
        // Best-effort refresh; ignore transient errors.
      });
    }, this.debounceMs);
    entry.debounceTimer.unref();
  }

  private evictWatcher(projectId: string): void {
    const entry = this.watchers.get(projectId);
    if (!entry) return;
    this.watchers.delete(projectId);

    if (entry.debounceTimer) {
      clearTimeout(entry.debounceTimer);
      entry.debounceTimer = null;
    }
    if (entry.idleTimer) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = null;
    }
    if (entry.driftTimer) {
      clearInterval(entry.driftTimer);
      entry.driftTimer = null;
    }
    if (entry.watcher) {
      try {
        entry.watcher.close();
      } catch {
        // Ignore close error.
      }
      entry.watcher = null;
    }
  }
}
