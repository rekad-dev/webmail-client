# Offline copies (archived 2026-10-28)

The "save a message on this device" feature is switched off. Nothing here is
loaded by the app.

- `offline.html`, `offline.css`, `offline.js`, `sw.js`: the static offline page
  and its service worker, moved out of `public/`. `public/sw.js` is now a
  retirement worker that clears the old cache and unregisters itself.
- The save and sync code in `app/inbox-client.tsx` and the
  `/api/mail/offline-sync` route remain behind `OFFLINE_COPIES_ENABLED` in
  `lib/offline/feature.mts`.
- `lib/offline/mail-cache*.mts` still handles startup and sign-out cleanup.
  IndexedDB version 2 keeps the legacy `notifications` store for rollback.
  Cleanup purges records by account key without reading alert preferences.

To bring it back, set the flag to `true`, move the three offline files and the
original `sw.js` back into `public/`, and re-add the sign-in page link.
