---
status: approved
---

# Speed Insights plan

Add Vercel Speed Insights to the Next.js App Router root layout to measure
real visits. The pull request covers the pnpm dependency, layout integration,
privacy filter and tests. The performance investigation is read-only.

- Use a client component for the SDK's `beforeSend` callback. Report only known
  page paths and remove query strings and fragments from URLs.
- Keep referrers at origin granularity so telemetry requests cannot forward
  the original page URL through the HTTP referrer header.
- Disable automatic Vercel deployments for the pull request branch. Open the
  pull request against `main` and leave release and activation to Ravel.
- Verify redaction with synthetic message identifiers and run the repo's
  tests, type check, and production build. Record any unavailable checks.
