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
true of the code and of how the page is delivered, and is changed in the
same pull request as any change that makes one of its sentences untrue. A
change to how the page is delivered (DNS, Cloudflare, the Google console)
is in no pull request: whoever makes it changes the page with it.

What it has to say today. The list was checked on 15 Dec 2026 against
three things, and each item names its source:

- **code**: `main`, with the scope change of decision 1;
- **measured**: the page as `https://flash-cards.lab4.berlin` delivers it
  to Chrome, before sign-in, from an address in the US;
- **docs**: what Google, GitHub and Cloudflare write about their side.
  Nobody looked into the Google console or the Cloudflare account.

**Sign-in and permission**

- Sign-in is Google's. The page loads Google's sign-in library from
  `accounts.google.com` at every start, and the sign-in screen is a window
  of Google's. The app receives a short-lived access token, keeps it in
  the page's memory only and sends it only to the Sheets and Drive APIs.
  It never asks for a name or an email address. (code)
- The app asks for one permission: the files it created in the user's
  Google Drive. These are one spreadsheet, one folder and the audio clips
  in the folder. With this permission it cannot see any other file.
  (code, docs)
- An account that gave the app the wider permission before this change
  (`spreadsheets`: all its spreadsheets) goes on giving it. Google's
  library adds earlier grants to every new token (`include_granted_scopes`,
  on unless switched off; the released page sends it). The app does not
  use it. It ends when the person removes the app's access in their Google
  account. (measured, docs; not tried with a real account)

**What the app does with the files**

- The spreadsheet holds the words with their translations and example
  phrases, the progress (per word: counts, dates and the next review; per
  day: the daily challenge), two settings (the language being learned and
  the daily goal) and the IDs of the audio clips. The folder holds the
  clips. (code)
- The app creates the spreadsheet at the first sign-in and the folder with
  the first clip. It reads the spreadsheet at every start and a clip when
  it is played. It writes after every answer in a review or a daily
  challenge, when words are imported, when "Generate missing audio" fills
  empty cells and adds clips, when the language is chosen, and when a tab
  or a header row is missing at start. It never deletes a row or a file.
  (code)

**What is kept, and where**

- There is no server of ours and no database. Words, progress and clips
  are stored in the user's Google account. The device holds only what the
  next item lists. (code)
- On the device, in the browser's `localStorage`: the user's Gemini key,
  from the moment Google accepted it until they remove it; answers and
  challenge days that have not reached the sheet yet (row numbers, counts
  and dates, no words); the last challenge day answered on this device,
  which stays until a later day replaces it; the sound setting, while
  sound is off. The names of the two entries for challenge days contain
  the ID of the spreadsheet. (code)
- The app sets no cookie and uses no IndexedDB, no cache storage and no
  service worker. Google's sign-in window sets Google's own cookies, on
  Google's address. (code, measured)

**What is sent, and to whom**

- To Google's Sheets and Drive APIs (`sheets.googleapis.com`,
  `www.googleapis.com`), with the token: every read and write of the files
  above. (code)
- To Google's Gemini API (`generativelanguage.googleapis.com`), under the
  user's own key, in three situations: an import, "Generate missing audio"
  (each with its Retry) and "Check my key". (code)
  - For each new word: the word, the name of the language, and every word
    of that language that is already in the sheet. There is one request
    per new word, so the whole list goes out once per word.
  - For each clip: the text to be spoken, with a language code and a voice
    name. The text is the word, its translation, the example phrase or
    the translation of the phrase: four requests per word.
  - "Generate missing audio" sends, per row, what is missing. No example
    phrase: the same as for a new word. A phrase without a translation:
    the phrase. A missing clip: its text, as above.
  - "Check my key": the key as typed, alone, before it is saved. A key
    that Google rejects was sent too; it is not kept.
  - Every request carries the key. A request that meets the rate limit is
    sent again.

  What Google does with these requests is Google's matter. For a free key
  Google says it uses them to improve its products, except for people in
  the EEA, Switzerland and the UK. (docs)
- To the maker of the browser, in some browsers. In a review or a daily
  challenge, when the clip of a word or of its example phrase is missing
  or cannot be loaded or played, the browser's own voice speaks the word
  or the phrase. The app takes the first voice the browser offers for the
  language and does not ask whether that voice is on the device. A voice
  that is not sends the text to its maker. Listen never uses the browser's
  voice. (code, docs)
- To Cloudflare and GitHub, for the page itself. `flash-cards.lab4.berlin`
  points to Cloudflare, which passes every request on to GitHub Pages.
  Both receive the IP address; GitHub logs and stores it. Cloudflare adds
  its Web Analytics script to the page. The script comes from
  `static.cloudflareinsights.com` and reports the page's address, how long
  it took to load, how much memory it uses and the browser engine. It sets
  no cookie. None of this is in the repository. (measured, docs)
- Nowhere else. The code names no other host and has no analytics, no
  advertising and no tracking of its own. Two links leave the app when the
  user follows them: to `aistudio.google.com` and to their spreadsheet on
  `docs.google.com`. (code)

**What the maker can see**

- Not the words, the progress, the clips, the key or the Google account.
  They travel between the browser and Google only. (code)
- In Cloudflare, as the holder of `lab4.berlin`: page views, visits,
  countries, referring sites, browsers and devices, and a sample of single
  requests that can be filtered by IP address. (docs)
- In the Google console: how many requests the app makes to the Sheets
  and Drive APIs, with error rates and response times, and the email
  addresses on the list of test users for as long as the list exists.
  Nothing of the Gemini requests: they belong to the user's own key.
  (docs)
- Whoever writes to the contact address.

Two of these items can be removed instead of written on the page. The
product owner decides:

- Cloudflare in front of the page. With the DNS record of `flash-cards`
  set to "DNS only", a browser connects to GitHub Pages directly, and the
  Cloudflare items go. With Web Analytics alone switched off, Cloudflare
  still receives every request. (docs)
- The earlier `spreadsheets` grant. With `include_granted_scopes: false`
  in `auth.js`, a new token carries `drive.file` only, for every account.
  (docs)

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
