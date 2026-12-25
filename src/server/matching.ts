import type { GlossaryEntry } from "../shared/types.js";

const STOPWORDS = new Set([
  "a",
  "about",
  "again",
  "already",
  "an",
  "and",
  "are",
  "at",
  "be",
  "been",
  "being",
  "bro",
  "but",
  "by",
  "can",
  "could",
  "damn",
  "did",
  "do",
  "does",
  "for",
  "from",
  "had",
  "has",
  "have",
  "hell",
  "her",
  "here",
  "his",
  "how",
  "i",
  "in",
  "into",
  "is",
  "it",
  "its",
  "just",
  "like",
  "me",
  "my",
  "no",
  "not",
  "now",
  "of",
  "on",
  "or",
  "our",
  "please",
  "pls",
  "plz",
  "really",
  "should",
  "so",
  "still",
  "stuff",
  "that",
  "the",
  "their",
  "them",
  "there",
  "they",
  "thing",
  "this",
  "to",
  "too",
  "us",
  "very",
  "was",
  "we",
  "were",
  "what",
  "when",
  "where",
  "why",
  "will",
  "with",
  "would",
  "wtf",
  "yes",
  "you",
  "your",
]);

const GENERIC_EXTENSIONS = new Set([
  "c",
  "cc",
  "cjs",
  "cpp",
  "css",
  "go",
  "h",
  "hpp",
  "html",
  "java",
  "js",
  "json",
  "jsx",
  "md",
  "mjs",
  "py",
  "rb",
  "rs",
  "scss",
  "sh",
  "sql",
  "svg",
  "toml",
  "ts",
  "tsx",
  "txt",
  "xml",
  "yaml",
  "yml",
]);

function normalizeSlashes(input: string): string {
  return input.replace(/\\/g, "/");
}

function splitCamelCase(input: string): string {
  return input
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2");
}

function normalizePhrase(input: string): string {
  return splitCamelCase(input)
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function tokenize(input: string): string[] {
  const normalized = normalizePhrase(input);
  return normalized ? normalized.split(" ") : [];
}

function trigramCounts(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  const padded = `^${text}$`;
  if (padded.length < 3) {
    counts.set(padded, 1);
    return counts;
  }
  for (let i = 0; i <= padded.length - 3; i += 1) {
    const gram = padded.slice(i, i + 3);
    counts.set(gram, (counts.get(gram) ?? 0) + 1);
  }
  return counts;
}

function trigramDice(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;

  const gramsA = trigramCounts(a);
  const gramsB = trigramCounts(b);
  let totalA = 0;
  let totalB = 0;
  let overlap = 0;

  for (const count of gramsA.values()) totalA += count;
  for (const count of gramsB.values()) totalB += count;
  for (const [gram, countA] of gramsA) {
    const countB = gramsB.get(gram);
    if (countB) {
      overlap += Math.min(countA, countB);
    }
  }

  return totalA + totalB === 0 ? 0 : (2 * overlap) / (totalA + totalB);
}

function tokenSimilarity(query: string, target: string): number {
  if (!query || !target) return 0;
  if (query === target) return 1;

  const minLen = Math.min(query.length, target.length);
  const maxLen = Math.max(query.length, target.length);

  let prefixScore = 0;
  if (minLen >= 3 && (target.startsWith(query) || query.startsWith(target))) {
    prefixScore = 0.55 + 0.35 * (minLen / maxLen);
  }

  const dice = trigramDice(query, target);
  const diceScore = dice >= 0.38 ? dice : 0;

  return Math.max(prefixScore, diceScore);
}

interface ParsedFilePath {
  original: string;
  lowerPath: string;
  lowerBaseWithExt: string;
  dirTokens: string[];
  baseTokens: string[];
  joinedBase: string;
  extToken: string | null;
}

function parseFilePath(filePath: string): ParsedFilePath {
  const normalized = normalizeSlashes(filePath).replace(/^\.\//, "");
  const lowerPath = normalized.toLowerCase();
  const segments = normalized.split("/").filter(Boolean);
  const rawBase = segments.at(-1) ?? normalized;
  const lowerBaseWithExt = rawBase.toLowerCase();

  const lastDot = rawBase.lastIndexOf(".");
  const hasExt = lastDot > 0 && lastDot < rawBase.length - 1;
  const stem = hasExt ? rawBase.slice(0, lastDot) : rawBase;
  const extToken = hasExt ? rawBase.slice(lastDot + 1).toLowerCase() : null;

  const dirTokens = segments.slice(0, -1).flatMap((segment) => tokenize(segment));
  const baseTokens = tokenize(stem);
  const joinedBase = baseTokens.join("");

  return {
    original: filePath,
    lowerPath,
    lowerBaseWithExt,
    dirTokens,
    baseTokens,
    joinedBase,
    extToken,
  };
}

function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function hasBoundedMatch(
  haystack: string,
  needle: string,
  leadingBoundaryClass: string,
): boolean {
  const pattern = new RegExp(
    `(^|[^${leadingBoundaryClass}])${escapeRegExp(needle)}($|[^\\p{L}\\p{N}_.-])`,
    "u",
  );
  return pattern.test(haystack);
}

function scoreFile(
  rawLower: string,
  queryTokens: string[],
  parsed: ParsedFilePath,
): number {
  let score = 0;

  if (
    parsed.lowerPath &&
    hasBoundedMatch(rawLower, parsed.lowerPath, "\\p{L}\\p{N}_./-")
  ) {
    score += 10;
  } else if (
    parsed.lowerBaseWithExt.length >= 4 &&
    hasBoundedMatch(rawLower, parsed.lowerBaseWithExt, "\\p{L}\\p{N}_.-")
  ) {
    score += 6;
  }

  let matchedCount = 0;
  for (const query of queryTokens) {
    let best = 0;

    for (const token of parsed.baseTokens) {
      const sim = tokenSimilarity(query, token);
      if (sim > 0) {
        best = Math.max(best, sim * 1.25);
      }
    }

    if (parsed.joinedBase && parsed.joinedBase.length >= 4) {
      const sim = tokenSimilarity(query, parsed.joinedBase);
      if (sim > 0) {
        best = Math.max(best, sim * 1.15);
      }
    }

    for (const token of parsed.dirTokens) {
      const sim = tokenSimilarity(query, token);
      if (sim > 0) {
        best = Math.max(best, sim * 1.0);
      }
    }

    if (
      parsed.extToken &&
      !GENERIC_EXTENSIONS.has(parsed.extToken) &&
      query === parsed.extToken
    ) {
      best = Math.max(best, 0.7);
    }

    if (best > 0) {
      score += best;
      matchedCount += 1;
    }
  }

  // Slight token-overlap ratio bonus so multi-token matches outrank single-token hits.
  if (queryTokens.length > 0 && matchedCount > 0) {
    score += (matchedCount / queryTokens.length) * 0.5;
  }

  return score;
}

export function matchCandidateFiles(
  rawText: string,
  filePaths: string[],
  limit = 15,
): string[] {
  const maxItems = Number.isFinite(limit) ? Math.floor(limit) : 15;
  if (maxItems <= 0 || filePaths.length === 0) return [];

  const rawLower = normalizeSlashes(rawText).toLowerCase().trim();
  if (!rawLower) return [];

  const queryTokens = Array.from(
    new Set(
      tokenize(rawText).filter(
        (token) =>
          token.length >= 2 &&
          !STOPWORDS.has(token) &&
          !GENERIC_EXTENSIONS.has(token),
      ),
    ),
  );

  const seen = new Set<string>();
  const scored: Array<{ path: string; score: number }> = [];

  for (const filePath of filePaths) {
    if (!filePath || seen.has(filePath)) continue;
    seen.add(filePath);

    const parsed = parseFilePath(filePath);
    const score = scoreFile(rawLower, queryTokens, parsed);
    if (score > 0) {
      scored.push({ path: filePath, score });
    }
  }

  scored.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
  return scored.slice(0, maxItems).map((item) => item.path);
}

function scoreGlossaryEntry(
  paddedText: string,
  textTokens: string[],
  entry: GlossaryEntry,
): number {
  const normalizedEntry = normalizePhrase(entry.rawPhrase);
  if (!normalizedEntry) return 0;

  if (paddedText.includes(` ${normalizedEntry} `)) {
    // Prefer exact phrase matches, breaking ties toward more specific phrases.
    return 1 + Math.min(normalizedEntry.length, 100) / 1000;
  }

  const entryTokens = normalizedEntry.split(" ");
  if (entryTokens.length === 0 || textTokens.length === 0) return 0;

  // Guard short acronyms/words against noisy fuzzy matches.
  if (entryTokens.length === 1) {
    const target = entryTokens[0];
    if (target.length < 4) return 0;

    let best = 0;
    for (const token of textTokens) {
      if (token.length < 4) continue;
      const dice = trigramDice(token, target);
      const minLen = Math.min(token.length, target.length);
      const maxLen = Math.max(token.length, target.length);
      const prefix =
        token.startsWith(target) || target.startsWith(token)
          ? minLen / maxLen
          : 0;
      const sim = Math.max(dice, prefix >= 0.8 ? prefix : 0);
      if (sim >= 0.55) {
        best = Math.max(best, sim);
      }
    }
    return best;
  }

  if (normalizedEntry.length <= 5) return 0;

  const k = entryTokens.length;
  const windowSizes = Array.from(
    new Set([Math.max(1, k - 1), k, k + 1].filter((size) => size <= textTokens.length)),
  );
  const minMatchedTokens = Math.ceil(k * 0.67);
  let best = 0;

  for (const windowSize of windowSizes) {
    for (let start = 0; start <= textTokens.length - windowSize; start += 1) {
      const windowTokens = textTokens.slice(start, start + windowSize);
      const windowPhrase = windowTokens.join(" ");
      const phraseDice = trigramDice(windowPhrase, normalizedEntry);
      if (phraseDice < 0.6) continue;

      if (windowSize === k) {
        let tokenSum = 0;
        let matched = 0;
        for (let i = 0; i < k; i += 1) {
          const sim = tokenSimilarity(windowTokens[i], entryTokens[i]);
          tokenSum += sim;
          if (sim >= 0.42) matched += 1;
        }
        const avgTokenSim = tokenSum / k;
        if (matched >= minMatchedTokens && avgTokenSim >= 0.55) {
          best = Math.max(best, 0.55 * phraseDice + 0.45 * avgTokenSim);
        }
      } else if (phraseDice >= 0.72) {
        // Allows split/merged words such as "built in sight panel" vs "built insight panel".
        best = Math.max(best, phraseDice);
      }
    }
  }

  return best;
}

export function matchGlossaryEntries(
  rawText: string,
  entries: GlossaryEntry[],
): GlossaryEntry[] {
  const normalizedText = normalizePhrase(rawText);
  if (!normalizedText || entries.length === 0) return [];

  const paddedText = ` ${normalizedText} `;
  const textTokens = normalizedText.split(" ");
  const matched: Array<{ entry: GlossaryEntry; score: number; index: number }> = [];

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    const score = scoreGlossaryEntry(paddedText, textTokens, entry);
    if (score > 0) {
      matched.push({ entry, score, index: i });
    }
  }

  matched.sort((a, b) => b.score - a.score || a.index - b.index);
  return matched.map((item) => item.entry);
}
