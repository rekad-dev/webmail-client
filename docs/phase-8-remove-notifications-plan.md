---
status: approved
approved: 2026-12-20 by Ravel
---

# Phase 8 — Remove webmail notifications

## Objective

Carry out Ravel's 2026-12-20 decision to remove browser alerts and the
long-lived connection that drives them. An open webmail tab on `main` starts
a server-sent event (SSE) stream and a one-minute notification poll when the
account is ready, even with alerts off. A supported stream stays open for up
to 45 seconds after setup and the client reconnects after 250 ms. Eliminating
that work removes the notification feature's Vercel Hobby provisioned-memory
risk. This plan starts from `main` at `4d7308e`.

## Inbox behavior

Use the existing load and manual Refresh paths. New mail appears when Ravel
clicks **Refresh messages** or opens webmail again in a fresh page load.
Ordinary mailbox navigation still loads the selected mailbox. Leaving the
same Inbox open or switching back to its tab does not fetch new mail on a
timer. The header bell, Settings → Notifications, desktop alerts, in-app
new-mail toasts, and click-through from alerts disappear.

| Option | What Ravel sees | Extra inbox requests in eight hours | Provisioned memory in eight hours, including the session guard |
| --- | --- | ---: | ---: |
| **1. Refresh and fresh page loads (selected)** | New mail appears on Refresh or reopening. An idle Inbox waits for the next load. | 0 | ~0.13 GB-hours |
| 2. Add a visible Inbox timer | New mail also appears within about three minutes plus request time while the personal Inbox list is visible and online. Refresh and reopening still work. | Up to 160 | ~0.22 GB-hours |

This release uses option 1. It keeps the existing Inbox load and avoids idle
mail requests. With option 2, a three-minute timer would run only on the
visible, online, unfiltered first page of the personal Inbox list. Each
tick would use the same authenticated `GET /api/mail` listing path, with one
list request in flight per tab. It would
skip busy or hidden tabs, with no catch-up bursts or scheduled shared-account
lookup. Both options remove streaming, notification polling, and alerts.

The estimate uses one continuously visible and online tab, quiet mail, 2 GB per
Vercel function instance, and one second per short request. Both options
include roughly 240 two-minute auth checks (240 × 1 s × 2 GB ÷ 3,600).
Option 2 adds up to 160 list reads (about 0.09 GB-hours). At three seconds per
list read, those reads would use about 0.27 GB-hours. Ordinary opens, manual
refreshes, and other traffic are outside both estimates.

For comparison, the same model for `main` with supported SSE adds about
28,644 stream instance-seconds and 480 notification-poll instance-seconds to
the auth checks, or about 16.31 GB-hours total. That uses one second of stream
setup and a 45-second response per 46.25-second cycle. Vercel counts the time an
instance has pending work, including I/O wait. Concurrent requests can share
an instance. These are occupancy estimates, with billed usage to be measured
after release. [Vercel Functions usage and pricing](https://vercel.com/docs/functions/usage-and-pricing) · [Function memory defaults](https://vercel.com/docs/functions/configuring-functions/memory)

## Scope and files

| Area | Remove from `main` |
| --- | --- |
| API and duration limits | `app/api/mail/notifications/route.ts` (poll `POST`, `maxDuration = 15`) and `app/api/mail/notifications/stream/route.ts` (SSE `GET`, `maxDuration = 60`). Delete `lib/jmap/mail-notification-route.mts`, `lib/jmap/mail-notification-request.mts`, and `lib/jmap/mail-notification-stream-route.mts`. |
| JMAP | Delete `lib/jmap/event-source.mts` (event URL expansion, SSE parsing, and state-change handling). In `lib/jmap/client.mts`, remove `openJmapOAuthEventStream`, `runJmapOAuthInboxChanges`, their result/error types and notification-only helpers and constants for cursor reads, membership and alert summaries. Drop the stream URL from the operational JMAP context. Keep discovery-time validation of advertised endpoints and the shared JMAP helpers used by offline sync and normal mailbox reads. |
| Browser | Delete `components/mail/use-mail-notifications.ts` and `components/mail/notification-helpers.ts`. This removes `EventSource`, its reconnect and debounce timers, the notification poll and its visibility and network listeners, the `rekad-mail-notifications` BroadcastChannel, the in-memory cursor fallback, browser permission checks and requests, desktop alerts, test alerts, and new-mail toasts. |
| Inbox | In `app/inbox-client.tsx` remove alert readiness and preference state, notification storage reads, the hook wiring and inbox invalidation callback, alert navigation (`openNotificationTarget`), `pollNotificationsNow()` from manual Refresh, the bell and alert status indicator, and the Settings notification props. |
| Settings and styles | In `app/settings/settings-view.tsx` remove `SettingsNotificationProps` and the full Notifications section, including transport status, the alert toggle and **Send test notification**. Remove the unused `bell` icon from `app/mail-icons.tsx` and notification-only selectors in `app/globals.css` and `app/reference-ui.css`. |
| Local cursor | Remove `getOfflineNotificationState`, `commitOfflineNotificationChanges`, and `setOfflineNotificationsEnabled` from `lib/offline/mail-cache.mts` and the alert record type and deduplication planner from `lib/offline/mail-cache-model.mts`. Retain the legacy store and its account and sign-out cleanup as described below. |

Update the Phase 8 direction in `PROMPT.md`, `docs/roadmap.md`,
`docs/progress.md`, `_harness/tracking/feature_list.json`, and
`_harness/tracking/progress.md` during implementation. Update the current safe
step in `_harness/tracking/session-handoff.md`, the forward-looking scope in
`_harness/memory/project.md`, and the alert reference in
`archive/offline-copies/README.md`. Preserve historical verification entries.
Record the release result after verification.

### Keep

- The authenticated `GET /api/mail` route, initial inbox load, mailbox and
  shared-account navigation, pagination, search, the existing Refresh button
  and loading/error behavior, and refreshes after mailbox actions. Preserve
  Refresh for an open conversation or message and the Inbox unread count in
  the tab title from the latest listing.
- The independent `/api/auth/status` check in `components/mail/use-session-guard.ts`
  and the account-switch BroadcastChannel in
  `components/mail/account-request-scope.tsx`. Keep the current session and
  account checks on each mailbox request.
- `/settings` and its other controls. Keep compose/send feedback and the shared
  toast component for their existing uses.
- `/api/mail/offline-scope`, startup account-scope cleanup, the disabled
  offline-copy path (including `/api/mail/offline-sync`), and its cache and
  sign-out cleanup.
  `public/sw.js` retires an earlier offline-shell worker and clears its cached
  shell. Keep it, the existing retirement path in `app/inbox-client.tsx`, and
  `archive/offline-copies/sw.js`. New-mail alerts use the window Notification
  API. There are no alert workers or Web Push subscriptions to remove.
- `.vercelignore` and the route limits for other features. `main` has no
  `vercel.json`. The deployment exclusions belong to PR branches. PR #2 sets
  a 25-second stream limit. Deleting the routes removes the only notification
  duration overrides on `main`.

`components/mail/notification-updates.mts`, its Web Lock coordination and
`tests/mail-notification-updates.test.mts` exist only in PR #2. Starting from
`main` leaves them out of this work. [PR #2](https://github.com/rekad-dev/webmail-client/pull/2)

## Out of scope

Replacement alert channels, background push, changes to mail delivery or
Stalwart settings, reactivating offline copies, and changes to Speed Insights
or session polling. The periodic timer is an alternative for review.

## Privacy and stored data

New-mail checks stop fetching and sending sender names, addresses, subjects,
message IDs, and thread IDs for alerts. Existing mailbox views still fetch
the data they display through the authenticated account. No mail, linked
account, or server-side setting requires a migration.

Keep IndexedDB `rekad-offline-mail` at version 2, including its legacy
`notifications` store keyed by `cacheScope`. Its `enabled` preference,
`emailState` cursor, `notifiedEmailIds` and `updatedAt` become unused. Leave
records in place on upgrade so rollback can open the same database. At the
existing account-scope purge, delete other accounts' legacy records by key.
Clear the legacy store when existing sign-out cleanup runs. Keep the shared
`rekad-mail-offline-scope` localStorage key and offline message/account stores.
Notification permission previously granted or blocked for the site stays in
the browser's settings. The new client neither reads it nor prompts for it.

## Acceptance criteria and verification

1. Remove the six suites dedicated to this feature
   (`tests/jmap-event-source.test.mts`, `tests/jmap-inbox-changes.test.mts`,
   `tests/mail-notification-helpers.test.mts`,
   `tests/mail-notification-request.test.mts`, `tests/mail-notification-route.test.mts`,
   and `tests/mail-notification-stream-route.test.mts`). Remove only the
   notification cursor deduplication case from `tests/offline-cache-model.test.mts`.
   Keep the mailbox route, discovery, offline cache and sync, and session tests.
2. Run `pnpm test`, `pnpm typecheck`, `pnpm build`, and `git diff --check`.
   Check the build route list and make direct requests to the two removed
   notification URLs. Both must be absent and return 404, with no SSE response.
   Signed-out `GET /api/mail` must still require authentication. The
   [build check](../tests/build/webmail-routes.test.mts) verifies all three.
   Run it against a local production build from two terminals.

   ```sh
   pnpm build
   AUTH_TRUST_HOST=true \
     AUTH_SECRET="$(node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("base64url"))')" \
     pnpm start --hostname 127.0.0.1 --port 3000
   ```

   ```sh
   node --test tests/build/webmail-routes.test.mts
   ```

3. Follow the [Inbox browser regression](../tests/browser/inbox-refresh.md)
   with synthetic mail. Start on a signed-in Inbox and confirm that a fresh
   `GET /api/mail` renders the listing. Make another message available and
   leave the Inbox open for more than three
   minutes and switch away and back. The Network panel should show the
   existing auth check but zero automatic mail fetches or notification
   requests. Click **Refresh messages** and confirm it issues a fresh
   `GET /api/mail` and shows the new item and unread count. Make a second new
   message available and verify that a fresh page load shows it. Check
   Settings, mailbox switching, and Refresh inside a thread or message. In both
   a fresh browser profile and one that previously enabled alerts, confirm the
   bell, permission prompt, in-app new-mail toast, and desktop alert are absent.
4. With a browser profile containing legacy cursor/preferences, verify that
   startup preserves the existing version and active account's records and
   that normal account cleanup and sign-out still clear the intended records.
   Use a dedicated test account and approved synthetic mail for signed-in
   validation. The production origin guard limits this stage to signed-out
   checks. Run the signed-in smoke check after an approved promotion.

## Rollout and rollback

1. After Ravel approves the spec, implement from current `main` and run the
   checks above. Capture the deployment serving `webmail.rekad.id` just
   before staging. On 20 December 2026 it is `dpl_Dgj4m4F42F13EyD3RVa4qZX5kNSV`
   in Singapore.
2. Stage the reviewed commit on the active project as a protected production
   build in `sin1` using `--prod --skip-domain`. Confirm its region, commit,
   and separate URL. Keep the implementation off auto-deployed `main` while
   validating the stage, and coordinate any other production deployment so
   the old deployment stays eligible for rollback. [Vercel staging and promotion](https://vercel.com/docs/deployments/promoting-a-deployment#staging-and-promoting-a-production-deployment)
3. Verify the signed-out routes on the protected URL and confirm the
   production domain still resolves to the recorded deployment. Preserve the
   existing trusted origin and session rules. Once Ravel approves promotion,
   promote that exact build. Confirm the production domain and `sin1`, then
   run the signed-in Inbox and Network smoke checks. Review function activity
   and provisioned-memory usage against a comparable pre-release window.
4. If sign-in, mailbox load, or manual Refresh regresses, use Instant Rollback
   to restore the recorded prior production deployment, then repeat the
   smoke checks. Hobby permits rollback to the immediately previous
   deployment. Keep other promotions, including a Git-triggered promotion,
   out of this rollback window. Retaining the IndexedDB schema makes the old
   bundle compatible with the same browser data. [Vercel Instant Rollback](https://vercel.com/docs/instant-rollback#eligible-deployments)

## Related pull requests, effort, and risks

- PR #1 (Speed Insights) is independent. It can proceed on its own review and
  release schedule. [PR #1](https://github.com/rekad-dev/webmail-client/pull/1)
- PR #3 supersedes PR #2 after the decision to remove notifications.
  [PR #2](https://github.com/rekad-dev/webmail-client/pull/2)
- Allow half to one engineering day for removal, documentation and local
  checks, plus about half a day for staging and verification once access
  and test mail are available.
- An open Inbox can become stale until the next load. Refresh stays visible.
  Tabs running old JavaScript can still try the removed endpoints until
  reloaded. Have the release reviewer reload any open Inbox tabs and check
  function activity for lingering requests after promotion.
