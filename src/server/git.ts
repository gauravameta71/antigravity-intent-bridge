import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";

import type { GitSnapshot } from "../shared/types.js";
import { isExcludedPath, isSecretPath, redactText } from "./redaction.js";

const execFileAsync = promisify(execFile);

const MAX_GIT_BUFFER_BYTES = 2 * 1024 * 1024;
export const MAX_DIFF_BYTES = 16 * 1024;
const DIFF_TRUNCATION_MARKER = "\n... [diff truncated at 16 KB]";

const DIFF_EXCLUDE_PATHSPECS: readonly string[] = [
  ":(exclude,icase).env",
  ":(exclude,icase).env.*",
  ":(exclude,icase)**/.env",
  ":(exclude,icase)**/.env.*",
  ":(exclude,icase)*.pem",
  ":(exclude,icase)**/*.pem",
  ":(exclude,icase)*.key",
  ":(exclude,icase)**/*.key",
  ":(exclude,icase)*.p12",
  ":(exclude,icase)**/*.p12",
  ":(exclude,icase)*.pfx",
  ":(exclude,icase)**/*.pfx",
  ":(exclude,icase)*.keystore",
  ":(exclude,icase)**/*.keystore",
  ":(exclude,icase)*.jks",
  ":(exclude,icase)**/*.jks",
  ":(exclude,icase)id_rsa*",
  ":(exclude,icase)**/id_rsa*",
  ":(exclude,icase)id_ed25519*",
  ":(exclude,icase)**/id_ed25519*",
  ":(exclude,icase)*secret*",
  ":(exclude,icase)**/*secret*",
  ":(exclude,icase)*credential*",
  ":(exclude,icase)**/*credential*",
  ":(exclude,icase)token.json",
  ":(exclude,icase)**/token.json",
  ":(exclude,icase)service-account*.json",
  ":(exclude,icase)**/service-account*.json",
  ":(exclude,icase)secrets/**",
  ":(exclude,icase)**/secrets/**",
  ":(exclude,icase)secret/**",
  ":(exclude,icase)**/secret/**",
  ":(exclude,icase)credentials/**",
  ":(exclude,icase)**/credentials/**",
  ":(exclude,icase)credential/**",
  ":(exclude,icase)**/credential/**",
  ":(exclude,icase)node_modules/**",
  ":(exclude,icase)dist/**",
  ":(exclude,icase)build/**",
  ":(exclude,icase)out/**",
  ":(exclude,icase).next/**",
  ":(exclude,icase).turbo/**",
  ":(exclude,icase).dart_tool/**",
  ":(exclude,icase)Pods/**",
  ":(exclude,icase)DerivedData/**",
  ":(exclude,icase)coverage/**",
  ":(exclude,icase)__pycache__/**",
  ":(exclude,icase).venv/**",
  ":(exclude,icase)package-lock.json",
  ":(exclude,icase)pnpm-lock.yaml",
  ":(exclude,icase)yarn.lock",
  ":(exclude,icase)Cargo.lock",
];

function emptyGitSnapshot(): GitSnapshot {
  return {
    isGitRepo: false,
    branch: null,
    head: null,
    dirtyFiles: [],
    recentCommits: [],
    diffExcerpt: "",
  };
}

function isAppleDouble(relPath: string): boolean {
  return path.posix.basename(relPath.replace(/\\/g, "/")).startsWith("._");
}

function isDisallowedPath(relPath: string): boolean {
  const normalized = relPath.replace(/\\/g, "/");
  return (
    isSecretPath(normalized) ||
    isExcludedPath(normalized) ||
    isAppleDouble(normalized)
  );
}

const SAFE_GIT_CONFIG_ARGS: readonly string[] = [
  "-c",
  "core.fsmonitor=false",
  "-c",
  "diff.external=",
];

async function runGit(
  projectRoot: string,
  args: string[],
  allowMaxBufferFallback = false,
): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync(
      "git",
      [...SAFE_GIT_CONFIG_ARGS, ...args],
      {
        cwd: projectRoot,
        maxBuffer: MAX_GIT_BUFFER_BYTES,
        encoding: "utf8",
      },
    );
    return stdout;
  } catch (err) {
    if (allowMaxBufferFallback && err && typeof err === "object") {
      const code = (err as { code?: unknown }).code;
      if (code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
        const partial = (err as { stdout?: unknown }).stdout;
        if (typeof partial === "string") return partial;
        if (Buffer.isBuffer(partial)) return partial.toString("utf8");
      }
    }
    return null;
  }
}

export function truncateUtf8Bytes(
  input: string,
  maxBytes: number,
  marker: string,
): string {
  if (Buffer.byteLength(input, "utf8") <= maxBytes) {
    return input;
  }

  const markerBytes = Buffer.byteLength(marker, "utf8");
  if (markerBytes >= maxBytes) {
    return sliceUtf8Safe(marker, maxBytes);
  }

  const budget = maxBytes - markerBytes;
  let head = sliceUtf8Safe(input, budget);

  const lastNewline = head.lastIndexOf("\n");
  if (lastNewline >= 0) {
    const candidate = head.slice(0, lastNewline);
    if (Buffer.byteLength(candidate, "utf8") >= budget * 0.5) {
      head = candidate;
    }
  }

  return `${head}${marker}`;
}

function sliceUtf8Safe(input: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  const buf = Buffer.from(input, "utf8");
  if (buf.length <= maxBytes) return input;

  let end = maxBytes;
  // Backtrack out of any trailing UTF-8 continuation bytes (10xxxxxx).
  while (end > 0 && (buf[end] & 0xc0) === 0x80) {
    end -= 1;
  }
  return buf.subarray(0, end).toString("utf8");
}

function unescapeGitQuoted(quoted: string): string {
  const inner = quoted.slice(1, -1);
  const bytes: number[] = [];

  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch !== "\\") {
      const encoded = Buffer.from(ch, "utf8");
      for (const byte of encoded) bytes.push(byte);
      continue;
    }

    i += 1;
    if (i >= inner.length) break;
    const esc = inner[i];
    if (esc >= "0" && esc <= "7") {
      const octal = inner.slice(i, i + 3);
      if (/^[0-7]{3}$/.test(octal)) {
        bytes.push(Number.parseInt(octal, 8));
        i += 2;
        continue;
      }
    }
    switch (esc) {
      case "n":
        bytes.push(0x0a);
        break;
      case "r":
        bytes.push(0x0d);
        break;
      case "t":
        bytes.push(0x09);
        break;
      case "b":
        bytes.push(0x08);
        break;
      case "f":
        bytes.push(0x0c);
        break;
      case "v":
        bytes.push(0x0b);
        break;
      case "a":
        bytes.push(0x07);
        break;
      case "\\":
        bytes.push(0x5c);
        break;
      case '"':
        bytes.push(0x22);
        break;
      default: {
        const encoded = Buffer.from(esc, "utf8");
        for (const byte of encoded) bytes.push(byte);
      }
    }
  }

  return Buffer.from(bytes).toString("utf8");
}

function stripDiffPrefix(rawPath: string): string {
  let cleaned = rawPath.trim();
  if (cleaned.startsWith('"') && cleaned.endsWith('"') && cleaned.length >= 2) {
    cleaned = unescapeGitQuoted(cleaned);
  }
  if (cleaned === "/dev/null") return "";
  if (cleaned.startsWith("a/") || cleaned.startsWith("b/")) {
    return cleaned.slice(2);
  }
  return cleaned;
}

function readNextGitToken(
  input: string,
  start: number,
): { token: string; next: number } | null {
  let i = start;
  while (i < input.length && input[i] === " ") i += 1;
  if (i >= input.length) return null;

  if (input[i] === '"') {
    let j = i + 1;
    while (j < input.length) {
      if (input[j] === "\\") {
        j += 2;
        continue;
      }
      if (input[j] === '"') {
        return { token: input.slice(i, j + 1), next: j + 1 };
      }
      j += 1;
    }
    return null;
  }

  const space = input.indexOf(" ", i);
  if (space === -1) {
    return { token: input.slice(i), next: input.length };
  }
  return { token: input.slice(i, space), next: space };
}

function extractPathsFromDiffHeaderLine(headerLine: string): string[] {
  const rest = headerLine.slice("diff --git ".length);
  if (!rest) return [];

  // Quoted header paths can be tokenized unambiguously.
  if (rest.startsWith('"')) {
    const first = readNextGitToken(rest, 0);
    if (first) {
      const second = readNextGitToken(rest, first.next);
      if (second && second.next === rest.length) {
        const left = stripDiffPrefix(first.token);
        const right = stripDiffPrefix(second.token);
        return [left, right].filter(Boolean);
      }
    }
  } else if (rest.includes(' "b/')) {
    const candidates: string[] = [];
    let searchFrom = 0;
    while (searchFrom < rest.length) {
      const splitIdx = rest.indexOf(' "b/', searchFrom);
      if (splitIdx === -1) break;
      const left = stripDiffPrefix(rest.slice(0, splitIdx));
      const second = readNextGitToken(rest, splitIdx + 1);
      if (second && second.next === rest.length) {
        const right = stripDiffPrefix(second.token);
        if (left) candidates.push(left);
        if (right) candidates.push(right);
      }
      searchFrom = splitIdx + 1;
    }
    if (candidates.length > 0) {
      return candidates;
    }
  }

  // Unquoted paths may contain spaces. Check exact midpoint first, then
  // conservatively collect every possible `a/... b/...` split so a secret
  // filename with spaces can never hide behind an ambiguous split.
  const paths: string[] = [];
  if (rest.startsWith("a/")) {
    const mid = Math.floor((rest.length - 1) / 2);
    if (
      rest[mid] === " " &&
      rest.slice(0, mid) === `a/${rest.slice(mid + 3)}` &&
      rest.slice(mid + 1, mid + 3) === "b/"
    ) {
      return [rest.slice(2, mid)];
    }

    let searchFrom = 2;
    while (searchFrom < rest.length) {
      const idx = rest.indexOf(" b/", searchFrom);
      if (idx === -1) break;
      const left = rest.slice(2, idx);
      const right = rest.slice(idx + 3);
      if (left) paths.push(left);
      if (right) paths.push(right);
      searchFrom = idx + 3;
    }
  }

  return paths;
}

function extractHunkPaths(hunk: string): string[] {
  const lines = hunk.split(/\r?\n/);
  const paths: string[] = [];

  if (lines[0]?.startsWith("diff --git ")) {
    paths.push(...extractPathsFromDiffHeaderLine(lines[0]));
  }

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith("@@") || line.startsWith("GIT binary patch")) {
      break;
    }
    if (line.startsWith("--- ")) {
      const p = stripDiffPrefix(line.slice(4));
      if (p) paths.push(p);
    } else if (line.startsWith("+++ ")) {
      const p = stripDiffPrefix(line.slice(4));
      if (p) paths.push(p);
    } else if (line.startsWith("rename from ")) {
      const p = stripDiffPrefix(line.slice("rename from ".length));
      if (p) paths.push(p);
    } else if (line.startsWith("rename to ")) {
      const p = stripDiffPrefix(line.slice("rename to ".length));
      if (p) paths.push(p);
    } else if (line.startsWith("copy from ")) {
      const p = stripDiffPrefix(line.slice("copy from ".length));
      if (p) paths.push(p);
    } else if (line.startsWith("copy to ")) {
      const p = stripDiffPrefix(line.slice("copy to ".length));
      if (p) paths.push(p);
    } else if (line.startsWith("Binary files ")) {
      const match = /^Binary files (.+) and (.+) differ$/.exec(line);
      if (match) {
        const left = stripDiffPrefix(match[1]);
        const right = stripDiffPrefix(match[2]);
        if (left) paths.push(left);
        if (right) paths.push(right);
      }
      break;
    }
  }

  return paths;
}

export function filterDiffHunks(rawDiff: string): string {
  if (!rawDiff) return "";
  const chunks = rawDiff.split(/(?=^diff --git )/m);
  const kept: string[] = [];

  for (const chunk of chunks) {
    if (!chunk.startsWith("diff --git ")) {
      continue;
    }
    const paths = extractHunkPaths(chunk);
    // Fail closed if header paths cannot be extracted or if any path is disallowed.
    if (paths.length === 0 || paths.some((p) => isDisallowedPath(p))) {
      continue;
    }
    kept.push(chunk);
  }

  return kept.join("");
}

function parseBranchHeader(header: string): string | null {
  const line = header.startsWith("## ") ? header.slice(3).trim() : header.trim();
  if (!line) return null;

  const unbornPrefix = "No commits yet on ";
  if (line.startsWith(unbornPrefix)) {
    return line.slice(unbornPrefix.length).trim() || null;
  }
  const initialPrefix = "Initial commit on ";
  if (line.startsWith(initialPrefix)) {
    return line.slice(initialPrefix.length).trim() || null;
  }
  if (line.startsWith("HEAD (no branch)")) {
    return "HEAD";
  }

  const remoteSep = line.indexOf("...");
  const branchName = (remoteSep >= 0 ? line.slice(0, remoteSep) : line)
    .split(" ")[0]
    ?.trim();
  return branchName || null;
}

function parsePorcelainStatus(rawStatus: string): {
  branch: string | null;
  dirtyFiles: string[];
} {
  let branch: string | null = null;
  const dirty = new Set<string>();
  const parts = rawStatus.split("\0");

  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (!entry) continue;

    if (entry.startsWith("## ")) {
      branch = parseBranchHeader(entry);
      continue;
    }

    if (entry.length < 4) continue;
    const xy = entry.slice(0, 2);
    const filePath = entry.slice(3).replace(/\\/g, "/");
    let skipEntry = isDisallowedPath(filePath);

    if (xy[0] === "R" || xy[0] === "C" || xy[1] === "R" || xy[1] === "C") {
      const oldPath = (parts[i + 1] ?? "").replace(/\\/g, "/");
      i += 1;
      if (oldPath && isDisallowedPath(oldPath)) {
        skipEntry = true;
      }
    }

    if (!skipEntry && filePath) {
      dirty.add(filePath);
    }
  }

  return {
    branch,
    dirtyFiles: Array.from(dirty).sort(),
  };
}

export async function readGitSnapshot(projectRoot: string): Promise<GitSnapshot> {
  const insideWorkTree = await runGit(projectRoot, [
    "rev-parse",
    "--is-inside-work-tree",
  ]);
  if (insideWorkTree?.trim() !== "true") {
    return emptyGitSnapshot();
  }

  const [headRaw, statusRaw, logRaw] = await Promise.all([
    runGit(projectRoot, ["rev-parse", "HEAD"]),
    runGit(projectRoot, ["status", "--porcelain=v1", "-b", "-z", "-uall"]),
    runGit(projectRoot, ["log", "-n", "10", "--format=%h %s"]),
  ]);

  const head = headRaw?.trim() || null;
  const { branch: statusBranch, dirtyFiles } = parsePorcelainStatus(
    statusRaw ?? "",
  );
  const branch =
    statusBranch ??
    (head !== null
      ? (await runGit(projectRoot, ["rev-parse", "--abbrev-ref", "HEAD"]))?.trim() ||
        null
      : null);

  const recentCommits = (logRaw ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => redactText(line));

  let rawDiff = "";
  if (head !== null) {
    rawDiff =
      (await runGit(
        projectRoot,
        [
          "-c",
          "core.quotepath=false",
          "diff",
          "--no-ext-diff",
          "--no-textconv",
          "HEAD",
          "--",
          ".",
          ...DIFF_EXCLUDE_PATHSPECS,
        ],
        true,
      )) ?? "";
  } else {
    const [stagedDiff, unstagedDiff] = await Promise.all([
      runGit(
        projectRoot,
        [
          "-c",
          "core.quotepath=false",
          "diff",
          "--no-ext-diff",
          "--no-textconv",
          "--cached",
          "--",
          ".",
          ...DIFF_EXCLUDE_PATHSPECS,
        ],
        true,
      ),
      runGit(
        projectRoot,
        [
          "-c",
          "core.quotepath=false",
          "diff",
          "--no-ext-diff",
          "--no-textconv",
          "--",
          ".",
          ...DIFF_EXCLUDE_PATHSPECS,
        ],
        true,
      ),
    ]);
    rawDiff = [stagedDiff ?? "", unstagedDiff ?? ""].filter(Boolean).join("");
  }

  const filteredDiff = filterDiffHunks(rawDiff);
  const redactedDiff = redactText(filteredDiff);
  const diffExcerpt = truncateUtf8Bytes(
    redactedDiff,
    MAX_DIFF_BYTES,
    DIFF_TRUNCATION_MARKER,
  );

  return {
    isGitRepo: true,
    branch,
    head,
    dirtyFiles,
    recentCommits,
    diffExcerpt,
  };
}
