import assert from "node:assert/strict";
import test from "node:test";

import {
  createOfflineMessageRecord,
  MAX_OFFLINE_CACHE_BYTES,
  MAX_OFFLINE_MESSAGE_BYTES,
  MAX_OFFLINE_MESSAGES,
  OfflineCacheLimitError,
  planOfflineCacheSave,
} from "../lib/offline/mail-cache-model.mts";

function content(emailId: string, textBody = "body") {
  return {
    emailId,
    subject: `Subject ${emailId}`,
    senderName: "Sender",
    senderEmail: "sender@example.test",
    receivedAt: "2026-10-25T10:00:00Z",
    textBody,
  };
}

test("offline message save evicts the least recently used record at the count cap", () => {
  let records = [] as ReturnType<typeof createOfflineMessageRecord>[];
  let evicted: string[] = [];
  for (let index = 0; index <= MAX_OFFLINE_MESSAGES; index += 1) {
    const incoming = createOfflineMessageRecord("scope-one", content(`email-${index}`), index + 1);
    const plan = planOfflineCacheSave(records, incoming);
    records = plan.records;
    evicted = [...evicted, ...plan.evictedEmailIds];
  }
  assert.equal(records.length, MAX_OFFLINE_MESSAGES);
  assert.deepEqual(evicted, ["email-0"]);
});

test("offline cache stays within its serialized byte cap and rejects an oversized message", () => {
  let records = [] as ReturnType<typeof createOfflineMessageRecord>[];
  for (let index = 0; index < MAX_OFFLINE_MESSAGES; index += 1) {
    const incoming = createOfflineMessageRecord(
      "scope-one",
      content(`large-${index}`, "x".repeat(300 * 1024)),
      index + 1,
    );
    records = planOfflineCacheSave(records, incoming).records;
  }
  assert.ok(records.length < MAX_OFFLINE_MESSAGES);
  assert.ok(records.reduce((total, record) => total + record.sizeBytes, 0) <= MAX_OFFLINE_CACHE_BYTES);
  assert.throws(
    () => createOfflineMessageRecord("scope-one", content("too-large", "x".repeat(MAX_OFFLINE_MESSAGE_BYTES))),
    OfflineCacheLimitError,
  );
});
