import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const origin = process.env.WEBMAIL_BUILD_ORIGIN ?? "http://127.0.0.1:3000";
const appPathsManifest = new URL("../../.next/server/app-paths-manifest.json", import.meta.url);
const removedRoutes = [
  { path: "/api/mail/notifications", method: "POST", accept: "application/json" },
  { path: "/api/mail/notifications/stream", method: "GET", accept: "text/event-stream" },
];

test("production build omits both notification handlers", () => {
  const appPaths = JSON.parse(readFileSync(appPathsManifest, "utf8"));
  assert.ok(Object.hasOwn(appPaths, "/api/mail/route"), "The build must include the mail listing.");
  for (const { path } of removedRoutes) {
    assert.equal(Object.hasOwn(appPaths, `${path}/route`), false, `${path} is in the build.`);
  }
});

for (const { path, method, accept } of removedRoutes) {
  test(`${method} ${path} returns 404 without an event stream`, async () => {
    const response = await fetch(new URL(path, origin), {
      method,
      headers: { accept },
      redirect: "manual",
      signal: AbortSignal.timeout(5_000),
    });
    await response.body?.cancel();
    assert.equal(response.status, 404);
    assert.doesNotMatch(response.headers.get("content-type") ?? "", /^text\/event-stream\b/i);
  });
}

test("the built mail listing requires sign-in", async () => {
  const response = await fetch(new URL("/api/mail", origin), {
    redirect: "manual",
    signal: AbortSignal.timeout(5_000),
  });
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { error: "sign_in_required" });
});
