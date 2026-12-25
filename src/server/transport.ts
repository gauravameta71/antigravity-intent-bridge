import type { TranslatorTransport } from "../shared/types.js";

export const ANTIGRAVITY_MESSAGE_META_KEY = "com.google.antigravity/message";
const MAX_CONVERSATION_ID_LENGTH = 256;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function normalizeId(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_CONVERSATION_ID_LENGTH) {
    return null;
  }
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
    return null;
  }
  return trimmed;
}

function readConversationIdFromObject(
  obj: Record<string, unknown>,
): string | null {
  return (
    normalizeId(obj.conversationId) ??
    normalizeId(obj.conversation_id) ??
    null
  );
}

export function buildBackgroundMessageMeta(): Record<string, unknown> {
  return {
    [ANTIGRAVITY_MESSAGE_META_KEY]: { target: "new" },
  };
}

export function parseConversationId(meta: unknown): string | null {
  if (!isPlainObject(meta)) {
    return null;
  }

  const messageMeta = meta[ANTIGRAVITY_MESSAGE_META_KEY];
  if (isPlainObject(messageMeta)) {
    const nested = readConversationIdFromObject(messageMeta);
    if (nested) {
      return nested;
    }
  }

  const direct = readConversationIdFromObject(meta);
  if (direct) {
    return direct;
  }

  const namespaced = normalizeId(meta["com.google.antigravity/conversationId"]);
  if (namespaced) {
    return namespaced;
  }

  const conversation = meta.conversation;
  if (isPlainObject(conversation)) {
    return readConversationIdFromObject(conversation);
  }

  return null;
}

export const antigravityBackgroundTransport: TranslatorTransport = {
  name: "antigravity-background",
  buildDispatchMeta: buildBackgroundMessageMeta,
  parseConversationId,
};
