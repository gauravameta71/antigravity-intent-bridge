import type { ArchiveStatus } from "../shared/types.js";

const UPDATE_CONVERSATION_PATH =
  "/product.v1.ConversationService/UpdateConversation";
const TRANSLATOR_TAG = "intent-bridge-translator";
const MAX_SUMMARY_LENGTH = 60;
const REQUEST_TIMEOUT_MS = 5000;

export interface ConversationArchiverOptions {
  env?: NodeJS.ProcessEnv;
  fetchFn?: typeof fetch;
}

function buildEndpointUrl(rawAddress: string): string {
  const trimmed = rawAddress.trim().replace(/\/+$/, "");
  const base = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  return `${base}${UPDATE_CONVERSATION_PATH}`;
}

function formatTitle(shortSummary: string): string {
  const collapsed = shortSummary.replace(/\s+/g, " ").trim();
  if (!collapsed) {
    return "[IB] Translation";
  }
  const truncated =
    collapsed.length > MAX_SUMMARY_LENGTH
      ? `${collapsed.slice(0, MAX_SUMMARY_LENGTH - 1).trimEnd()}…`
      : collapsed;
  return `[IB] ${truncated}`;
}

export class ConversationArchiver {
  private readonly env: NodeJS.ProcessEnv;
  private readonly fetchFn: typeof fetch;

  constructor(options?: ConversationArchiverOptions) {
    this.env = options?.env ?? process.env;
    this.fetchFn = options?.fetchFn ?? globalThis.fetch;
  }

  getStatus(): ArchiveStatus {
    const addr = this.env.ANTIGRAVITY_LS_ADDRESS?.trim();
    const csrfToken = this.env.ANTIGRAVITY_CSRF_TOKEN?.trim();
    return addr && csrfToken ? "active" : "unavailable";
  }

  async archiveTranslatorConversation(
    conversationId: string,
    shortSummary: string,
    enabled: boolean,
  ): Promise<boolean> {
    if (this.getStatus() !== "active") {
      return false;
    }

    const id = conversationId.trim();
    if (!id || typeof this.fetchFn !== "function") {
      return false;
    }

    const addr = this.env.ANTIGRAVITY_LS_ADDRESS!.trim();
    const csrfToken = this.env.ANTIGRAVITY_CSRF_TOKEN!.trim();
    const annotations: {
      title: string;
      tags: string[];
      archived?: boolean;
    } = {
      title: formatTitle(shortSummary),
      tags: [TRANSLATOR_TAG],
    };
    if (enabled) {
      annotations.archived = true;
    }

    try {
      const response = await this.fetchFn(buildEndpointUrl(addr), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Connect-Protocol-Version": "1",
          "x-antigravity-csrf-token": csrfToken,
        },
        body: JSON.stringify({
          conversationId: id,
          annotations,
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      return response.ok;
    } catch {
      return false;
    }
  }
}
