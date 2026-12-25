import assert from "node:assert/strict";
import test from "node:test";

import { ConversationArchiver } from "../src/server/archive.js";

test("returns unavailable and skips fetch when LS address or CSRF token is missing", async () => {
  let called = false;
  const fetchFn: typeof fetch = async () => {
    called = true;
    return new Response("{}", { status: 200 });
  };

  const missingBoth = new ConversationArchiver({ env: {}, fetchFn });
  assert.equal(missingBoth.getStatus(), "unavailable");
  assert.equal(
    await missingBoth.archiveTranslatorConversation("conv-1", "fix auth", true),
    false,
  );

  const missingToken = new ConversationArchiver({
    env: { ANTIGRAVITY_LS_ADDRESS: "127.0.0.1:9999" },
    fetchFn,
  });
  assert.equal(missingToken.getStatus(), "unavailable");
  assert.equal(
    await missingToken.archiveTranslatorConversation("conv-1", "fix auth", true),
    false,
  );

  const missingAddr = new ConversationArchiver({
    env: { ANTIGRAVITY_CSRF_TOKEN: "tok" },
    fetchFn,
  });
  assert.equal(missingAddr.getStatus(), "unavailable");
  assert.equal(
    await missingAddr.archiveTranslatorConversation("conv-1", "fix auth", true),
    false,
  );

  assert.equal(called, false);
});

test("posts Connect UpdateConversation request with title, tags, and archived:true when enabled", async () => {
  let capturedUrl = "";
  let capturedInit: RequestInit | undefined;
  const fetchFn: typeof fetch = async (input, init) => {
    capturedUrl = String(input);
    capturedInit = init;
    return new Response("{}", { status: 200 });
  };

  const archiver = new ConversationArchiver({
    env: {
      ANTIGRAVITY_LS_ADDRESS: "127.0.0.1:5050",
      ANTIGRAVITY_CSRF_TOKEN: "secret-csrf",
    },
    fetchFn,
  });

  assert.equal(archiver.getStatus(), "active");
  const ok = await archiver.archiveTranslatorConversation(
    "conv-42",
    "Fix auth login bug",
    true,
  );
  assert.equal(ok, true);
  assert.equal(
    capturedUrl,
    "http://127.0.0.1:5050/product.v1.ConversationService/UpdateConversation",
  );
  assert.equal(capturedInit?.method, "POST");

  const headers = new Headers(capturedInit?.headers);
  assert.equal(headers.get("content-type"), "application/json");
  assert.equal(headers.get("connect-protocol-version"), "1");
  assert.equal(headers.get("x-antigravity-csrf-token"), "secret-csrf");

  const body = JSON.parse(String(capturedInit?.body)) as {
    conversationId: string;
    annotations: { title: string; tags: string[]; archived?: boolean };
  };
  assert.equal(body.conversationId, "conv-42");
  assert.equal(body.annotations.title, "[IB] Fix auth login bug");
  assert.deepEqual(body.annotations.tags, ["intent-bridge-translator"]);
  assert.equal(body.annotations.archived, true);
});

test("omits archived flag when enabled is false", async () => {
  let capturedBody: Record<string, unknown> = {};
  const fetchFn: typeof fetch = async (_input, init) => {
    capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response("{}", { status: 200 });
  };

  const archiver = new ConversationArchiver({
    env: {
      ANTIGRAVITY_LS_ADDRESS: "127.0.0.1:5050",
      ANTIGRAVITY_CSRF_TOKEN: "secret-csrf",
    },
    fetchFn,
  });

  const ok = await archiver.archiveTranslatorConversation(
    "conv-99",
    "Audit checkout flow",
    false,
  );
  assert.equal(ok, true);

  const annotations = capturedBody.annotations as {
    title: string;
    tags: string[];
    archived?: boolean;
  };
  assert.equal(annotations.title, "[IB] Audit checkout flow");
  assert.deepEqual(annotations.tags, ["intent-bridge-translator"]);
  assert.ok(annotations.archived === undefined || annotations.archived === false);
});

test("swallows fetch rejection and non-2xx responses and returns false", async () => {
  const rejectArchiver = new ConversationArchiver({
    env: {
      ANTIGRAVITY_LS_ADDRESS: "127.0.0.1:5050",
      ANTIGRAVITY_CSRF_TOKEN: "secret-csrf",
    },
    fetchFn: async () => {
      throw new Error("connection refused");
    },
  });
  assert.equal(
    await rejectArchiver.archiveTranslatorConversation("conv-1", "test", true),
    false,
  );

  const errorArchiver = new ConversationArchiver({
    env: {
      ANTIGRAVITY_LS_ADDRESS: "127.0.0.1:5050",
      ANTIGRAVITY_CSRF_TOKEN: "secret-csrf",
    },
    fetchFn: async () => new Response("internal error", { status: 500 }),
  });
  assert.equal(
    await errorArchiver.archiveTranslatorConversation("conv-2", "test", true),
    false,
  );
});
