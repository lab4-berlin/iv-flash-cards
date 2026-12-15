# ADR-0012: Sign-in asks only for `drive.file`, and the app is published

**Status:** Accepted
**Date:** 2026-12-15
**Deciders:** Maya (architect), Ilya (product owner)
**Related issues:** #62 (onboarding), #63 (legacy sheet), #66 (invite runbook)
**Changes:** ADR-0001 and ADR-0008 (the scopes), ADR-0008 "Legacy adoption"

## Context

A new user meets three hurdles before the first screen of the app, and all
three come from one setting:

1. The owner has to add their email to a list of test users in the Google
   console (at most 100).
2. Google shows "Google hasn't verified this app" at sign-in.
3. Google ends their consent every seven days, so they are asked again.

The cause: the app asks for two permissions (ADR-0001, ADR-0005),
`spreadsheets` and `drive.file`. Google classes `spreadsheets` as
**sensitive**. An app with a sensitive scope can only leave "Testing" after
Google's full verification, and while it is in "Testing" the three hurdles
above apply.

What the app does with the permission:

- Every file it touches is one it created itself: the sheet (through the
  Drive API, ADR-0008), the audio folder (ADR-0007) and the clips
  (ADR-0005).
- The only exception is the one-time migration page (`site/migrate.html`),
  which reads a sheet that was made by hand.

What Google says (documentation, read on 15 Dec 2026; not tried yet):

- The Sheets API accepts `drive.file` for files the app created. Google
  lists it as "recommended, non-sensitive".
- An app that asks only for non-sensitive scopes can be set to "In
  production" without verification. Any Google account can then sign in,
  there is no user limit, no warning screen and no seven-day expiry.
- To show the app's name and logo on Google's screen, such an app needs
  "brand verification". It asks for a public homepage that describes the
  app (not only a login page), a privacy policy on the same domain that is
  linked from the homepage, and proof that the domain is ours.

## Decision

### 1. One permission: `drive.file`

`auth.js` asks for `https://www.googleapis.com/auth/drive.file` and nothing
else. All Sheets and Drive calls of the app stay as they are; they only
ever address files the app created.

### 2. The migration page is retired

`site/migrate.html`, `site/js/migratepage.js`, its test and
`docs/migration.md` are removed. Only the owner ever had a hand-made sheet.

Should a hand-made sheet ever have to be brought in again: open both sheets
in Google Sheets and copy the rows of `Words` from row 2 down into the
app's sheet, into the same columns. No code is needed.

### 3. The app is published

In the Google console the app is "External" and "In production". There is
no list of test users.

### 4. Two public pages for Google's brand verification

Both are static files under `site/`, readable without signing in:

- `about.html`: what the app is and does, a link to the app and a link to
  the privacy page. This is the "homepage" given to Google.
- `privacy.html`: what the app reads and writes, and where it is kept.

The sign-in screen links to both. The privacy page states only what is
true of the code, and is changed in the same pull request as any change
that makes one of its sentences untrue.

What it has to say today:

- Sign-in is Google's. The app receives a short-lived access token and
  keeps it in the page's memory only.
- The app can see and change only the files it created in the user's
  Google Drive: one spreadsheet and one folder of audio clips. It cannot
  see any other file.
- There is no server of ours. Words, progress and clips stay in the user's
  Google account. The page is served by GitHub Pages.
- On the device, the browser keeps: the user's own Gemini API key if they
  entered one, saves that have not reached the sheet yet, a copy of today's
  challenge state, and the sound setting.
- When the user imports words, the words are sent to Google's Gemini API
  under the user's own key. Nothing is sent anywhere else.
- No analytics, no advertising, no tracking.

### 5. The order of the rollout

1. The code change (points 1, 2 and 4) is released while the app is still
   in "Testing".
2. One pass by a person with a real account (ADR-0011). Before it, the
   person removes the app's access in their Google account. Without that
   step the pass proves nothing: Google's sign-in library adds permissions
   that were granted earlier to a new token, so the old `spreadsheets`
   grant would still be in it.
3. Only then the console steps: the scopes, the branding, publishing, and
   the request for brand verification.

Publishing before step 1 would show the warning to everybody, because the
released app would still ask for a sensitive scope.

## Consequences

- Anybody with a Google account can use the app. Inviting someone is
  sending a link. The invite runbook of #66 is no longer needed in its
  planned form; what replaces it is a product question.
- Existing users notice nothing. Their earlier grant covers the smaller
  request, so they are not asked again.
- Until Google has finished the brand verification, sign-in works, but
  Google's screen does not show the app's name and logo.
- The app can never open a sheet it did not create. "Use my existing
  sheet" would need Google's file picker, which works with `drive.file`.
  It is not planned and stays possible.
- A stub cannot show whether Google accepts every call under `drive.file`.
  If the pass of step 2 fails, the change is one line to take back, and no
  data is touched by it.
- The privacy page is a promise. A change to what the app sends or stores
  now includes a look at that page.
- Nothing changes for the AI key (ADR-0004). How a new user gets to their
  first words without one is a separate question.

## Alternatives considered

- **Keep `spreadsheets` and go through Google's full verification.** It
  asks for a written justification and a demo video, takes weeks, and buys
  nothing: the app does not need to see other spreadsheets.
- **Stay in "Testing".** The three hurdles stay.
- **"Personal" mode.** No warning and no test users, but only the account
  that created the project can sign in.
