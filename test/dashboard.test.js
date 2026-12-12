import test from "node:test";
import assert from "node:assert/strict";
import { dashboardHistoryKey } from "../src/dashboard.js";
import { conversationKey } from "../src/ai.js";

test("dashboard history lookup uses the same key as the Gemini chat store", () => {
  const conversationId = "conversation-123";
  const expected = conversationKey("webchat:owner:" + conversationId, "web:owner");
  assert.equal(dashboardHistoryKey("session-one", conversationId), expected);
});

test("dashboard conversation histories stay separate", () => {
  const first = dashboardHistoryKey("session-one", "conversation-one");
  const second = dashboardHistoryKey("session-one", "conversation-two");
  assert.notEqual(first, second);
});

test("dashboard workspace history stays available after a new login session", () => {
  const firstLogin = dashboardHistoryKey("session-one", "conversation-abc");
  const nextLogin = dashboardHistoryKey("session-two", "conversation-abc");
  assert.equal(firstLogin, nextLogin);
});
