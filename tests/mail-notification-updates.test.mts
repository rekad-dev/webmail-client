import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import { locks } from "node:worker_threads";
import {
  createNotificationUpdates,
  readNotificationStream,
  type NotificationLockRequest,
  type NotificationSignal,
  type NotificationTransport,
} from "../components/mail/notification-updates.mts";
import { planOfflineNotificationCommit } from "../lib/offline/mail-cache-model.mts";

const visible = { visible: true, online: true, alertsEnabled: true };
const hidden = { ...visible, visible: false };
const quiet = { ...visible, alertsEnabled: false };

type OpenStream = typeof readNotificationStream;

function useClock(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  return async (milliseconds: number) => {
    await setImmediate();
    t.mock.timers.tick(milliseconds);
    await setImmediate();
  };
}

function makeTab(t: TestContext, options: {
  cacheScope?: string;
  withLocks?: boolean;
  requestLock?: NotificationLockRequest;
  checkInbox?: () => Promise<void>;
  openStream?: OpenStream;
  broadcast?: (type: NotificationSignal) => void;
} = {}) {
  const polls: number[] = [];
  const streams: AbortSignal[] = [];
  const transport: NotificationTransport[] = [];
  let ended = 0;
  let refreshes = 0;
  const updates = createNotificationUpdates({
    cacheScope: options.cacheScope ?? t.name,
    requestLock: options.withLocks === false
      ? undefined
      : options.requestLock ?? locks.request.bind(locks),
    poll: async () => {
      polls.push(Date.now());
      await options.checkInbox?.();
    },
    setTransport: (value) => { transport.push(value); },
    onInboxChanged: () => { refreshes += 1; },
    onSessionEnded: () => { ended += 1; },
    broadcast: options.broadcast,
    openStream: (signal, onEvent) => {
      streams.push(signal);
      if (options.openStream) return options.openStream(signal, onEvent);
      onEvent("ready");
      return new Promise((resolve) => {
        signal.addEventListener("abort", () => resolve("interrupted"), { once: true });
      });
    },
  });
  t.after(updates.stop);
  return { ...updates, polls, streams, transport, sessionEnds: () => ended, refreshes: () => refreshes };
}

test("elects one visible leader per account and hands off when the leader hides", async (t) => {
  const tick = useClock(t);
  const first = makeTab(t);
  const second = makeTab(t);
  const otherAccount = makeTab(t, { cacheScope: "other-account" });

  first.update(visible);
  await tick(1);
  second.update(visible);
  otherAccount.update(visible);
  await tick(1);

  assert.equal(first.streams.length, 1);
  assert.equal(second.streams.length, 0);
  assert.equal(second.polls.length, 0);
  assert.equal(otherAccount.streams.length, 1);

  first.update(hidden);
  await tick(1);

  assert.equal(first.streams[0]?.aborted, true);
  assert.equal(second.streams.length, 1);
  assert.equal(second.polls.length, 1);

  await tick(60_000);
  assert.equal(first.polls.length, 1, "hidden tab yields to the visible leader");
  assert.equal(second.polls.length, 2);
});

test("a waiting tab withdraws from the election when it hides", async (t) => {
  const tick = useClock(t);
  const first = makeTab(t);
  const second = makeTab(t);
  first.update(visible);
  await tick(1);
  second.update(visible);
  await setImmediate();

  second.update(hidden);
  first.stop();
  await tick(1);
  assert.equal(second.streams.length, 0);
  assert.equal(second.polls.length, 0);

  second.update(visible);
  await tick(1);
  assert.equal(second.streams.length, 1);
});

test("a returning follower refreshes without a broadcast and asks its leader to check now", async (t) => {
  const tick = useClock(t);
  const leader = makeTab(t);
  const follower = makeTab(t, { broadcast: (type) => leader.receiveBroadcast(type) });

  leader.update(visible);
  follower.update(hidden);
  await tick(1);
  assert.equal(follower.refreshes(), 0);

  follower.update(visible);
  await tick(1);
  assert.equal(follower.refreshes(), 1);
  assert.equal(follower.polls.length, 0);
  assert.equal(leader.polls.length, 1);

  follower.pollNow();
  await tick(1);
  assert.equal(leader.polls.length, 2);
  assert.equal(follower.polls.length, 0);
  assert.equal(follower.streams.length, 0);
});

test("hidden tabs poll for enabled alerts and catch up as soon as they become visible", async (t) => {
  const tick = useClock(t);
  const tab = makeTab(t);
  tab.update(hidden);

  await tick(59_999);
  assert.equal(tab.polls.length, 0);
  assert.equal(tab.streams.length, 0);
  await tick(1);
  assert.equal(tab.polls.length, 1);
  assert.equal(tab.streams.length, 0);

  tab.update(visible);
  await tick(1);
  assert.equal(tab.polls.length, 2);
  assert.equal(tab.streams.length, 1);

  tab.update(hidden);
  assert.equal(tab.streams[0]?.aborted, true);
  tab.update(visible);
  await tick(1);
  assert.equal(tab.polls.length, 3, "returning to the tab checks without waiting for the stream");
  await tick(49_998);
  assert.equal(tab.streams.length, 1);
  await tick(1);
  assert.equal(tab.streams.length, 2);
});

test("hiding just before the alert poll is due preserves its one-minute deadline", async (t) => {
  const tick = useClock(t);
  const tab = makeTab(t, { withLocks: false });

  tab.update(visible);
  const firstPoll = Date.now();
  await tick(59_999);
  assert.deepEqual(tab.polls, [firstPoll]);

  tab.update(hidden);
  await tick(1);
  assert.deepEqual(tab.polls, [firstPoll, firstPoll + 60_000]);

  tab.update(visible);
  await tick(1);
  assert.equal(tab.polls.length, 3);
  const returnPoll = tab.polls[2]!;

  tab.update(hidden);
  await tick(59_999);
  assert.equal(tab.polls[3], returnPoll + 60_000);
});

test("alerts off use a three-minute visible poll and open no stream", async (t) => {
  const tick = useClock(t);
  const tab = makeTab(t);
  tab.update(quiet);
  await tick(179_999);

  assert.equal(tab.polls.length, 1);
  assert.equal(tab.streams.length, 0);
  await tick(1);
  assert.equal(tab.polls.length, 2);
  assert.equal(tab.streams.length, 0);

  tab.update(visible);
  await tick(1);
  assert.equal(tab.streams.length, 1);
  tab.update(quiet);
  assert.equal(tab.streams[0]?.aborted, true);

  tab.update({ ...quiet, visible: false });
  const checksBeforeHide = tab.polls.length;
  await tick(180_000);
  assert.equal(tab.polls.length, checksBeforeHide);
  assert.equal(tab.streams.length, 1);
});

test("waits 50 seconds after an intentional rotation and catches up on reconnect", async (t) => {
  const tick = useClock(t);
  const tab = makeTab(t, { openStream: async (_signal, onEvent) => {
    onEvent("ready");
    return "reconnect";
  } });
  tab.update(visible);
  await tick(1);
  assert.equal(tab.streams.length, 1);

  await tick(49_999);
  assert.equal(tab.streams.length, 1);
  await tick(1);
  assert.equal(tab.streams.length, 2);
  assert.equal(tab.polls.length, 2);
});

test("backs off repeated interruptions even after ready, caps the delay, and resets on rotation", async (t) => {
  const tick = useClock(t);
  let attempts = 0;
  const tab = makeTab(t, { openStream: async (_signal, onEvent) => {
    onEvent("ready");
    attempts += 1;
    return attempts === 6 ? "reconnect" : "interrupted";
  } });
  tab.update(visible);
  await tick(1);

  for (const [index, delay] of [50_000, 100_000, 200_000, 300_000, 300_000, 50_000].entries()) {
    await tick(delay - 1);
    assert.equal(tab.streams.length, index + 1);
    await tick(1);
    assert.equal(tab.streams.length, index + 2);
  }
  await tick(50_000);
  assert.equal(tab.streams.length, 8);
  await tick(99_999);
  assert.equal(tab.streams.length, 8);
  await tick(1);
  assert.equal(tab.streams.length, 9);
});

test("keeps checking during stream backoff and cancels retries while offline", async (t) => {
  const tick = useClock(t);
  const tab = makeTab(t, { openStream: async () => "interrupted" });
  tab.update(visible);
  await tick(1);
  await tick(50_000);
  assert.equal(tab.streams.length, 2);
  await tick(9_999);
  assert.equal(tab.polls.length, 2);

  tab.update({ ...visible, online: false });
  assert.equal(tab.transport.at(-1), "offline");
  await tick(120_000);
  assert.equal(tab.streams.length, 2);
  assert.equal(tab.polls.length, 2);

  tab.update(visible);
  await tick(1);
  assert.equal(tab.streams.length, 3);
  assert.equal(tab.polls.length, 3);
});

test("polls without streaming when coordination or upstream streaming is unavailable", async (t) => {
  const tick = useClock(t);
  const uncoordinated = makeTab(t, { withLocks: false });
  const blockedLock = makeTab(t, { requestLock: async () => { throw new Error("Locks unavailable"); } });
  const unsupported = makeTab(t, { openStream: async () => "unsupported" });
  uncoordinated.update(visible);
  blockedLock.update(visible);
  unsupported.update(visible);
  await tick(1);
  await tick(60_000);

  assert.equal(uncoordinated.polls.length, 2);
  assert.equal(uncoordinated.streams.length, 0);
  assert.equal(blockedLock.polls.length, 2);
  assert.equal(blockedLock.streams.length, 0);
  assert.equal(unsupported.polls.length, 2);
  assert.equal(unsupported.streams.length, 1);
});

test("polling tabs without broadcasts refresh both inboxes after one advances the shared alert cursor", async (t) => {
  const tick = useClock(t);
  let emailState = "before-new-mail";
  let sharedState = planOfflineNotificationCommit(t.name, null, null, emailState, []).state!;
  const alerted: string[] = [];

  function makePollingTab() {
    const tab = makeTab(t, {
      withLocks: false,
      checkInbox: async () => {
        const sinceState = sharedState.emailState;
        const hasInboxChanges = sinceState !== emailState;
        const commit = planOfflineNotificationCommit(
          t.name,
          sharedState,
          sinceState,
          emailState,
          hasInboxChanges ? ["new-message"] : [],
        );
        sharedState = commit.state!;
        alerted.push(...commit.notifyEmailIds);
        tab.reportInboxCheck(emailState, hasInboxChanges);
      },
    });
    tab.update(visible);
    return tab;
  }

  const first = makePollingTab();
  const second = makePollingTab();
  await tick(1);
  const initialRefreshes = [first.refreshes(), second.refreshes()];

  emailState = "after-new-mail";
  await tick(59_999);
  const expectedRefreshes = initialRefreshes.map((count) => count + 1);
  assert.deepEqual([first.refreshes(), second.refreshes()], expectedRefreshes);
  assert.deepEqual(alerted, ["new-message"]);

  await tick(60_000);
  assert.deepEqual([first.refreshes(), second.refreshes()], expectedRefreshes);
});

test("coalesces stream changes and rechecks once after an in-flight poll", async (t) => {
  const tick = useClock(t);
  let emitState: (() => void) | undefined;
  let finishPoll: (() => void) | undefined;
  let checks = 0;
  const tab = makeTab(t, {
    checkInbox: async () => {
      checks += 1;
      if (checks === 2) await new Promise<void>((resolve) => { finishPoll = resolve; });
    },
    openStream: (signal, onEvent) => {
      onEvent("ready");
      emitState = () => onEvent("state");
      return new Promise((resolve) => {
        signal.addEventListener("abort", () => resolve("interrupted"), { once: true });
      });
    },
  });
  tab.update(visible);
  await tick(1);
  emitState!();
  await tick(200);
  emitState!();
  await tick(249);
  assert.equal(checks, 1);
  await tick(1);
  assert.equal(checks, 2);

  emitState!();
  await tick(250);
  assert.equal(checks, 2);
  finishPoll!();
  await tick(1);
  assert.equal(checks, 3);
});

test("a rejected stream session stops the leader's checks", async (t) => {
  const tick = useClock(t);
  const tab = makeTab(t, { openStream: async () => "session-ended" });
  tab.update(visible);
  await tick(1);
  assert.equal(tab.sessionEnds(), 1);
  assert.equal(tab.streams[0]?.aborted, true);

  tab.update(hidden);
  tab.update(visible);
  await tick(180_000);
  assert.equal(tab.sessionEnds(), 1);
  assert.equal(tab.polls.length, 1);
  assert.equal(tab.streams.length, 1);
});

test("reads the same-origin stream through fetch and cancels on a terminal frame", async () => {
  const controller = new AbortController();
  const events: string[] = [];
  let canceled = false;
  const outcome = await readNotificationStream(controller.signal, (event) => events.push(event), async (input, init) => {
    assert.equal(input, "/api/mail/notifications/stream");
    assert.equal(init?.credentials, "same-origin");
    assert.equal(init?.redirect, "error");
    assert.equal(init?.signal, controller.signal);
    const encoder = new TextEncoder();
    const body = new ReadableStream({
      start(stream) {
        stream.enqueue(encoder.encode("event: ready\ndata: {}\n\nevent: sta"));
        stream.enqueue(encoder.encode("te\ndata: {}\n\nevent: reconnect\ndata: {}\n\n"));
      },
      cancel() { canceled = true; },
    });
    return new Response(body, { headers: { "content-type": "text/event-stream; charset=utf-8" } });
  });
  assert.deepEqual(events, ["ready", "state"]);
  assert.equal(outcome, "reconnect");
  assert.equal(canceled, true);
});

test("reports HTTP 401 so the session guard can sign out", async () => {
  const outcome = await readNotificationStream(
    new AbortController().signal,
    () => assert.fail("a rejected session has no events"),
    async () => new Response(null, { status: 401 }),
  );
  assert.equal(outcome, "session-ended");
});
