---
status: approved
approved: 2026-12-20 by Ravel
---

# Phase 8 — Reduce notification connection time

## Objective

Reduce the time an open tab holds a function instance busy while keeping new
mail visible and preserving account-scoped checks and alerts.

## Scope and approach

- Use Web Locks to give one visible tab per account ownership of automatic
  checks and streaming. Use the existing BroadcastChannel to tell other tabs
  to refresh. If either API is unavailable, each eligible tab polls and
  skips the stream. This avoids races from a home-grown tab election.
- Stream only while the leader is visible, online, and has alerts enabled.
  Close it as soon as it loses any of those conditions. Allow 10 seconds of
  streaming and 50 seconds between normal connections. Retry failures after
  50, 100, 200, then at most 300 seconds. A normal rotation resets the backoff.
  Keep an independent one-minute poll for the gaps and failures.
- Check on return to a visible tab or on reconnect. Visible tabs with alerts
  off check every three minutes. Hidden tabs with alerts on check every
  minute, using the same lock for each short check when available. Hidden
  tabs with alerts off wait until visible.
- Start the first stream after the first check completes. Leave unrelated
  startup calls and the two-minute auth status check in place. Use a
  25-second function limit for the stream to allow for authentication and
  discovery. A shorter limit alone would cause more reconnects. Visibility
  is sufficient to gate background work without inferring user idleness.

## Latency and security

The current stream checks as events arrive with a 250 ms debounce, with a
one-minute polling fallback. The change keeps event-driven checks during
each open window. Between windows and on polling fallback, alerts can take
up to about a minute plus request time. Background timer throttling can
extend that delay. With alerts off, the visible inbox can take about three
minutes to update, or it can update on return or manual refresh.

Every request still uses the server-side session and JMAP account checks.
Use the existing tab-account request scope for stream fetches and keep the
stored cursor and alert deduplication. Coordinate tabs with the opaque
account scope and broadcast only change and preference signals.

## Verification

Add Node tests for tab ownership and handoff, visibility, alerts off,
normal rotation, failure backoff, polling fallback, and cancellation.
Run the full suite, typecheck, and build. Estimate eight-hour instance
occupancy with stated assumptions. Push a PR from main with automatic
deployment disabled on its branch. Signed-in browser and production
measurements can follow after a separately approved release.
