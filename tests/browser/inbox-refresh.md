# Inbox browser regression

Use a dedicated signed-in test mailbox on a test instance that accepts
sign-in. Prepare two approved synthetic arrivals and an already-read synthetic
message. Use the first Inbox page with search and filters cleared.

1. Open DevTools **Network**, enable **Preserve log**, and load the Inbox in a
   fresh page. Confirm `GET /api/mail` returns 200 and the list and unread count
   in the browser tab match its response. Clear the network log after the list
   finishes loading.
2. Make the first synthetic message available. Keep the Inbox visible and
   online for more than three minutes, then switch away and back. Confirm the
   log contains the expected `GET /api/auth/status` check and zero automatic
   `GET /api/mail` or `/api/mail/notifications*` requests. The new message and
   its unread count should appear only after the next load.
3. Click **Refresh messages**. Confirm a fresh `GET /api/mail` returns 200
   and updates both the list and the tab's unread count. Make the second
   synthetic message available, then reload the page and confirm the initial
   `GET /api/mail` displays it.
4. Select another mailbox and return to Inbox. Confirm both listings load.
   Open the already-read synthetic message and click **Refresh message**.
   Confirm the detail reloads and the message stays open. Click **Back to
   conversation**, then confirm **Refresh conversation** reloads the thread.
5. Open **Settings**. Confirm the profile picture and password sections
   remain and the Notifications section, alert toggle, and test button are
   absent. Confirm the header bell is absent. Throughout the run, check for
   zero permission prompts, new-mail toasts, or desktop alerts. Repeat with a
   profile that previously enabled alerts on this test origin.

## Legacy browser storage

On the same test origin, use a disposable profile with a version 2
`rekad-offline-mail` database from the previous build and synthetic records in
the `notifications` store for the active and a second account scope. Before
loading the changed build, note the active record and its scope. After
startup, confirm the database is still version 2 and the active record is
unchanged. The second scope's record should be gone. Sign out using the
account menu and confirm the store is empty and the
`rekad-mail-offline-scope` local storage key is gone.
