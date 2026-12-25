export type TranslationDepth =
  | "match_scope"
  | "quick_fix"
  | "senior_spec"
  | "architecture";

export type GoldfishMode = "auto" | "deep" | "off";

export const GOLD_MODE_USED = [
  "self_checked",
  "deep_verified",
  "off",
] as const;

export type GoldfishModeUsed = (typeof GOLD_MODE_USED)[number];

export type DraftStatus =
  | "pending"
  | "translating"
  | "goldfish_pending"
  | "ready"
  | "cancelled"
  | "failed";

export type GoldfishLens = "clarity" | "design" | "readiness";

export type GoldfishSeverity = "Blocker" | "Major" | "Nit";

export type ScopeLabel =
  | "Quick Fix"
  | "Feature"
  | "Refactor"
  | "Architecture"
  | "Debug"
  | "Review";

export type ConfidenceLevel = "high" | "medium" | "low";

export type GlossaryKind = "phrase" | "typo";

export type GlossaryScope = "global" | "project";

export type ArchiveStatus = "active" | "unavailable";

export type ChangeKind = "modified" | "added" | "deleted";

export interface ChangeEvent {
  path: string;
  kind: ChangeKind;
  timestamp: string;
}

export interface ReferencedFile {
  path: string;
  reason: string;
  verified: boolean;
}

export interface GoldfishFinding {
  severity: GoldfishSeverity;
  lens: GoldfishLens;
  note: string;
}

export interface ClarifyingQuestion {
  question: string;
  options: string[];
}

export interface SuggestedGlossaryEntry {
  rawPhrase: string;
  engineeringMeaning: string;
  kind: GlossaryKind;
}

export interface TranslationResult {
  understoodSummary: string;
  correctedInput: string;
  scopeLabel: ScopeLabel;
  seniorPrompt: string;
  referencedFiles: ReferencedFile[];
  changeSummary: string;
  goldfishFindings: GoldfishFinding[];
  clarifyingQuestions: ClarifyingQuestion[];
  suggestedGlossaryEntries: SuggestedGlossaryEntry[];
  confidence: ConfidenceLevel;
}

export interface FileFingerprint {
  mtimeMs: number;
  size: number;
}

export interface PromptSnapshot {
  capturedAt: string;
  head: string | null;
  dirtyFiles: string[];
  files: Record<string, FileFingerprint>;
}

export interface GitSnapshot {
  isGitRepo: boolean;
  branch: string | null;
  head: string | null;
  dirtyFiles: string[];
  recentCommits: string[];
  diffExcerpt: string;
}

export interface DocExcerpt {
  path: string;
  excerpt: string;
}

export interface ElephantBrief {
  projectName: string;
  canonicalRoot: string;
  stack: string[];
  folderMap: string[];
  readmeExcerpt: string | null;
  egmExcerpt: string | null;
  ruleFiles: DocExcerpt[];
  egmDocs: string[];
  egmSitemapExcerpt: string | null;
  productContext: string | null;
  scannedAt: string;
}

export interface ProjectDelta {
  since: string | null;
  modifiedFiles: string[];
  addedFiles: string[];
  deletedFiles: string[];
  dirtyFiles: string[];
  newCommits: string[];
  diffExcerpt: string;
}

export interface ProjectRecord {
  projectId: string;
  canonicalRoot: string;
  name: string;
  userProductNote?: string;
  brief: ElephantBrief;
  git: GitSnapshot;
  changeFeed: ChangeEvent[];
  lastPromptSnapshot: PromptSnapshot | null;
  lastOpenedAt: string;
  updatedAt: string;
}

export interface ProjectSummary {
  projectId: string;
  name: string;
  canonicalRoot: string;
  stack: string[];
  changedCount: number;
  isGitRepo: boolean;
  lastOpenedAt: string;
}

export interface DraftRecord {
  draftId: string;
  projectId: string;
  projectRoot: string;
  status: DraftStatus;
  rawText: string;
  depth: TranslationDepth;
  goldfishMode: GoldfishMode;
  goldfishModeUsed?: GoldfishModeUsed;
  replyToDraftId?: string;
  callbackToken: string;
  goldfishCallbackToken?: string;
  translateConversationId?: string;
  goldfishConversationId?: string;
  matchedFiles: string[];
  matchedGlossaryIds: string[];
  delta: ProjectDelta;
  result?: TranslationResult;
  error?: string;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}

export type UiDraftRecord = Omit<
  DraftRecord,
  "callbackToken" | "goldfishCallbackToken"
>;

export interface GlossaryEntry {
  id: string;
  rawPhrase: string;
  engineeringMeaning: string;
  kind: GlossaryKind;
  scope: GlossaryScope;
  projectId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface UpsertGlossaryInput {
  id?: string;
  rawPhrase: string;
  engineeringMeaning: string;
  kind: GlossaryKind;
  scope: GlossaryScope;
  projectId?: string;
}

export interface Preferences {
  autoArchiveTranslator: boolean;
  autoFollowWorkspace: boolean;
  strictNoRepoReads: boolean;
  defaultDepth: TranslationDepth;
  defaultGoldfishMode: GoldfishMode;
  timeoutSeconds: number;
}

export const DEFAULT_PREFERENCES: Preferences = {
  autoArchiveTranslator: true,
  autoFollowWorkspace: true,
  strictNoRepoReads: false,
  defaultDepth: "match_scope",
  defaultGoldfishMode: "auto",
  timeoutSeconds: 90,
};

export interface AppState {
  lastProjectId: string | null;
  glossarySeeded: boolean;
  preferences: Preferences;
}

export interface HistorySummary {
  draftId: string;
  projectId: string;
  status: DraftStatus;
  rawText: string;
  understoodSummary?: string;
  scopeLabel?: ScopeLabel;
  seniorPrompt?: string;
  goldfishModeUsed?: GoldfishModeUsed;
  createdAt: string;
  completedAt?: string;
}

export type DiscoverySource = "workspace" | "recent" | "discovered";

export interface DiscoveredProject {
  name: string;
  canonicalRoot: string;
  source: DiscoverySource;
  isGitRepo: boolean;
  markers: string[];
  modifiedAt: string;
}

export interface WorkspaceState {
  activeProject: ProjectRecord | null;
  recentProjects: ProjectSummary[];
  detectedWorkspaceRoots: string[];
  delta: ProjectDelta | null;
  latestDraft: UiDraftRecord | null;
  history: HistorySummary[];
  preferences: Preferences;
  archiveStatus: ArchiveStatus;
  egmBootstrapCommand?: string;
  canPickFolder: boolean;
}

export interface PrepareTranslationInput {
  projectId: string;
  rawText: string;
  depth?: TranslationDepth;
  goldfishMode?: GoldfishMode;
  replyToDraftId?: string;
  activeWorkspaceRoot?: string;
}

export interface PrepareTranslationResult {
  draft: UiDraftRecord;
  translatorPrompt: string;
  crossWorkspaceNote?: string;
  activeChatFallbackPrompt?: string;
}

export interface PrepareGoldfishAuditResult {
  draft: UiDraftRecord;
  auditPrompt: string;
}

export interface SaveTranslationPayload {
  draftId: string;
  callbackToken: string;
  understoodSummary: string;
  correctedInput: string;
  scopeLabel: ScopeLabel;
  seniorPrompt: string;
  referencedFiles?: Array<{ path: string; reason: string }>;
  changeSummary?: string;
  goldfishFindings?: GoldfishFinding[];
  clarifyingQuestions?: ClarifyingQuestion[];
  suggestedGlossaryEntries?: SuggestedGlossaryEntry[];
  confidence?: ConfidenceLevel;
}

export interface SaveGoldfishPayload {
  draftId: string;
  callbackToken: string;
  goldfishFindings?: GoldfishFinding[];
  clarifyingQuestions?: ClarifyingQuestion[];
}

export interface TranslatorPromptInput {
  projectRoot: string;
  draftId: string;
  callbackToken: string;
  rawText: string;
  depth: TranslationDepth;
  goldfishMode: GoldfishMode;
  brief: ElephantBrief;
  delta: ProjectDelta;
  matchedFiles: string[];
  matchedGlossary: GlossaryEntry[];
  previousDraft?: {
    understoodSummary?: string;
    seniorPrompt?: string;
  };
  crossWorkspaceNote?: string;
  strictNoRepoReads?: boolean;
}

export interface GoldfishAuditPromptInput {
  projectRoot: string;
  draftId: string;
  callbackToken: string;
  seniorPrompt: string;
  referencedFiles: ReferencedFile[];
  strictNoRepoReads?: boolean;
}

export interface TranslatorTransport {
  readonly name: string;
  buildDispatchMeta(): Record<string, unknown>;
  parseConversationId(meta: unknown): string | null;
}
