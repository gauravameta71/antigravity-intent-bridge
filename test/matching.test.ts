import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  matchCandidateFiles,
  matchGlossaryEntries,
} from "../src/server/matching.js";
import type { GlossaryEntry } from "../src/shared/types.js";

function makeEntry(
  overrides: Partial<GlossaryEntry> & Pick<GlossaryEntry, "id" | "rawPhrase">,
): GlossaryEntry {
  return {
    engineeringMeaning: "Normalized engineering meaning",
    kind: "phrase",
    scope: "global",
    createdAt: "2026-12-25T00:00:00.000Z",
    updatedAt: "2026-12-25T00:00:00.000Z",
    ...overrides,
  };
}

describe("matchCandidateFiles", () => {
  it("ranks src/auth/login.ts above src/billing/invoice.ts for misspelled rage prompt", () => {
    const files = [
      "src/billing/invoice.ts",
      "src/settings/profile.ts",
      "src/auth/login.ts",
      "src/auth/logout.ts",
      "src/ui/button.tsx",
    ];

    const ranked = matchCandidateFiles(
      "wtf this authh logn thing is brokn again",
      files,
    );

    assert.ok(ranked.length >= 1, "expected at least one matched file");
    assert.equal(ranked[0], "src/auth/login.ts");
    const invoiceIdx = ranked.indexOf("src/billing/invoice.ts");
    assert.ok(
      invoiceIdx === -1 || ranked.indexOf("src/auth/login.ts") < invoiceIdx,
      "expected src/auth/login.ts to outrank src/billing/invoice.ts",
    );
  });

  it("matches camelCase segments, exact basenames, and respects default limit of 15", () => {
    const files = Array.from(
      { length: 25 },
      (_, i) => `src/auth/authHandler${i + 1}.ts`,
    );

    const defaultResult = matchCandidateFiles("auth handler", files);
    assert.equal(defaultResult.length, 15);

    const limitedResult = matchCandidateFiles("auth handler", files, 5);
    assert.equal(limitedResult.length, 5);

    assert.deepEqual(matchCandidateFiles("auth handler", files, 0), []);
  });

  it("returns exact basename matches first and deduplicates repeated paths", () => {
    const files = [
      "src/server/prompts.ts",
      "src/server/prompts.ts",
      "src/server/promptHelpers.ts",
      "src/billing/invoice.ts",
    ];

    const ranked = matchCandidateFiles("fix src/server/prompts.ts", files);
    assert.equal(ranked[0], "src/server/prompts.ts");
    assert.equal(
      ranked.filter((item) => item === "src/server/prompts.ts").length,
      1,
    );
  });

  it("does not falsely match short basenames or paths inside longer filenames", () => {
    const files = ["src/a.ts", "src/id.ts", "src/auth/login.ts"];
    const ranked = matchCandidateFiles(
      "fix login in beta.ts and valid.ts",
      files,
    );

    assert.equal(ranked[0], "src/auth/login.ts");
    assert.ok(!ranked.includes("src/a.ts"), "should not match src/a.ts inside beta.ts");
    assert.ok(!ranked.includes("src/id.ts"), "should not match src/id.ts inside valid.ts");
  });

  it("returns empty array for empty or unrelated input", () => {
    const files = ["src/billing/invoice.ts", "src/auth/login.ts"];
    assert.deepEqual(matchCandidateFiles("   ", files), []);
    assert.deepEqual(matchCandidateFiles("wtf is this thing again", files), []);
    assert.deepEqual(matchCandidateFiles("quantum teleportation", files), []);
  });
});

describe("matchGlossaryEntries", () => {
  it("matches exact phrases case-insensitively and fuzzy typos", () => {
    const entries: GlossaryEntry[] = [
      makeEntry({
        id: "g-1",
        rawPhrase: "exceptionally powerful system",
        engineeringMeaning: "high-reliability, composable architecture",
        kind: "phrase",
      }),
      makeEntry({
        id: "g-2",
        rawPhrase: "built insight panel",
        engineeringMeaning: "built-in side panel",
        kind: "typo",
      }),
      makeEntry({
        id: "g-3",
        rawPhrase: "billing invoice export",
        engineeringMeaning: "CSV/PDF invoice generator",
        kind: "phrase",
      }),
      makeEntry({
        id: "g-4",
        rawPhrase: "deploy pipeline",
        engineeringMeaning: "CI/CD release workflow",
        kind: "phrase",
      }),
    ];

    const matched = matchGlossaryEntries(
      "Make an excepcionally powerfull system inside the BUILT INSIGHT PANEL.",
      entries,
    );
    const ids = matched.map((entry) => entry.id);

    assert.ok(ids.includes("g-1"), "expected fuzzy typo phrase match for g-1");
    assert.ok(ids.includes("g-2"), "expected case-insensitive exact match for g-2");
    assert.ok(!ids.includes("g-3"), "should not match unrelated billing entry");
    assert.ok(!ids.includes("g-4"), "should not match unrelated deploy entry");
  });

  it("does not falsely match phrases with only one shared word or short substrings", () => {
    const entries: GlossaryEntry[] = [
      makeEntry({
        id: "g-system",
        rawPhrase: "exceptionally powerful system",
      }),
      makeEntry({
        id: "g-api",
        rawPhrase: "api",
      }),
      makeEntry({
        id: "g-ui",
        rawPhrase: "ui",
      }),
    ];

    const matched = matchGlossaryEntries(
      "This capital build is a completely broken system.",
      entries,
    );

    assert.deepEqual(matched, []);
  });

  it("handles exact and fuzzy single-word glossary typos", () => {
    const entries: GlossaryEntry[] = [
      makeEntry({
        id: "g-single",
        rawPhrase: "authentcation",
        engineeringMeaning: "authentication",
        kind: "typo",
      }),
      makeEntry({
        id: "g-unrelated",
        rawPhrase: "database migration",
        kind: "phrase",
      }),
    ];

    const matched = matchGlossaryEntries("fix authentication flow", entries);
    assert.deepEqual(
      matched.map((entry) => entry.id),
      ["g-single"],
    );
  });

  it("supports Unicode and mixed-language glossary phrases and file matching", () => {
    const entries: GlossaryEntry[] = [
      makeEntry({
        id: "g-hi",
        rawPhrase: "लॉगिन ठीक करो",
        engineeringMeaning: "Fix authentication login validation",
        kind: "phrase",
      }),
      makeEntry({
        id: "g-fr",
        rawPhrase: "résumé parser",
        engineeringMeaning: "CV/resume PDF extraction pipeline",
        kind: "phrase",
      }),
    ];

    const matchedHi = matchGlossaryEntries(
      "please यार लॉगिन ठीक करो जल्दी",
      entries,
    );
    assert.deepEqual(
      matchedHi.map((e) => e.id),
      ["g-hi"],
    );

    const matchedFr = matchGlossaryEntries(
      "update the résumé parser module",
      entries,
    );
    assert.deepEqual(
      matchedFr.map((e) => e.id),
      ["g-fr"],
    );

    const files = ["src/résumé/parser.ts", "src/billing/invoice.ts"];
    const ranked = matchCandidateFiles("fix résumé parser bug", files);
    assert.equal(ranked[0], "src/résumé/parser.ts");
  });
});
