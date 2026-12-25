import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";

import type {
  DraftRecord,
  GoldfishMode,
  PrepareTranslationInput,
  ReferencedFile,
  SaveGoldfishPayload,
  SaveTranslationPayload,
  TranslationDepth,
  TranslationResult,
  UiDraftRecord,
} from "../shared/types.js";
import { ConversationArchiver } from "./archive.js";
import { WatcherManager } from "./elephant.js";
import { matchCandidateFiles, matchGlossaryEntries } from "./matching.js";
import {
  buildActiveChatFallbackPrompt,
  buildContextPackPrompt,
  buildGoldfishAuditPrompt,
  buildTranslatorPrompt,
} from "./prompts.js";
import { isSecretPath, redactText, verifyChildPath } from "./redaction.js";
import { Store } from "./storage.js";

const MAX_RAW_TEXT_BYTES = 32 * 1024;
const MAX_SENIOR_PROMPT_BYTES = 32 * 1024;
const MAX_SUMMARY_BYTES = 2 * 1024;
const MAX_CORRECTED_INPUT_BYTES = 8 * 1024;
const MAX_CHANGE_SUMMARY_BYTES = 4 * 1024;
const MAX_REFERENCED_FILES = 40;
const MAX_GOLDFISH_FINDINGS = 20;
const MAX_CLARIFYING_QUESTIONS = 3;
const MAX_SUGGESTED_GLOSSARY = 10;

const utf8Bytes = (value: string): number => Buffer.byteLength(value, "utf8");

function boundedUtf8String(label: string, maxBytes: number, allowEmpty = false) {
  const base = z.string().trim();
  const nonEmpty = allowEmpty ? base : base.min(1, `${label} must not be empty`);
  return nonEmpty.refine((value) => utf8Bytes(value) <= maxBytes, {
    message: `${label} exceeds maximum size of ${Math.round(maxBytes / 1024)} KB (UTF-8)`,
  });
}

const TranslationDepthSchema = z.enum([
  "match_scope",
  "quick_fix",
  "senior_spec",
  "architecture",
]);

const GoldfishModeSchema = z.enum(["auto", "deep", "off"]);

const ScopeLabelSchema = z.enum([
  "Quick Fix",
  "Feature",
  "Refactor",
  "Architecture",
  "Debug",
  "Review",
]);

const ConfidenceLevelSchema = z.enum(["high", "medium", "low"]);

const GoldfishFindingSchema = z.object({
  severity: z.enum(["Blocker", "Major", "Nit"]),
  lens: z.enum(["clarity", "design", "readiness"]),
  note: z.string().trim().min(1).max(2048),
});

const ClarifyingQuestionSchema = z.object({
  question: z.string().trim().min(1).max(1024),
  options: z.array(z.string().trim().min(1).max(256)).max(8),
});

const SuggestedGlossaryEntrySchema = z.object({
  rawPhrase: z.string().trim().min(1).max(256),
  engineeringMeaning: z.string().trim().min(1).max(1024),
  kind: z.enum(["phrase", "typo"]),
});

const ReferencedFileInputSchema = z.object({
  path: z.string().trim().min(1).max(1024),
  reason: z.string().trim().max(1024),
});

const PrepareTranslationInputSchema = z.object({
  projectId: z.string().trim().min(1).max(128),
  rawText: boundedUtf8String("rawText", MAX_RAW_TEXT_BYTES),
  depth: TranslationDepthSchema.optional(),
  goldfishMode: GoldfishModeSchema.optional(),
  replyToDraftId: z.string().trim().min(1).max(128).optional(),
  activeWorkspaceRoot: z.string().trim().min(1).max(4096).optional(),
});

const SaveTranslationPayloadSchema = z.object({
  draftId: z.string().trim().min(1).max(128),
  callbackToken: z.string().min(1).max(256),
  understoodSummary: boundedUtf8String("understoodSummary", MAX_SUMMARY_BYTES),
  correctedInput: boundedUtf8String("correctedInput", MAX_CORRECTED_INPUT_BYTES),
  scopeLabel: ScopeLabelSchema,
  seniorPrompt: boundedUtf8String("seniorPrompt", MAX_SENIOR_PROMPT_BYTES),
  referencedFiles: z
    .array(ReferencedFileInputSchema)
    .max(MAX_REFERENCED_FILES)
    .optional()
    .default([]),
  changeSummary: boundedUtf8String(
    "changeSummary",
    MAX_CHANGE_SUMMARY_BYTES,
    true,
  )
    .optional()
    .default(""),
  goldfishFindings: z
    .array(GoldfishFindingSchema)
    .max(MAX_GOLDFISH_FINDINGS)
    .optional()
    .default([]),
  clarifyingQuestions: z
    .array(ClarifyingQuestionSchema)
    .max(MAX_CLARIFYING_QUESTIONS)
    .optional()
    .default([]),
  suggestedGlossaryEntries: z
    .array(SuggestedGlossaryEntrySchema)
    .max(MAX_SUGGESTED_GLOSSARY)
    .optional()
    .default([]),
  confidence: ConfidenceLevelSchema.optional().default("medium"),
});

const SaveGoldfishPayloadSchema = z.object({
  draftId: z.string().trim().min(1).max(128),
  callbackToken: z.string().min(1).max(256),
  goldfishFindings: z
    .array(GoldfishFindingSchema)
    .max(MAX_GOLDFISH_FINDINGS)
    .optional()
    .default([]),
  clarifyingQuestions: z
    .array(ClarifyingQuestionSchema)
    .max(MAX_CLARIFYING_QUESTIONS)
    .optional(),
});

const SeniorPromptUpdateSchema = boundedUtf8String(
  "seniorPrompt",
  MAX_SENIOR_PROMPT_BYTES,
);

function formatZodError(error: z.ZodError, context: string): string {
  const details = error.issues
    .map((issue) => {
      const field = issue.path.length > 0 ? issue.path.join(".") : "payload";
      return `${field}: ${issue.message}`;
    })
    .join("; ");
  return `Invalid ${context}: ${details}`;
}

function generateToken(exclude?: string): string {
  let token = crypto.randomBytes(16).toString("hex");
  while (exclude && token === exclude) {
    token = crypto.randomBytes(16).toString("hex");
  }
  return token;
}

function tokensEqual(provided: string, expected: string | undefined): boolean {
  if (!provided || !expected) {
    return false;
  }
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) {
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

function tryRealpath(targetPath: string): string {
  try {
    return fs.realpathSync(targetPath);
  } catch {
    return path.resolve(targetPath);
  }
}

function isVerifiedProjectFile(projectRoot: string, relPath: string): boolean {
  if (isSecretPath(relPath)) {
    return false;
  }
  const check = verifyChildPath(projectRoot, relPath);
  if (!check.safe || !check.exists || !check.resolved) {
    return false;
  }
  const canonicalRoot = tryRealpath(projectRoot);
  const resolvedRel = path
    .relative(canonicalRoot, check.resolved)
    .replace(/\\/g, "/");
  if (!resolvedRel || isSecretPath(resolvedRel)) {
    return false;
  }
  try {
    return fs.statSync(check.resolved).isFile();
  } catch {
    return false;
  }
}

function verifyReferencedFiles(
  projectRoot: string,
  entries: Array<{ path: string; reason: string }>,
): ReferencedFile[] {
  return entries.map((entry) => ({
    path: entry.path,
    reason: entry.reason,
    verified: isVerifiedProjectFile(projectRoot, entry.path),
  }));
}

function summarizeForArchive(
  rawText: string,
  understoodSummary?: string,
): string {
  const source = understoodSummary?.trim() || rawText.trim();
  return source.replace(/\s+/g, " ").slice(0, 60);
}

export function redactDraftForUi(draft: DraftRecord): UiDraftRecord {
  const {
    callbackToken: _callbackToken,
    goldfishCallbackToken: _goldfishCallbackToken,
    ...safe
  } = draft;
  return safe;
}

export class DraftManager {
  private readonly store: Store;
  private readonly watcher: WatcherManager;
  private readonly archiver: ConversationArchiver;

  constructor(
    store: Store,
    watcher: WatcherManager,
    archiver: ConversationArchiver = new ConversationArchiver(),
  ) {
    this.store = store;
    this.watcher = watcher;
    this.archiver = archiver;
  }

  async prepareTranslation(input: PrepareTranslationInput): Promise<{
    draft: DraftRecord;
    translatorPrompt: string;
    crossWorkspaceNote?: string;
    activeChatFallbackPrompt: string;
  }> {
    const parsed = PrepareTranslationInputSchema.safeParse(input);
    if (!parsed.success) {
      throw new Error(formatZodError(parsed.error, "prepareTranslation input"));
    }

    const { projectId, rawText, replyToDraftId, activeWorkspaceRoot } =
      parsed.data;
    const project = this.store.getProject(projectId);
    if (!project) {
      throw new Error(`Unknown projectId: ${projectId}`);
    }

    const prefs = this.store.getPreferences();
    const depth: TranslationDepth = parsed.data.depth ?? prefs.defaultDepth;
    const goldfishMode: GoldfishMode =
      parsed.data.goldfishMode ?? prefs.defaultGoldfishMode;

    let previousDraftContext:
      | { understoodSummary?: string; seniorPrompt?: string }
      | undefined;
    if (replyToDraftId) {
      const previous = this.store.getDraft(replyToDraftId);
      if (!previous || previous.projectId !== projectId) {
        throw new Error(
          `Previous draft not found for project ${projectId}: ${replyToDraftId}`,
        );
      }
      if (previous.result) {
        previousDraftContext = {
          understoodSummary: previous.result.understoodSummary,
          seniorPrompt: previous.result.seniorPrompt,
        };
      }
    }

    const redactedRawText = redactText(rawText);
    const { delta, brief, git, allFiles } =
      await this.watcher.recordPromptSnapshot(projectId);
    const searchableFiles = Array.from(
      new Set([...allFiles, ...git.dirtyFiles, ...brief.folderMap]),
    );
    const matchedFiles = matchCandidateFiles(redactedRawText, searchableFiles, 15);
    const glossary = this.store.listGlossary(projectId);
    const matchedGlossary = matchGlossaryEntries(redactedRawText, glossary);

    let crossWorkspaceNote: string | undefined;
    if (activeWorkspaceRoot) {
      const canonicalActive = tryRealpath(activeWorkspaceRoot);
      const canonicalProject = tryRealpath(brief.canonicalRoot);
      if (canonicalActive !== canonicalProject) {
        crossWorkspaceNote = `Active editor workspace (${canonicalActive}) differs from selected Intent Bridge project (${canonicalProject}). Ground all read-only file checks and referenced paths strictly in ${canonicalProject}.`;
      }
    }

    const now = new Date().toISOString();
    const draftId = crypto.randomUUID();
    const callbackToken = generateToken();

    const draft: DraftRecord = {
      draftId,
      projectId,
      projectRoot: brief.canonicalRoot,
      status: "pending",
      rawText: redactedRawText,
      depth,
      goldfishMode,
      ...(replyToDraftId ? { replyToDraftId } : {}),
      callbackToken,
      matchedFiles,
      matchedGlossaryIds: matchedGlossary.map((entry) => entry.id),
      delta,
      createdAt: now,
      updatedAt: now,
    };

    this.store.saveDraft(draft);

    const translatorPrompt = buildTranslatorPrompt({
      projectRoot: brief.canonicalRoot,
      draftId,
      callbackToken,
      rawText: redactedRawText,
      depth,
      goldfishMode,
      brief,
      delta,
      matchedFiles,
      matchedGlossary,
      strictNoRepoReads: prefs.strictNoRepoReads,
      ...(previousDraftContext ? { previousDraft: previousDraftContext } : {}),
      ...(crossWorkspaceNote ? { crossWorkspaceNote } : {}),
    });

    const activeChatFallbackPrompt = buildActiveChatFallbackPrompt(
      redactedRawText,
      brief,
      delta,
      matchedFiles,
    );

    return {
      draft,
      translatorPrompt,
      ...(crossWorkspaceNote ? { crossWorkspaceNote } : {}),
      activeChatFallbackPrompt,
    };
  }

  prepareGoldfishAudit(draftId: string): {
    draft: DraftRecord;
    auditPrompt: string;
  } {
    const draft = this.store.getDraft(draftId);
    if (!draft) {
      throw new Error(`Unknown draftId: ${draftId}`);
    }
    if (draft.status !== "goldfish_pending" && draft.status !== "ready") {
      throw new Error(
        `Draft ${draftId} cannot start a Goldfish audit from status "${draft.status}".`,
      );
    }
    if (!draft.result?.seniorPrompt) {
      throw new Error(
        `Draft ${draftId} does not have a translation result to audit.`,
      );
    }

    const goldfishCallbackToken = generateToken(
      draft.goldfishCallbackToken ?? draft.callbackToken,
    );
    const finalToken =
      goldfishCallbackToken === draft.callbackToken
        ? generateToken(draft.callbackToken)
        : goldfishCallbackToken;

    const updated: DraftRecord = {
      ...draft,
      status: "goldfish_pending",
      goldfishCallbackToken: finalToken,
      updatedAt: new Date().toISOString(),
    };
    delete updated.goldfishConversationId;
    delete updated.goldfishModeUsed;
    delete updated.completedAt;

    this.store.saveDraft(updated);

    const auditPrompt = buildGoldfishAuditPrompt({
      projectRoot: updated.projectRoot,
      draftId: updated.draftId,
      callbackToken: finalToken,
      seniorPrompt: updated.result!.seniorPrompt,
      referencedFiles: updated.result!.referencedFiles,
      strictNoRepoReads: this.store.getPreferences().strictNoRepoReads,
    });

    return { draft: updated, auditPrompt };
  }

  attachConversation(
    draftId: string,
    conversationId: string,
    pass: "translate" | "goldfish",
  ): DraftRecord {
    const draft = this.store.getDraft(draftId);
    if (!draft) {
      throw new Error(`Unknown draftId: ${draftId}`);
    }
    const id = conversationId.trim();
    if (!id) {
      throw new Error("conversationId must not be empty.");
    }
    if (draft.status === "cancelled") {
      throw new Error(
        `Draft ${draftId} is cancelled and cannot attach a conversation.`,
      );
    }

    const now = new Date().toISOString();
    const updated: DraftRecord = { ...draft, updatedAt: now };

    if (pass === "translate") {
      if (draft.status !== "pending" && draft.status !== "translating") {
        throw new Error(
          `Draft ${draftId} cannot attach a translate conversation from status "${draft.status}".`,
        );
      }
      updated.translateConversationId = id;
      updated.status = "translating";
    } else {
      if (draft.status !== "goldfish_pending") {
        throw new Error(
          `Draft ${draftId} cannot attach a goldfish conversation from status "${draft.status}".`,
        );
      }
      updated.goldfishConversationId = id;
    }

    this.store.saveDraft(updated);
    return updated;
  }

  async saveTranslationResult(payload: SaveTranslationPayload): Promise<{
    draft: DraftRecord;
    needsDeepGoldfish: boolean;
    archived: boolean;
  }> {
    const parsed = SaveTranslationPayloadSchema.safeParse(payload);
    if (!parsed.success) {
      throw new Error(
        formatZodError(parsed.error, "save_translation_result payload"),
      );
    }

    const data = parsed.data;
    const draft = this.store.getDraft(data.draftId);
    if (!draft) {
      throw new Error(`Unknown draftId: ${data.draftId}`);
    }
    if (draft.status === "cancelled") {
      throw new Error(
        `Draft ${data.draftId} was cancelled; ignoring translation result.`,
      );
    }
    if (draft.status !== "pending" && draft.status !== "translating") {
      throw new Error(
        `Draft ${data.draftId} is already in status "${draft.status}"; ignoring translation result.`,
      );
    }
    if (this.isCallbackExpired(draft)) {
      this.markDraftTimedOut(draft);
      throw new Error(
        `Callback token expired for draft ${data.draftId}; start a fresh translation.`,
      );
    }
    if (!tokensEqual(data.callbackToken, draft.callbackToken)) {
      throw new Error(`Invalid callbackToken for draft ${data.draftId}.`);
    }

    const projectRoot =
      this.store.getProject(draft.projectId)?.canonicalRoot ?? draft.projectRoot;
    const verifiedFiles = verifyReferencedFiles(
      projectRoot,
      data.referencedFiles,
    );

    const result: TranslationResult = {
      understoodSummary: data.understoodSummary,
      correctedInput: data.correctedInput,
      scopeLabel: data.scopeLabel,
      seniorPrompt: data.seniorPrompt,
      referencedFiles: verifiedFiles,
      changeSummary: data.changeSummary,
      goldfishFindings:
        draft.goldfishMode === "off" ? [] : data.goldfishFindings,
      clarifyingQuestions: data.clarifyingQuestions,
      suggestedGlossaryEntries: data.suggestedGlossaryEntries,
      confidence: data.confidence,
    };

    const now = new Date().toISOString();
    const needsDeepGoldfish = draft.goldfishMode === "deep";
    const updated: DraftRecord = {
      ...draft,
      result,
      updatedAt: now,
    };

    if (needsDeepGoldfish) {
      updated.status = "goldfish_pending";
      updated.goldfishCallbackToken = generateToken(draft.callbackToken);
      delete updated.goldfishModeUsed;
      delete updated.completedAt;
    } else {
      updated.status = "ready";
      updated.goldfishModeUsed =
        draft.goldfishMode === "auto" ? "self_checked" : "off";
      updated.completedAt = now;
    }

    // Persist state transition before awaiting network archiving so concurrent
    // callbacks cannot race or replay Pass 1 during the LS request.
    this.store.saveDraft(updated);

    const archived = updated.translateConversationId
      ? await this.archiver.archiveTranslatorConversation(
          updated.translateConversationId,
          summarizeForArchive(updated.rawText, result.understoodSummary),
          this.store.getPreferences().autoArchiveTranslator,
        )
      : false;

    return { draft: updated, needsDeepGoldfish, archived };
  }

  async saveGoldfishAudit(payload: SaveGoldfishPayload): Promise<{
    draft: DraftRecord;
    archived: boolean;
  }> {
    const parsed = SaveGoldfishPayloadSchema.safeParse(payload);
    if (!parsed.success) {
      throw new Error(formatZodError(parsed.error, "save_goldfish_audit payload"));
    }

    const data = parsed.data;
    const draft = this.store.getDraft(data.draftId);
    if (!draft) {
      throw new Error(`Unknown draftId: ${data.draftId}`);
    }
    if (draft.status === "cancelled") {
      throw new Error(
        `Draft ${data.draftId} was cancelled; ignoring Goldfish audit result.`,
      );
    }
    if (draft.status !== "goldfish_pending" || !draft.result) {
      throw new Error(
        `Draft ${data.draftId} is not awaiting a Goldfish audit (status: "${draft.status}").`,
      );
    }
    if (this.isCallbackExpired(draft)) {
      this.markDraftTimedOut(draft);
      throw new Error(
        `Goldfish callback token expired for draft ${data.draftId}; re-run audit.`,
      );
    }
    if (!tokensEqual(data.callbackToken, draft.goldfishCallbackToken)) {
      throw new Error(
        `Invalid Goldfish callbackToken for draft ${data.draftId}.`,
      );
    }

    const now = new Date().toISOString();
    const updatedResult: TranslationResult = {
      ...draft.result,
      goldfishFindings: data.goldfishFindings,
      ...(data.clarifyingQuestions !== undefined
        ? { clarifyingQuestions: data.clarifyingQuestions }
        : {}),
    };

    const updated: DraftRecord = {
      ...draft,
      result: updatedResult,
      goldfishModeUsed: "deep_verified",
      status: "ready",
      updatedAt: now,
      completedAt: now,
    };

    this.store.saveDraft(updated);

    const archived = updated.goldfishConversationId
      ? await this.archiver.archiveTranslatorConversation(
          updated.goldfishConversationId,
          summarizeForArchive(updated.rawText, updatedResult.understoodSummary),
          this.store.getPreferences().autoArchiveTranslator,
        )
      : false;

    return { draft: updated, archived };
  }

  cancelDraft(draftId: string): DraftRecord {
    const draft = this.store.getDraft(draftId);
    if (!draft) {
      throw new Error(`Unknown draftId: ${draftId}`);
    }
    if (draft.status === "cancelled") {
      return draft;
    }

    const updated: DraftRecord = {
      ...draft,
      status: "cancelled",
      updatedAt: new Date().toISOString(),
    };
    this.store.saveDraft(updated);
    return updated;
  }

  updateDraftText(draftId: string, seniorPrompt: string): DraftRecord {
    const draft = this.store.getDraft(draftId);
    if (!draft) {
      throw new Error(`Unknown draftId: ${draftId}`);
    }
    if (!draft.result) {
      throw new Error(
        `Draft ${draftId} does not have a translation result to edit.`,
      );
    }

    const parsed = SeniorPromptUpdateSchema.safeParse(seniorPrompt);
    if (!parsed.success) {
      throw new Error(formatZodError(parsed.error, "seniorPrompt update"));
    }

    const updated: DraftRecord = {
      ...draft,
      result: {
        ...draft.result,
        seniorPrompt: parsed.data,
      },
      updatedAt: new Date().toISOString(),
    };
    this.store.saveDraft(updated);
    return updated;
  }

  getStatus(draftId: string): DraftRecord | null {
    const draft = this.store.getDraft(draftId);
    return draft ? this.expireStaleDraftIfNeeded(draft) : null;
  }

  expireStaleDraftIfNeeded(draft: DraftRecord): DraftRecord {
    if (
      draft.status !== "pending" &&
      draft.status !== "translating" &&
      draft.status !== "goldfish_pending"
    ) {
      return draft;
    }
    const prefs = this.store.getPreferences();
    const staleThresholdMs = Math.max(prefs.timeoutSeconds * 2, 180) * 1000;
    const refMs = Date.parse(draft.updatedAt || draft.createdAt);
    if (!Number.isNaN(refMs) && Date.now() - refMs > staleThresholdMs) {
      return this.markDraftTimedOut(draft);
    }
    return draft;
  }

  async exportContextPack(input: {
    projectId: string;
    rawText: string;
    depth?: TranslationDepth;
  }): Promise<{ contextPack: string; matchedFiles: string[] }> {
    const project = this.store.getProject(input.projectId);
    if (!project) {
      throw new Error(`Unknown projectId: ${input.projectId}`);
    }
    const prefs = this.store.getPreferences();
    const depth: TranslationDepth = input.depth ?? prefs.defaultDepth;
    const redactedRawText = redactText(input.rawText.trim());
    if (!redactedRawText) {
      throw new Error("rawText must not be empty.");
    }
    const { delta, brief, git, allFiles } =
      await this.watcher.recordPromptSnapshot(input.projectId);
    const searchableFiles = Array.from(
      new Set([...allFiles, ...git.dirtyFiles, ...brief.folderMap]),
    );
    const matchedFiles = matchCandidateFiles(
      redactedRawText,
      searchableFiles,
      15,
    );
    const glossary = this.store.listGlossary(input.projectId);
    const matchedGlossary = matchGlossaryEntries(redactedRawText, glossary);
    const contextPack = buildContextPackPrompt({
      rawText: redactedRawText,
      depth,
      brief,
      delta,
      matchedFiles,
      matchedGlossary,
    });
    return { contextPack, matchedFiles };
  }

  private isCallbackExpired(draft: DraftRecord): boolean {
    const prefs = this.store.getPreferences();
    const ttlMs = Math.max(prefs.timeoutSeconds * 3, 600) * 1000;
    const refMs = Date.parse(draft.updatedAt || draft.createdAt);
    if (Number.isNaN(refMs)) return true;
    return Date.now() - refMs > ttlMs;
  }

  private markDraftTimedOut(draft: DraftRecord): DraftRecord {
    const updated: DraftRecord = {
      ...draft,
      status: "failed",
      error:
        "Translation timed out or was interrupted. Click Retry or Copy Context Pack.",
      updatedAt: new Date().toISOString(),
    };
    this.store.saveDraft(updated);
    return updated;
  }
}
