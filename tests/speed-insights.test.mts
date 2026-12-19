import assert from "node:assert/strict";
import test from "node:test";
import { redactSpeedInsightsEvent } from "../lib/speed-insights.mts";

test("Speed Insights strips mail data from the original message URL", () => {
  const result = redactSpeedInsightsEvent({
    type: "vital",
    url: "https://mail.example.test/message/original?emailId=message-123&accountId=account-456&subject=Sample&sender=sender%40example.test#message-123",
    route: "/message/original",
  });
  assert.deepEqual(result, {
    type: "vital",
    url: "https://mail.example.test/message/original",
    route: "/message/original",
  });
});

test("Speed Insights reports the inbox and settings without URL parameters", () => {
  for (const path of ["/", "/settings"]) {
    assert.deepEqual(
      redactSpeedInsightsEvent({ type: "vital", url: `https://mail.example.test${path}?q=sender%40example.test#draft` }),
      { type: "vital", url: `https://mail.example.test${path}` },
    );
  }
});

test("Speed Insights drops an event when its separately reported route contains mail data", () => {
  assert.equal(redactSpeedInsightsEvent({
    type: "vital",
    url: "https://mail.example.test/message/original",
    route: "/message/original?emailId=message-123",
  }), null);
});

test("Speed Insights drops unrecognized page paths, API URLs, and malformed URLs", () => {
  for (const url of [
    "https://mail.example.test/message/message-123",
    "https://mail.example.test/api/profile/picture?address=sender%40example.test",
    "mailto:/settings",
    "not a URL",
  ]) {
    assert.equal(redactSpeedInsightsEvent({ type: "vital", url }), null);
  }
});
