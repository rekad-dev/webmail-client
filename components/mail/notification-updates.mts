import { createJmapSseParser } from "../../lib/jmap/event-source.mts";

const ALERT_POLL_INTERVAL_MS = 60_000;
const QUIET_POLL_INTERVAL_MS = 180_000;
const STREAM_RECONNECT_DELAY_MS = 50_000;
const STREAM_RETRY_DELAYS_MS = [50_000, 100_000, 200_000, 300_000];
const STATE_DEBOUNCE_MS = 250;
const RECENT_CHECK_MS = 5_000;

export type NotificationTransport = "live" | "polling" | "offline";
export type NotificationSignal = "inbox-changed" | "poll-requested";

type StreamResult = "reconnect" | "unsupported" | "session-ended" | "interrupted";

export async function readNotificationStream(
  signal: AbortSignal,
  onEvent: (event: "ready" | "state") => void,
  fetchImpl = fetch,
): Promise<StreamResult> {
  // Using fetch lets the existing request scope add the tab's account header.
  const response = await fetchImpl("/api/mail/notifications/stream", {
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    signal,
    headers: { accept: "text/event-stream" },
  });
  const contentType = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (!response.ok || !response.body || contentType !== "text/event-stream") {
    void response.body?.cancel().catch(() => undefined);
    return response.status === 401 ? "session-ended" : "interrupted";
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let terminalEvent: "reconnect" | "unsupported" | undefined;
  const parser = createJmapSseParser(({ event }) => {
    if (terminalEvent || signal.aborted) return;
    if (event === "reconnect" || event === "unsupported") {
      terminalEvent = event;
    } else if (event === "ready" || event === "state") {
      onEvent(event);
    }
  });

  try {
    while (!terminalEvent && !signal.aborted) {
      const { done, value } = await reader.read();
      if (done) break;
      parser.push(decoder.decode(value, { stream: true }));
    }
    return terminalEvent ?? "interrupted";
  } finally {
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export type NotificationLockRequest = (
  name: string,
  options: LockOptions,
  callback: (lock: Lock | null) => Promise<void>,
) => Promise<void>;

interface Activity {
  visible: boolean;
  online: boolean;
  alertsEnabled: boolean;
}

interface NotificationUpdatesOptions {
  cacheScope: string;
  requestLock?: NotificationLockRequest;
  poll: (signal: AbortSignal) => Promise<void>;
  setTransport: (transport: NotificationTransport) => void;
  onInboxChanged: () => void;
  onSessionEnded: () => void;
  broadcast?: (type: NotificationSignal) => void;
  openStream?: typeof readNotificationStream;
}

export function createNotificationUpdates({
  cacheScope,
  requestLock,
  poll,
  setTransport,
  onInboxChanged,
  onSessionEnded,
  broadcast,
  openStream = readNotificationStream,
}: NotificationUpdatesOptions) {
  const lockName = `rekad-mail-notifications:${cacheScope}`;
  let job: AbortController | undefined;
  let activity: Activity | undefined;
  let stopped = false;
  let streamUnsupported = false;
  let pollIntervalStartedAt: number | undefined;
  let nextConnectAt = 0;
  let errorAttempts = 0;
  let manualPoll: (() => void) | undefined;
  let lastObservedEmailState: string | undefined;

  function stop() {
    stopped = true;
    job?.abort();
  }

  function runUpdates(signal: AbortSignal, { visible, alertsEnabled }: Activity, ownsLock: boolean) {
    if (signal.aborted) return;
    const pollInterval = alertsEnabled ? ALERT_POLL_INTERVAL_MS : QUIET_POLL_INTERVAL_MS;
    let pollTimer: ReturnType<typeof setTimeout> | undefined;
    let streamTimer: ReturnType<typeof setTimeout> | undefined;
    let stateTimer: ReturnType<typeof setTimeout> | undefined;
    let checking = false;
    let checkAgain = false;

    function schedulePoll(immediately = false) {
      const now = Date.now();
      // If the tab starts hidden, begin its first interval here.
      pollIntervalStartedAt ??= now;
      const delay = immediately ? 0 : Math.max(0, pollIntervalStartedAt + pollInterval - now);
      pollTimer = setTimeout(() => void checkInbox(), delay);
    }

    async function checkInbox(recheck = false) {
      if (signal.aborted) return;
      if (checking) {
        checkAgain ||= recheck;
        return;
      }
      clearTimeout(pollTimer);
      checking = true;
      pollIntervalStartedAt = Date.now();
      try {
        if (visible || !requestLock) {
          await poll(signal);
        } else {
          // A hidden tab yields to the visible leader and never queues for the lock.
          try {
            await requestLock(lockName, { ifAvailable: true }, async (lock) => {
              if (lock && !signal.aborted) await poll(signal);
            });
          } catch {
            if (signal.aborted) return;
            requestLock = undefined;
            await poll(signal);
          }
        }
      } catch {
        // A failed check must leave the polling timer running.
      } finally {
        checking = false;
        if (!signal.aborted) {
          schedulePoll(checkAgain);
          checkAgain = false;
        }
      }
    }

    function scheduleStream() {
      if (signal.aborted || !ownsLock || !alertsEnabled || streamUnsupported) return;
      streamTimer = setTimeout(() => void connect(), Math.max(0, nextConnectAt - Date.now()));
    }

    async function connect() {
      if (signal.aborted) return;
      // Keep a quick hide/show from replacing a just-aborted connection.
      nextConnectAt = Date.now() + STREAM_RECONNECT_DELAY_MS;
      let result: StreamResult = "interrupted";
      try {
        result = await openStream(signal, (event) => {
          if (signal.aborted) return;
          if (event === "ready") {
            setTransport("live");
            // Catch up on mail received while the stream was closed.
            if (Date.now() - (pollIntervalStartedAt ?? -Infinity) >= RECENT_CHECK_MS) void checkInbox();
          } else {
            clearTimeout(stateTimer);
            stateTimer = setTimeout(() => void checkInbox(true), STATE_DEBOUNCE_MS);
          }
        });
      } catch {
        // The regular poll continues during stream failures.
      }
      if (signal.aborted) return;
      setTransport("polling");
      if (result === "session-ended") {
        stop();
        onSessionEnded();
        return;
      }
      if (result === "unsupported") {
        streamUnsupported = true;
        return;
      }

      if (result === "reconnect") {
        errorAttempts = 0;
        nextConnectAt = Date.now() + STREAM_RECONNECT_DELAY_MS;
      } else {
        nextConnectAt = Date.now() + STREAM_RETRY_DELAYS_MS[errorAttempts]!;
        errorAttempts = Math.min(errorAttempts + 1, STREAM_RETRY_DELAYS_MS.length - 1);
      }
      scheduleStream();
    }

    // A visible leader holds the lock through idle gaps and releases it on abort.
    const finished = new Promise<void>((resolve) => {
      signal.addEventListener("abort", () => {
        clearTimeout(pollTimer);
        clearTimeout(streamTimer);
        clearTimeout(stateTimer);
        manualPoll = undefined;
        resolve();
      }, { once: true });
    });
    if (visible) {
      manualPoll = () => void checkInbox(true);
      void checkInbox().then(scheduleStream);
    } else {
      schedulePoll();
    }
    return finished;
  }

  async function runVisible(signal: AbortSignal, current: Activity) {
    if (requestLock) {
      try {
        await requestLock(lockName, { signal }, async (lock) => {
          if (lock) await runUpdates(signal, current, true);
        });
        return;
      } catch {
        if (signal.aborted) return;
        requestLock = undefined;
      }
    }
    void runUpdates(signal, current, false);
  }

  function refreshInbox() {
    if (!stopped && activity?.visible && activity.online) onInboxChanged();
  }

  function reportInboxCheck(emailState: string, hasInboxChanges: boolean) {
    // Another tab can advance the shared alert cursor before this tab polls.
    const inboxMayBeStale = !broadcast && emailState !== lastObservedEmailState;
    lastObservedEmailState = emailState;
    if (hasInboxChanges || inboxMayBeStale) refreshInbox();
    if (hasInboxChanges) broadcast?.("inbox-changed");
  }

  function receiveBroadcast(type: NotificationSignal) {
    if (type === "inbox-changed") refreshInbox();
    else manualPoll?.();
  }

  function pollNow() {
    if (stopped || !activity?.visible || !activity.online) return;
    if (manualPoll) manualPoll();
    else broadcast?.("poll-requested");
  }

  function update(current: Activity) {
    if (
      stopped ||
      (activity?.online === current.online &&
        activity.visible === current.visible &&
        activity.alertsEnabled === current.alertsEnabled)
    ) return;

    const returning = activity && (!activity.visible || !activity.online);
    activity = current;
    job?.abort();
    job = undefined;
    setTransport(current.online ? "polling" : "offline");
    if (!current.online || (!current.visible && !current.alertsEnabled)) return;

    // A returning tab may have missed an inbox invalidation while suspended.
    if (returning) refreshInbox();

    job = new AbortController();
    if (current.visible) {
      void runVisible(job.signal, current);
    } else {
      void runUpdates(job.signal, current, false);
    }
  }

  return { update, stop, pollNow, reportInboxCheck, receiveBroadcast };
}
