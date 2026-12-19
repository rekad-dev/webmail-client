"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
  commitOfflineNotificationChanges,
  getOfflineNotificationState,
  setOfflineNotificationsEnabled,
} from "@/lib/offline/mail-cache.mts";
import { planOfflineNotificationCommit, type OfflineNotificationState } from "@/lib/offline/mail-cache-model.mts";
import {
  formatMailNotificationContent,
  parseInboxChangesBody,
  type InboxChangesBody,
} from "./notification-helpers";
import {
  createNotificationUpdates,
  type NotificationTransport,
} from "./notification-updates.mts";

const BROADCAST_CHANNEL_NAME = "rekad-mail-notifications";

export type { NotificationTransport } from "./notification-updates.mts";
export type NotificationPermissionState = NotificationPermission | "unsupported";

interface UseMailNotificationsOptions {
  localPreview: boolean;
  offlineScope: string | null;
  notificationsReady: boolean;
  initialEnabled: boolean;
  storageAvailable: boolean;
  onInboxChanged: () => void;
  onOpenTarget: (target: { emailId: string; threadId: string } | null) => void;
  onSessionEnded: () => void;
}

type BroadcastPayload =
  | { type: "inbox-changed"; cacheScope: string }
  | { type: "preference-changed"; cacheScope: string; enabled: boolean };

async function requestInboxChanges(
  cacheScope: string,
  sinceState: string | null,
  signal?: AbortSignal,
): Promise<InboxChangesBody> {
  const response = await fetch("/api/mail/notifications", {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
    signal,
    headers: {
      accept: "application/json",
      "content-type": "application/json",
    },
    body: JSON.stringify({ sinceState }),
  });
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // Keep the service error generic.
  }
  if (!response.ok) {
    const error =
      body &&
      typeof body === "object" &&
      "error" in body &&
      typeof body.error === "string"
        ? body.error
        : response.status === 401
          ? "sign_in_required"
          : "notification_sync_failed";
    throw new Error(error);
  }
  const parsed = parseInboxChangesBody(body, cacheScope);
  if (!parsed) throw new Error("notification_sync_failed");
  return parsed;
}

function readNotificationPermission(): NotificationPermissionState {
  if (typeof window === "undefined" || !("Notification" in window)) {
    return "unsupported";
  }
  return Notification.permission;
}

export function useMailNotifications({
  localPreview,
  offlineScope,
  notificationsReady,
  initialEnabled,
  storageAvailable,
  onInboxChanged,
  onOpenTarget,
  onSessionEnded,
}: UseMailNotificationsOptions) {
  const [notificationsSupported, setNotificationsSupported] = useState(false);
  const [permission, setPermission] = useState<NotificationPermissionState>("unsupported");
  const [notificationsEnabled, setNotificationsEnabled] = useState(initialEnabled);
  const [notificationStatus, setNotificationStatus] = useState<string | null>(null);
  const [transport, setTransport] = useState<NotificationTransport>("polling");

  const memoryStateRef = useRef<Map<string, OfflineNotificationState>>(new Map());
  const pollRef = useRef<(() => void) | null>(null);
  const updateActivityRef = useRef<(() => void) | null>(null);
  const enabledRef = useRef(initialEnabled);
  const inboxRefreshPending = useRef(false);
  const onInboxChangedRef = useRef(onInboxChanged);
  const onOpenTargetRef = useRef(onOpenTarget);
  const onSessionEndedRef = useRef(onSessionEnded);
  const channelRef = useRef<BroadcastChannel | null>(null);

  useEffect(() => {
    onInboxChangedRef.current = onInboxChanged;
  }, [onInboxChanged]);

  useEffect(() => {
    onOpenTargetRef.current = onOpenTarget;
  }, [onOpenTarget]);

  useEffect(() => {
    onSessionEndedRef.current = onSessionEnded;
  }, [onSessionEnded]);

  const applyEnabled = useCallback((enabled: boolean) => {
    enabledRef.current = enabled;
    setNotificationsEnabled(enabled);
    updateActivityRef.current?.();
  }, []);

  useEffect(() => {
    applyEnabled(initialEnabled);
  }, [applyEnabled, initialEnabled]);

  const refreshInboxWhenVisible = useCallback(() => {
    if (document.visibilityState === "visible" && navigator.onLine) {
      inboxRefreshPending.current = false;
      onInboxChangedRef.current();
    } else {
      inboxRefreshPending.current = true;
    }
  }, []);

  useEffect(() => {
    if (localPreview) return;
    const supported = typeof window !== "undefined" && "Notification" in window;
    setNotificationsSupported(supported);
    setPermission(readNotificationPermission());

    const syncPermission = () => setPermission(readNotificationPermission());
    document.addEventListener("visibilitychange", syncPermission);
    window.addEventListener("focus", syncPermission);
    return () => {
      document.removeEventListener("visibilitychange", syncPermission);
      window.removeEventListener("focus", syncPermission);
    };
  }, [localPreview]);

  const readState = useCallback(
    async (scope: string): Promise<OfflineNotificationState | null> => {
      if (storageAvailable) {
        try {
          return await getOfflineNotificationState(scope);
        } catch {
          // Fall back to in-memory state if IndexedDB becomes unavailable.
        }
      }
      return memoryStateRef.current.get(scope) ?? null;
    },
    [storageAvailable],
  );

  const commitChanges = useCallback(
    async (
      scope: string,
      expectedEmailState: string | null,
      nextEmailState: string,
      newEmailIds: string[],
    ): Promise<{ committed: boolean; notifyEmailIds: string[]; enabled: boolean }> => {
      if (storageAvailable) {
        try {
          return await commitOfflineNotificationChanges(
            scope,
            expectedEmailState,
            nextEmailState,
            newEmailIds,
          );
        } catch {
          // Fall back to in-memory cursor tracking if IndexedDB fails.
        }
      }
      const current = memoryStateRef.current.get(scope) ?? {
        cacheScope: scope,
        emailState: "",
        enabled: enabledRef.current,
        notifiedEmailIds: [],
        updatedAt: 0,
      };
      const plan = planOfflineNotificationCommit(
        scope,
        current,
        expectedEmailState,
        nextEmailState,
        newEmailIds,
      );
      if (!plan.committed || !plan.state) {
        return { committed: false, notifyEmailIds: [], enabled: current.enabled };
      }
      plan.state.enabled = enabledRef.current;
      memoryStateRef.current.set(scope, plan.state);
      return {
        committed: true,
        notifyEmailIds: plan.notifyEmailIds,
        enabled: plan.state.enabled,
      };
    },
    [storageAvailable],
  );

  const persistEnabled = useCallback(
    async (scope: string, enabled: boolean): Promise<void> => {
      if (storageAvailable) {
        await setOfflineNotificationsEnabled(scope, enabled);
      }
      const existing = memoryStateRef.current.get(scope);
      memoryStateRef.current.set(scope, {
        cacheScope: scope,
        emailState: existing?.emailState ?? "",
        enabled,
        notifiedEmailIds: existing?.notifiedEmailIds ?? [],
        updatedAt: Date.now(),
      });
      applyEnabled(enabled);
    },
    [applyEnabled, storageAvailable],
  );

  useEffect(() => {
    if (localPreview || !offlineScope || !notificationsReady) return;
    let channel: BroadcastChannel;
    try {
      channel = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
    } catch {
      return;
    }
    channelRef.current = channel;
    channel.onmessage = (event: MessageEvent<unknown>) => {
      const payload = event.data as Partial<BroadcastPayload> | null;
      if (!payload || payload.cacheScope !== offlineScope) return;
      if (payload.type === "inbox-changed") {
        refreshInboxWhenVisible();
      } else if (
        payload.type === "preference-changed" &&
        typeof payload.enabled === "boolean"
      ) {
        applyEnabled(payload.enabled);
      }
    };
    return () => {
      channel.close();
      if (channelRef.current === channel) channelRef.current = null;
    };
  }, [
    applyEnabled,
    localPreview,
    notificationsReady,
    offlineScope,
    refreshInboxWhenVisible,
  ]);

  useEffect(() => {
    if (localPreview || !notificationsReady || !offlineScope) return;
    const scope = offlineScope;
    let active = true;
    let pageActive = true;
    let sessionEnded = false;

    function deliverAlerts(
      notifyEmailIds: string[],
      page: InboxChangesBody,
    ) {
      const formatted = formatMailNotificationContent(
        notifyEmailIds,
        page.newInboxMessages,
      );
      if (!formatted) return;

      const openTarget = () => {
        onOpenTargetRef.current(formatted.target);
      };

      const isFocusedVisible =
        document.visibilityState === "visible" && document.hasFocus();

      if (
        typeof Notification !== "undefined" &&
        Notification.permission === "granted" &&
        !isFocusedVisible
      ) {
        try {
          const browserNotification = new Notification(formatted.title, {
            body: formatted.body,
            tag: formatted.tag,
            icon: "/logo.png",
          });
          browserNotification.onclick = () => {
            browserNotification.close();
            try {
              window.focus();
            } catch {
              // Ignore focus errors in restricted contexts.
            }
            openTarget();
          };
        } catch {
          // Polling and list refresh continue when the browser blocks a notification.
        }
      }

      if (document.visibilityState === "visible") {
        toast(formatted.title, {
          description: formatted.body,
          duration: 6000,
          action: {
            label: formatted.target ? "Open" : "View Inbox",
            onClick: openTarget,
          },
        });
      }
    }

    async function pollInboxChanges(signal: AbortSignal) {
      let sawInboxChanges = false;
      try {
        const state = await readState(scope);
        let sinceState = state?.emailState || null;
        for (let pageIndex = 0; pageIndex < 5 && !signal.aborted; pageIndex += 1) {
          const page = await requestInboxChanges(scope, sinceState, signal);
          if (signal.aborted) break;
          const committed = await commitChanges(
            scope,
            sinceState,
            page.emailState,
            page.newInboxEmailIds,
          );
          if (!committed.committed) break;
          if (!active) return;
          if (page.hasInboxChanges) sawInboxChanges = true;
          if (enabledRef.current && committed.enabled && committed.notifyEmailIds.length > 0) {
            deliverAlerts(committed.notifyEmailIds, page);
          }
          sinceState = page.emailState;
          if (!page.hasMore) break;
        }
        if (active && !signal.aborted) setNotificationStatus(null);
      } catch (error) {
        if (!active || signal.aborted) return;
        if (error instanceof Error && error.message === "sign_in_required") {
          endSession();
          return;
        }
        setNotificationStatus(
          "New mail checks are temporarily unavailable. Use Refresh to retry.",
        );
      } finally {
        if (active && sawInboxChanges) {
          refreshInboxWhenVisible();
          channelRef.current?.postMessage({
            type: "inbox-changed",
            cacheScope: scope,
          } satisfies BroadcastPayload);
        }
      }
    }

    function endSession() {
      if (!active || sessionEnded) return;
      sessionEnded = true;
      updates.stop();
      onSessionEndedRef.current();
    }

    // Followers can share a leader only when they can receive its inbox changes.
    const locks = channelRef.current ? navigator.locks : undefined;
    const updates = createNotificationUpdates({
      cacheScope: scope,
      requestLock: locks?.request.bind(locks),
      poll: pollInboxChanges,
      setTransport,
      onSessionEnded: endSession,
    });

    function updateActivity() {
      const visible = pageActive && document.visibilityState === "visible";
      const online = pageActive && navigator.onLine;
      if (visible && online && inboxRefreshPending.current) refreshInboxWhenVisible();
      updates.update({ visible, online, alertsEnabled: enabledRef.current });
    }
    function onPageHide() {
      pageActive = false;
      updateActivity();
    }
    function onPageShow() {
      pageActive = true;
      updateActivity();
    }

    pollRef.current = updates.pollNow;
    updateActivityRef.current = updateActivity;
    document.addEventListener("visibilitychange", updateActivity);
    window.addEventListener("focus", updateActivity);
    window.addEventListener("online", updateActivity);
    window.addEventListener("offline", updateActivity);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onPageShow);
    updateActivity();

    return () => {
      active = false;
      updates.stop();
      document.removeEventListener("visibilitychange", updateActivity);
      window.removeEventListener("focus", updateActivity);
      window.removeEventListener("online", updateActivity);
      window.removeEventListener("offline", updateActivity);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
      pollRef.current = null;
      updateActivityRef.current = null;
    };
  }, [
    commitChanges,
    localPreview,
    notificationsReady,
    offlineScope,
    readState,
    refreshInboxWhenVisible,
  ]);

  const toggleNotifications = useCallback(async () => {
    if (localPreview || !offlineScope || !notificationsReady) return;
    setNotificationStatus(null);
    try {
      if (notificationsEnabled) {
        await persistEnabled(offlineScope, false);
        const message = "New mail alerts are off for this account.";
        setNotificationStatus(message);
        toast.info(message);
        channelRef.current?.postMessage({
          type: "preference-changed",
          cacheScope: offlineScope,
          enabled: false,
        } satisfies BroadcastPayload);
        return;
      }

      if (!notificationsSupported) {
        const message = "This browser does not support desktop notifications.";
        setNotificationStatus(message);
        toast.error(message);
        return;
      }

      let currentPermission = Notification.permission;
      if (currentPermission === "default") {
        currentPermission = await Notification.requestPermission();
      }
      setPermission(currentPermission);
      if (currentPermission !== "granted") {
        const message =
          currentPermission === "denied"
            ? "Notifications are blocked in browser settings."
            : "Notifications were not enabled.";
        setNotificationStatus(message);
        toast.error(message);
        return;
      }

      await persistEnabled(offlineScope, true);
      const message = "New mail alerts are on for this account.";
      setNotificationStatus(message);
      toast.success(message);
      channelRef.current?.postMessage({
        type: "preference-changed",
        cacheScope: offlineScope,
        enabled: true,
      } satisfies BroadcastPayload);
    } catch {
      const message = "The notification preference could not be saved.";
      setNotificationStatus(message);
      toast.error(message);
    }
  }, [
    localPreview,
    notificationsEnabled,
    notificationsReady,
    notificationsSupported,
    offlineScope,
    persistEnabled,
  ]);

  const sendTestNotification = useCallback(() => {
    if (localPreview || !notificationsSupported) {
      toast.error("This browser does not support desktop notifications.");
      return;
    }
    const currentPermission = Notification.permission;
    setPermission(currentPermission);
    if (currentPermission !== "granted") {
      toast.error(
        currentPermission === "denied"
          ? "Notifications are blocked in browser settings."
          : "Enable new mail alerts first to test desktop notifications.",
      );
      return;
    }
    try {
      const testNotice = new Notification("rekad Mail", {
        body: "New mail alerts are active on this device.",
        tag: `rekad-test-notification-${Date.now()}`,
        icon: "/logo.png",
      });
      testNotice.onclick = () => {
        testNotice.close();
        try {
          window.focus();
        } catch {
          // Ignore focus errors in restricted contexts.
        }
      };
      toast.success("Test notification sent.");
    } catch {
      toast.error("Your browser blocked the test notification.");
    }
  }, [localPreview, notificationsSupported]);

  const pollNow = useCallback(() => {
    pollRef.current?.();
  }, []);

  return {
    notificationsReady,
    notificationsEnabled,
    notificationsSupported,
    notificationPermission: permission,
    notificationStatus,
    notificationTransport: transport,
    toggleNotifications,
    sendTestNotification,
    pollNow,
  };
}
