import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const EXCLUDED_DIRS = new Set([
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
]);

const LOCKFILES = new Set([
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "cargo.lock",
]);

const BINARY_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".ico",
  ".bmp",
  ".tiff",
  ".avif",
  ".heic",
  ".mp4",
  ".mov",
  ".avi",
  ".mkv",
  ".webm",
  ".mp3",
  ".wav",
  ".flac",
  ".aac",
  ".ogg",
  ".m4a",
  ".zip",
  ".tar",
  ".gz",
  ".bz2",
  ".xz",
  ".7z",
  ".rar",
  ".pdf",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
  ".eot",
  ".bin",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".wasm",
  ".sqlite",
  ".db",
  ".class",
  ".jar",
  ".pyc",
  ".o",
  ".a",
]);

const SECRET_FILE_PATTERNS: RegExp[] = [
  /^\.env(\..+)?$/i,
  /\.(pem|key|p12|pfx|keystore|jks)$/i,
  /^id_(rsa|ed25519)/i,
  /secret/i,
  /credential/i,
  /^token\.json$/i,
  /^service-account.*\.json$/i,
];

const REDACTION_PATTERNS: Array<{ pattern: RegExp; replacement: string }> = [
  {
    pattern:
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replacement: "[REDACTED PRIVATE KEY]",
  },
  {
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*$/g,
    replacement: "[REDACTED PRIVATE KEY]",
  },
  {
    pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
    replacement: "[REDACTED]",
  },
  {
    pattern: /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{16,}\b/g,
    replacement: "[REDACTED]",
  },
  {
    pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}\b/g,
    replacement: "[REDACTED]",
  },
  {
    pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
    replacement: "[REDACTED]",
  },
  {
    pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g,
    replacement: "[REDACTED]",
  },
  {
    pattern: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g,
    replacement: "[REDACTED]",
  },
  {
    pattern: /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{10,}/gi,
    replacement: "$1[REDACTED]",
  },
  {
    pattern: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    replacement: "[REDACTED JWT]",
  },
  {
    pattern:
      /\b((?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis|rediss|amqp|amqps|mssql|ftp|sftp|https?):\/\/[^:\s/@]+:)([^@\s/]+)(@)/gi,
    replacement: "$1[REDACTED]$3",
  },
  {
    pattern: /\b(?:whsec|rk_live|rk_test|pk_live|pk_test|sk_live|sk_test)_[A-Za-z0-9_]{12,}\b/g,
    replacement: "[REDACTED]",
  },
  {
    pattern: /\bnpm_[A-Za-z0-9]{20,}\b/g,
    replacement: "[REDACTED]",
  },
  {
    pattern:
      /\b([A-Z0-9_]*(?:SECRET|PASSWORD|PASSWD|API_KEY|APIKEY|AUTH_TOKEN|ACCESS_TOKEN|PRIVATE_KEY|CLIENT_SECRET)[A-Z0-9_]*\s*[=:]\s*["']?)([^\s"'`;,]{8,})(["']?)/gi,
    replacement: "$1[REDACTED]$3",
  },
];

function normalizeSlashes(input: string): string {
  return input.replace(/\\/g, "/");
}

function tryRealpath(targetPath: string): string {
  try {
    return fs.realpathSync(targetPath);
  } catch {
    return path.resolve(targetPath);
  }
}

const IS_CASE_INSENSITIVE_FS =
  process.platform === "darwin" || process.platform === "win32";

function normalizeForComparison(targetPath: string): string {
  return IS_CASE_INSENSITIVE_FS ? targetPath.toLowerCase() : targetPath;
}

function isWithinOrEqual(candidate: string, base: string): boolean {
  const normCandidate = normalizeForComparison(candidate);
  const normBase = normalizeForComparison(base);
  const baseRoot = normalizeForComparison(path.parse(base).root);
  if (normBase === baseRoot) {
    return normCandidate === normBase || normCandidate.startsWith(normBase);
  }
  return (
    normCandidate === normBase ||
    normCandidate.startsWith(normBase + path.sep)
  );
}

export function isSecretPath(relPath: string): boolean {
  const normalized = normalizeSlashes(relPath).trim();
  if (!normalized) return false;

  const lower = normalized.toLowerCase();
  const homeConfig = normalizeSlashes(
    path.join(os.homedir(), ".gemini", "config", "config.json"),
  ).toLowerCase();

  if (
    lower === homeConfig ||
    lower.endsWith("/.gemini/config/config.json") ||
    lower === ".gemini/config/config.json"
  ) {
    return true;
  }

  const segments = normalized.split("/").filter(Boolean);
  const basename = segments.at(-1) ?? "";
  if (SECRET_FILE_PATTERNS.some((pattern) => pattern.test(basename))) {
    return true;
  }

  return segments
    .slice(0, -1)
    .some((segment) => /^(secrets?|credentials?)$/i.test(segment));
}

export function isExcludedPath(relPath: string): boolean {
  const normalized = normalizeSlashes(relPath).replace(/^\.\//, "").trim();
  if (!normalized) return true;
  if (isSecretPath(normalized)) return true;

  const segments = normalized.split("/").filter(Boolean);
  if (segments.some((segment) => EXCLUDED_DIRS.has(segment.toLowerCase()))) {
    return true;
  }

  const basename = (segments.at(-1) ?? "").toLowerCase();
  if (LOCKFILES.has(basename)) {
    return true;
  }

  const ext = path.posix.extname(basename);
  return BINARY_EXTENSIONS.has(ext);
}

export function redactText(text: string): string {
  let output = text;
  for (const { pattern, replacement } of REDACTION_PATTERNS) {
    output = output.replace(pattern, replacement);
  }
  return output;
}

export function validateProjectRoot(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed) {
    throw new Error("Project root path cannot be empty.");
  }

  const resolved = path.resolve(trimmed);
  let stats: fs.Stats;
  try {
    stats = fs.statSync(resolved);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      throw new Error(`Project root directory does not exist: ${rawPath}`);
    }
    throw new Error(`Unable to access project root directory: ${rawPath}`);
  }

  if (!stats.isDirectory()) {
    throw new Error(`Project root must be a directory: ${rawPath}`);
  }

  const canonical = fs.realpathSync(resolved);
  const canonicalStats = fs.statSync(canonical);
  if (!canonicalStats.isDirectory()) {
    throw new Error(`Project root must resolve to a directory: ${rawPath}`);
  }

  const filesystemRoot = path.parse(canonical).root;
  if (
    normalizeForComparison(canonical) === normalizeForComparison(filesystemRoot)
  ) {
    throw new Error("Refusing to watch the filesystem root directory.");
  }

  const canonicalHome = tryRealpath(os.homedir());
  if (
    normalizeForComparison(canonical) === normalizeForComparison(canonicalHome)
  ) {
    throw new Error("Refusing to watch the home directory directly.");
  }

  const geminiConfigCandidates = [
    tryRealpath(path.join(os.homedir(), ".gemini", "config")),
    path.resolve(canonicalHome, ".gemini", "config"),
  ];
  if (
    geminiConfigCandidates.some((configDir) =>
      isWithinOrEqual(canonical, configDir),
    )
  ) {
    throw new Error("Refusing to watch ~/.gemini/config or its subdirectories.");
  }

  return canonical;
}

export function verifyChildPath(
  projectRoot: string,
  relPath: string,
): { safe: boolean; exists: boolean; resolved?: string } {
  if (!relPath || relPath.includes("\0") || path.isAbsolute(relPath)) {
    return { safe: false, exists: false };
  }

  let canonicalRoot: string;
  try {
    canonicalRoot = fs.realpathSync(projectRoot);
  } catch {
    return { safe: false, exists: false };
  }

  const candidate = path.resolve(canonicalRoot, relPath);
  if (!isWithinOrEqual(candidate, canonicalRoot)) {
    return { safe: false, exists: false };
  }

  let existsAsEntry = false;
  try {
    fs.lstatSync(candidate);
    existsAsEntry = true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOENT" && code !== "ENOTDIR") {
      return { safe: false, exists: false };
    }
  }

  if (existsAsEntry) {
    try {
      const realCandidate = fs.realpathSync(candidate);
      if (!isWithinOrEqual(realCandidate, canonicalRoot)) {
        return { safe: false, exists: false };
      }
      return { safe: true, exists: true, resolved: realCandidate };
    } catch {
      return { safe: false, exists: false };
    }
  }

  // Target does not exist yet: verify nearest existing ancestor stays inside root
  // so paths through a symlinked directory pointing outside root are rejected.
  let ancestor = path.dirname(candidate);
  while (true) {
    try {
      const realAncestor = fs.realpathSync(ancestor);
      if (!isWithinOrEqual(realAncestor, canonicalRoot)) {
        return { safe: false, exists: false };
      }
      return { safe: true, exists: false, resolved: candidate };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") {
        return { safe: false, exists: false };
      }
      const parent = path.dirname(ancestor);
      if (parent === ancestor) {
        return { safe: false, exists: false };
      }
      ancestor = parent;
    }
  }
}
