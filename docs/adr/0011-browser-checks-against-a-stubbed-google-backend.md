# ADR-0011: Browser checks against a stubbed Google backend

**Status:** Accepted
**Date:** 2026-12-06
**Deciders:** Maya (architect)
**Related issues:** #101 (first use), #102 (where the need showed)

## Context

The testing strategy so far: all logic is in pure modules under
`node --test`; `auth.js`, `sheets.js` and the screens are thin adapters
"verified manually". "Manually" assumed a person on `localhost:8000`,
signed in with a real Google account.

#102 showed that this is not what happens:

- The developer agent cannot sign in. `site/js/config.js` is not in the
  repository, and Google sign-in is interactive and bound to a person's
  account.
- So #102 was checked by driving the real page in desktop Chrome from a
  script, with the Google endpoints replaced by stubs. That worked well
  (130 behaviour checks, and it found a real focus bug), but the harness was
  thrown away: it is not in the repository, cannot be reviewed, and the next
  task has to build it again.
- `main` deploys to production on every push. Whatever a task could not
  check is checked by the users.

#101 has five tasks that need the same stub, extended by the `Activity`
tab, and checks no single task can do alone (two devices on one sheet, a
day change).

Alternatives considered:

1. **Keep throwaway harnesses.** No decision needed. Rejected: the cost is
   paid again in every UI task, and "what was checked" stays unreviewable.
2. **A test Google account for the agents.** Tests the real API. Rejected:
   it puts account credentials in the agents' hands, and Google's sign-in
   challenges make it unreliable.
3. **A full end-to-end suite in CI** (a test runner plus a downloaded
   browser on every push). Rejected for now: it slows every push and brings
   a framework into a project that has none. The harness below can grow
   into it later.
4. **A committed, developer-run harness.** Chosen.

## Decision

A small harness lives in `tools/browser-check/`, outside `site/`.

- **What it does.** It serves the working copy's `site/` on a free port,
  opens it in the system's Google Chrome, and replaces only the Google
  side: `js/config.js`, the sign-in script, and the Drive and Sheets REST
  calls. The page, its modules, `localStorage`, the `<audio>` element and
  the browser's own policies are real. Nothing under `site/` is changed for
  a check. Every request that does not go to the served `site/` is answered
  by the stub, so a check never reaches the internet.
- **The stubbed sheet** is one in-memory spreadsheet with the app's tabs
  (`Words`, `Settings`, `Activity`), answering the value reads, updates,
  appends and `addSheet` the app sends. It records every write, can be told
  to fail (for the not-saved paths), and can be shared by two browser
  contexts (two devices on one account). The clock is set through the
  browser driver, so a day change can be checked.
- **Dependency.** `playwright-core` only, in the harness's own
  `package.json`. It drives the installed Chrome; no browser is downloaded.
  The root `package.json`, `npm test` and CI are unchanged, and the app
  still has no dependency and no build step.
- **Not in CI.** A developer runs the checks for the screens a task
  touches and says in the PR which ones ran, what was real and what was
  stubbed.
- **Checks are kept.** Each task adds its scenarios as scripts under
  `tools/browser-check/checks/`, so later tasks can re-run them.
- **A stub proves behaviour, not Google.** It cannot show that the real
  Sheets API accepts a request, or what a clip sounds like. So a change to
  screens, saving or audio gets one pass by a person with a real account
  before it reaches `main`. The PR lists what that pass has to cover. A
  feature that is built by several tasks collects on a feature branch and
  is released after that pass.

For a person, the local setup is one file: `site/js/config.js` with the
OAuth client ID, which is not a secret and is served by the production
site.

## Consequences

- UI tasks start from a working stub instead of writing one, and their
  checks can be read and repeated.
- The stub has to follow the app's use of the Google APIs. A request the
  stub does not know fails loudly (HTTP 500, and the check exits non-zero),
  so a missing case shows up as a failed check, not as a silent pass. The
  exit code is needed because the app swallows some failed requests.
- The stub can be wrong about Google. The pass by a person is what covers
  that, and it is the only step that needs a human.
- Nothing in `tools/` is deployed: the deploy job uploads `site/` only.
- Developers need Google Chrome and Node 22 or newer installed, which they
  already do. The harness was run on Node 22, 23 and 24 on macOS; it is not
  run in CI, so no other system is covered.

## Changes after acceptance

- **2026-12-07:** three sentences made exact after the review of PR #117:
  the stub answers every request that does not go to the served `site/`;
  an unknown request also makes the check exit non-zero; Node 22 is the
  minimum (#118).
