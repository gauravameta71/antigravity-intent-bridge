import { execFile } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import type { DiscoveredProject } from "../shared/types.js";
import { validateProjectRoot } from "./redaction.js";

const execFileAsync = promisify(execFile);

const MAX_DISCOVERED_PROJECTS = 35;
const MAX_ENTRIES_PER_DIR = 80;
const PICKER_TIMEOUT_MS = 60_000;
const DISCOVERY_CACHE_TTL_MS = 30_000;

interface DiscoveryCacheEntry {
  key: string;
  expiresAt: number;
  projects: DiscoveredProject[];
}

let discoveryCache: DiscoveryCacheEntry | null = null;

const PROJECT_MARKERS: ReadonlyArray<{ file: string; label: string }> = [
  { file: ".git", label: "Git" },
  { file: "package.json", label: "Node" },
  { file: "tsconfig.json", label: "TypeScript" },
  { file: "pyproject.toml", label: "Python" },
  { file: "requirements.txt", label: "Python" },
  { file: "Cargo.toml", label: "Rust" },
  { file: "go.mod", label: "Go" },
  { file: "pubspec.yaml", label: "Flutter" },
  { file: "Package.swift", label: "Swift" },
  { file: "Gemfile", label: "Ruby" },
  { file: "composer.json", label: "PHP" },
  { file: "EGM.md", label: "EGM" },
];

const SKIP_SCAN_DIRS = new Set([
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
  "library",
  "applications",
  "movies",
  "music",
  "pictures",
  "public",
  "downloads",
  "trash",
  ".trash",
  "system",
  "volumes",
]);

const WORKSPACE_ENV_KEYS = [
  "ANTIGRAVITY_WORKSPACE_ROOT",
  "ANTIGRAVITY_WORKSPACE",
  "WORKSPACE_ROOT",
  "WORKSPACE_FOLDER",
  "PROJECT_ROOT",
  "INIT_CWD",
] as const;

export function parseFileUriToPath(uriOrPath: string): string | null {
  const trimmed = uriOrPath.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("file://")) {
    try {
      return fileURLToPath(trimmed);
    } catch {
      return null;
    }
  }
  if (path.isAbsolute(trimmed)) {
    return trimmed;
  }
  return null;
}

export function tryValidateProjectRoot(rawPath: string): string | null {
  try {
    return validateProjectRoot(rawPath);
  } catch {
    return null;
  }
}

export function detectProjectMarkers(dirPath: string): {
  isGitRepo: boolean;
  markers: string[];
} {
  let names: Set<string>;
  try {
    names = new Set(fs.readdirSync(dirPath));
  } catch {
    return { isGitRepo: false, markers: [] };
  }

  const markers: string[] = [];
  let isGitRepo = false;
  for (const item of PROJECT_MARKERS) {
    if (names.has(item.file)) {
      if (item.file === ".git") {
        isGitRepo = true;
      } else if (!markers.includes(item.label)) {
        markers.push(item.label);
      }
    }
  }

  for (const name of names) {
    if (
      (name.endsWith(".xcodeproj") || name.endsWith(".xcworkspace")) &&
      !markers.includes("Xcode")
    ) {
      markers.push("Xcode");
      break;
    }
  }

  return { isGitRepo, markers };
}

function isLikelyProjectDir(dirPath: string): boolean {
  const { isGitRepo, markers } = detectProjectMarkers(dirPath);
  return isGitRepo || markers.length > 0;
}

export function detectEnvWorkspaceRoots(
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
): string[] {
  const roots: string[] = [];
  const seen = new Set<string>();

  const addCandidate = (raw: string | undefined, requireProjectMarker: boolean) => {
    if (!raw) return;
    const parsed = parseFileUriToPath(raw);
    if (!parsed) return;
    const canonical = tryValidateProjectRoot(parsed);
    if (!canonical || seen.has(canonical)) return;
    if (requireProjectMarker && !isLikelyProjectDir(canonical)) return;
    seen.add(canonical);
    roots.push(canonical);
  };

  for (const key of WORKSPACE_ENV_KEYS) {
    addCandidate(env[key], false);
  }

  // Only treat process.cwd() as a detected workspace if it actually looks like a
  // project directory (and not a generic runtime working directory).
  addCandidate(cwd, true);

  return roots;
}

async function detectProjectMarkersAsync(dirPath: string): Promise<{
  isGitRepo: boolean;
  markers: string[];
}> {
  let names: Set<string>;
  try {
    names = new Set(await fsp.readdir(dirPath));
  } catch {
    return { isGitRepo: false, markers: [] };
  }

  const markers: string[] = [];
  let isGitRepo = false;
  for (const item of PROJECT_MARKERS) {
    if (names.has(item.file)) {
      if (item.file === ".git") {
        isGitRepo = true;
      } else if (!markers.includes(item.label)) {
        markers.push(item.label);
      }
    }
  }

  for (const name of names) {
    if (
      (name.endsWith(".xcodeproj") || name.endsWith(".xcworkspace")) &&
      !markers.includes("Xcode")
    ) {
      markers.push("Xcode");
      break;
    }
  }

  return { isGitRepo, markers };
}

async function defaultSearchBases(recentRoots: string[]): Promise<string[]> {
  const home = os.homedir();
  const bases = new Set<string>();

  // Sibling folders of recently opened projects are the highest-signal source
  // (e.g., /Volumes/SSD-EVM/ANTIGRAVITY WORK/*).
  for (const root of recentRoots) {
    const parent = path.dirname(root);
    if (parent && parent !== path.parse(parent).root && parent !== home) {
      bases.add(parent);
    }
  }

  // Deliberately omit ~/Documents to avoid triggering macOS TCC privacy prompts.
  const standardDirs = [
    "Projects",
    "Developer",
    "Code",
    "Work",
    "Workspace",
    "Repos",
    "src",
  ];
  for (const name of standardDirs) {
    const candidate = path.join(home, name);
    try {
      const st = await fsp.stat(candidate);
      if (st.isDirectory()) {
        bases.add(candidate);
      }
    } catch {
      // Ignore missing standard dirs.
    }
  }

  // On macOS, check mounted external volumes (skip Macintosh HD / system mounts).
  if (process.platform === "darwin") {
    try {
      const volumes = await fsp.readdir("/Volumes", { withFileTypes: true });
      for (const vol of volumes) {
        if (vol.name.startsWith(".") || vol.isSymbolicLink()) continue;
        if (!vol.isDirectory()) continue;
        const volPath = path.join("/Volumes", vol.name);
        if (volPath === "/Volumes/Macintosh HD") continue;
        bases.add(volPath);
      }
    } catch {
      // Ignore /Volumes read errors.
    }
  }

  return Array.from(bases);
}

export function clearDiscoveryCache(): void {
  discoveryCache = null;
}

export async function discoverLocalProjects(opts: {
  workspaceRoots?: string[];
  recentRoots?: string[];
  extraSearchBases?: string[];
  maxResults?: number;
  forceRefresh?: boolean;
}): Promise<DiscoveredProject[]> {
  const maxResults = opts.maxResults ?? MAX_DISCOVERED_PROJECTS;
  const workspaceList = (opts.workspaceRoots ?? [])
    .map((r) => tryValidateProjectRoot(r))
    .filter((r): r is string => r !== null);
  const recentList = (opts.recentRoots ?? [])
    .map((r) => tryValidateProjectRoot(r))
    .filter((r): r is string => r !== null);

  const cacheKey = JSON.stringify({
    w: workspaceList,
    r: recentList,
    e: opts.extraSearchBases ?? null,
    m: maxResults,
  });
  if (
    !opts.forceRefresh &&
    discoveryCache &&
    discoveryCache.key === cacheKey &&
    Date.now() < discoveryCache.expiresAt
  ) {
    return discoveryCache.projects.map((p) => ({ ...p, markers: [...p.markers] }));
  }

  const workspaceSet = new Set(workspaceList);
  const recentSet = new Set(recentList);
  const discovered = new Map<string, DiscoveredProject>();

  const recordProject = async (
    dirPath: string,
    source: DiscoveredProject["source"],
  ): Promise<boolean> => {
    const canonical = tryValidateProjectRoot(dirPath);
    if (!canonical) return false;
    if (discovered.has(canonical)) return true;

    const { isGitRepo, markers } = await detectProjectMarkersAsync(canonical);
    let modifiedAt = new Date(0).toISOString();
    try {
      const stat = await fsp.stat(canonical);
      modifiedAt = stat.mtime.toISOString();
    } catch {
      // Keep epoch fallback.
    }

    discovered.set(canonical, {
      name: path.basename(canonical),
      canonicalRoot: canonical,
      source,
      isGitRepo,
      markers: markers.slice(0, 4),
      modifiedAt,
    });
    return true;
  };

  for (const root of workspaceSet) {
    await recordProject(root, "workspace");
  }

  const searchBases =
    opts.extraSearchBases !== undefined
      ? opts.extraSearchBases
      : await defaultSearchBases([...workspaceSet, ...recentSet]);

  const scanDir = async (dir: string, depth: number): Promise<void> => {
    if (discovered.size >= maxResults || depth > 2) return;
    let entries: fs.Dirent[];
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }

    let inspected = 0;
    for (const entry of entries) {
      if (discovered.size >= maxResults || inspected >= MAX_ENTRIES_PER_DIR) {
        break;
      }
      if (
        entry.name.startsWith(".") ||
        entry.isSymbolicLink() ||
        !entry.isDirectory()
      ) {
        continue;
      }
      if (SKIP_SCAN_DIRS.has(entry.name.toLowerCase())) {
        continue;
      }

      inspected += 1;
      const fullPath = path.join(dir, entry.name);
      const canonical = tryValidateProjectRoot(fullPath);
      if (!canonical) continue;

      if (discovered.has(canonical)) continue;

      const { isGitRepo, markers } = await detectProjectMarkersAsync(canonical);
      if (isGitRepo || markers.length > 0) {
        const source = workspaceSet.has(canonical)
          ? "workspace"
          : recentSet.has(canonical)
            ? "recent"
            : "discovered";
        await recordProject(canonical, source);
        // Do not descend inside a discovered project repo.
        continue;
      }

      if (depth < 2) {
        await scanDir(canonical, depth + 1);
      }
    }
  };

  for (const base of searchBases) {
    if (discovered.size >= maxResults) break;
    await scanDir(base, 1);
  }

  const sourceRank: Record<DiscoveredProject["source"], number> = {
    workspace: 0,
    recent: 1,
    discovered: 2,
  };

  const sorted = Array.from(discovered.values())
    .sort((a, b) => {
      const rankDiff = sourceRank[a.source] - sourceRank[b.source];
      if (rankDiff !== 0) return rankDiff;
      const timeDiff = Date.parse(b.modifiedAt) - Date.parse(a.modifiedAt);
      if (!Number.isNaN(timeDiff) && timeDiff !== 0) return timeDiff;
      return a.name.localeCompare(b.name);
    })
    .slice(0, maxResults);

  discoveryCache = {
    key: cacheKey,
    expiresAt: Date.now() + DISCOVERY_CACHE_TTL_MS,
    projects: sorted,
  };

  return sorted.map((p) => ({ ...p, markers: [...p.markers] }));
}

export function canUseNativeFolderPicker(): boolean {
  return process.platform === "darwin";
}

export async function pickNativeFolderMacOS(
  defaultLocation?: string,
): Promise<{ cancelled: boolean; path?: string }> {
  if (!canUseNativeFolderPicker()) {
    throw new Error(
      "Native folder picker is currently supported on macOS only.",
    );
  }

  let script =
    'POSIX path of (choose folder with prompt "Select a project folder for Intent Bridge")';
  if (defaultLocation) {
    const validDefault = tryValidateProjectRoot(defaultLocation);
    if (validDefault) {
      const escaped = validDefault
        .replace(/\\/g, "\\\\")
        .replace(/"/g, '\\"');
      script = `POSIX path of (choose folder with prompt "Select a project folder for Intent Bridge" default location POSIX file "${escaped}")`;
    }
  }

  try {
    const { stdout } = await execFileAsync("osascript", ["-e", script], {
      timeout: PICKER_TIMEOUT_MS,
      encoding: "utf8",
    });
    const selected = stdout.trim().replace(/\/+$/, "") || "/";
    return { cancelled: false, path: selected };
  } catch (err) {
    const message =
      err instanceof Error
        ? `${err.message} ${String((err as { stderr?: unknown }).stderr ?? "")}`
        : String(err);
    // macOS AppleScript error -128 means the user clicked Cancel.
    if (/-128|User canceled/i.test(message)) {
      return { cancelled: true };
    }
    throw new Error(`Could not open folder picker: ${message.trim()}`);
  }
}
