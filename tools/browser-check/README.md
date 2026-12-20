# Browser checks

A developer cannot sign in to Google from a script. So a screen is checked by
driving the real page in Google Chrome, with only the Google side replaced by
a stub. The decision and its limits are in
[ADR-0011](../../docs/adr/0011-browser-checks-against-a-stubbed-google-backend.md).

Nothing here is deployed, and nothing here runs in CI or in `npm test`. A
developer runs the checks for the screens a task touches and says in the pull
request which ones ran.

## Install and run

You need Node 22 or newer and Google Chrome installed. No browser is
downloaded; the only dependency is `playwright-core`.

```sh
cd tools/browser-check
npm ci
node checks/smoke.mjs             # headless
HEADED=1 node checks/smoke.mjs    # in a Chrome window you can watch
```

- No server has to be running. Each run serves this working copy's `site/` on
  a free port and starts its own Chrome, so several runs and several
  worktrees can check at the same time.
- A check prints one `PASS` or `FAIL` line per check and exits non-zero when
  one fails.
- A run writes nothing into the working copy.

| Check | What it covers |
|---|---|
| `checks/smoke.mjs` | The app starts and reaches Home; a sheet without the `Activity` tab; a sheet without the `Settings` tab and the five languages of the picker; a blank `Words` tab gets the headers of #143; a sheet with the headers of before #143, and one set to English, still load; a grade is written to its `Words!G:L` range; a failed save shows the banner and is sent again. |
| `checks/home.mjs` | Home with the streak and the Daily challenge button (#108): every Home state at 375×667, 375×550 and 1024×768, measured against `design/mockups/home.html` in the same Chrome; the first paint; Home coming to the front; the day data per spreadsheet; failing writes; a token that has run out (#119); the keyboard and the accessible names; Practice from the new Home. |
| `checks/challenge.mjs` | The daily challenge session (#109) at 375×667 and 1024×768: Card or Choices per word and the "NEW WORD" tag, measured against `design/mockups/daily-challenge.html`; the counter; `✕` and Continue; finishing the day; a small vocabulary, a goal of 1, nothing due; no answer in the first 300 ms of a word, and none and no reveal from a held key; the fade as one unit; grades compared with Practice; a sitting across midnight; sound on and muted; failing writes; Practice as before; a button that starts or leaves a session does not keep the focus (#132). `ONLY="…"` runs the scenarios whose name contains the text. |
| `checks/second-account.mjs` | Two accounts on one device, at the sign-in screen (#123): the first account's token has run out, with a day still pending. A second account signs in there: the page reloads once and Home shows that account's words and day; nothing is written to `Activity` in either sheet, and the first account's pending day and mirror stay in `localStorage`. The first account signs in there again: Home, with no reload. |
| `checks/selfcheck.mjs` | The harness itself: what the stub answers, a refused token request, two devices, two accounts, the clock, the audio log. Run it after a change to `harness.mjs`. It sends unknown requests on purpose and prints them. |
| `checks/finish.mjs` | The challenge finish screen with the streak moment (#110): every finish state at 375×667 and 1024×768, measured against `design/mockups/daily-challenge.html` in the same Chrome; the streak moment step by step on a stopped clock; reduced motion; a sitting across midnight; leaving within the first 400 ms; failing writes and the "not saved yet" line; the Practice row; the keyboard and the accessible names. It plays the Daily challenge from Home, so it needs the challenge session (#109). |
| `checks/pass.mjs` | The whole daily challenge on one branch (#111): the full day and a reload; two devices; the next day; `daily_goal` before and after the first correct answer; a missed day; a day that is not saved and a finish whose write is still in flight; Practice; a token that cannot be had (#119); a second account after an unsaved challenge (#123); another learning language. |
| `checks/review-queue.mjs` | The review queue per spreadsheet (#120): entries under another spreadsheet's key are not written into this sheet and stay where they are; account A's unsaved grades when B signs in on A's sign-in screen; a failed grade is kept under this sheet's key and sent again after a reload; the entries under the key of before #120 are taken over once and the old key is removed. |
| `checks/pages.mjs` | The public pages (#136): `about.html` and `privacy.html` open with no token, make no request to Google and raise no console error, and each links to the other; each has the links of #142 and no other, and no placeholder. The sign-in screen shows About and Privacy. |

## What is real and what is stubbed

| Real | Stubbed |
|---|---|
| Google Chrome, the build installed on the machine | `js/config.js`: a stub client ID (a real `site/js/config.js` on disk is not used) |
| `site/` of this working copy, unchanged: the page, all its modules, the CSS | `accounts.google.com/gsi/client`: a token client that hands out a dummy token, with no popup, or refuses to when a check says so |
| `localStorage`, the `<audio>` element, `speechSynthesis` | Drive: discovery of the spreadsheet and of the audio folder, and clip downloads (silent WAVs) |
| The browser's policies, such as autoplay | Sheets: one in-memory spreadsheet per account |
| Key presses and mouse clicks | Sound output is muted. Speech is spoken at volume 0. |

A check never talks to the internet. Every request that does not go to the
served `site/` is answered by the stub.

**The stub proves behaviour, not Google.** It cannot show that the real
Sheets API accepts a request, or what a clip sounds like. A change to
screens, saving or audio still needs one pass by a person with a real
account before it reaches `main`.

What the stubbed Sheets API does:

| Request | Answer |
|---|---|
| `GET …/values/{range}` | The cells of the range, as strings. Trailing empty cells and rows are left out. An empty range has no `values` field. |
| `PUT …/values/{range}?valueInputOption=RAW` | Writes the cells. `null` leaves a cell as it is. Values that do not fit the range are a 400. |
| `POST …/values/{range}:append?valueInputOption=RAW` | Adds the rows after the last row that holds anything and answers with `updates.updatedRange`. |
| `POST …:batchUpdate` with `addSheet` | Creates the tab. A title that exists is a 400. |
| A read or write on a tab that does not exist | 400, as Google answers. The app relies on that. |
| A call without the token of an account the device knows | 401 |
| A call with one account's token on another account's spreadsheet | 404, "Requested entity was not found.", see [Two accounts](#two-accounts) |
| Anything else | 500, see [Unknown requests](#unknown-requests) |

Ranges can be `Tab!A1:P1`, `Tab!A2:P`, `Tab!A:D`, `Tab!C5` or `Tab`, on any
tab.

Known differences from Google: the stub has no grid limits, no quota and no
delay; an append does not look for a "table" as Google does, it goes after
the last row; a stub token never runs out on the stub's side.

Not known to be the same as Google: the 404 for a file of another account
(a spreadsheet, or a clip with "File not found: <id>."). It is what is
expected for a file the app may not see for this user. Nobody has tried it
with real accounts.

## Write a check

A check is a plain script under `checks/`. Each task adds the scenarios for
its screens there, so that later tasks can run them again.

```js
import { serve, launch, createSheet, openApp, words, screen, until, checklist } from "../harness.mjs";

const { scenario, check, done } = checklist();
const server = await serve();
const browser = await launch();

scenario("Grading the only due word");
const sheet = createSheet({
  words: words(
    { word: "la casa", translation: "house", due: "2026-12-01", interval: 3 },
    "el perro", // a new word
  ),
});
const { page, context, errors } = await openApp(browser, { origin: server.origin, sheet, now: "2026-12-06T10:00:00" });
check("starts on Home", (await screen(page)) === "home", await screen(page));

await page.click("#btn-cards");
await page.keyboard.press("Space");
await page.waitForSelector("#grades:not([hidden])");
await page.keyboard.press("2");
await until(() => sheet.writes.length === 1, { what: "the grade to be written" });
check("the grade went to row 2", sheet.writes[0].range === "Words!G2:L2", sheet.writes[0].range);
check("no page error", errors.length === 0, errors.join(" | "));

await context.close();
await browser.close();
await server.close();
done();
```

`page` and `context` are Playwright objects; use their API to click, type,
wait and read the page.

| Export | What it does |
|---|---|
| `serve()` | Serves `site/` on a free port. Returns `{ origin, close }`. |
| `launch()` | Starts the system's Chrome, headless unless `HEADED=1`, sound output muted. |
| `createSheet({ words, settings, activity, id })` | The in-memory spreadsheet of one account, see [The sheet](#the-sheet). |
| `words(...)` | Builds a `Words` tab, see [The sheet](#the-sheet). |
| `openApp(browser, { origin, sheet, viewport, now })` | A new device: a fresh browser context with empty `localStorage`, the stubs installed, the page opened. Waits until the app has left the loading screen. Returns `{ page, context, sheet, errors }`. |
| `refuseToken(context, on)` | The switch of one device for a token that cannot be had, see [No token](#no-token). |
| `useAccount(context, sheet)` | The switch of one device for the account that signs in, see [Two accounts](#two-accounts). |
| `screen(page)` | The screen on show: `home`, `empty`, `done`, `listen`, `signin`, `error`, `onboard-language`, …, or `card[la casa]:front` and `card[la casa]:back` in a session. |
| `until(probe, { timeout, what })` | Waits for something outside the page, such as a write reaching the sheet. |
| `wordRow(sheet, word)` | The sheet row of a word. |
| `checklist()` | `scenario`, `check(name, pass, detail)`, `note`, `done`. `detail` is printed when the check fails. |
| `take`, `fmt`, `sounds`, `audioState`, `clipLength` | The audio log, see [Audio and speech](#audio-and-speech). |

**`errors`** collects, for the whole context: page errors, `console.error`,
failed loads from `site/`, and requests the stub did not know. A Google call
that the stub refused on purpose is not an error: a missing tab, a call
without a token, the failure switch, a file of another account, offline. A
check should end with `errors` being empty.

`openApp` waits for Home or for the screen the sheet leads to: `empty` for a
sheet without words, `onboard-language` when `learning_language` is not set.

`openApp` also takes `noVoices: true` (the browser then reports no speech
voices), `refuseToken: true` (see [No token](#no-token)) and `context` (see
[Two devices](#two-devices)).

## The sheet

`createSheet` takes each tab as an array of rows, with the header row first.
A tab given as `null` does not exist yet. A tab left out gets its default:

| Tab | Default |
|---|---|
| `words` | Eight new Spanish words (`VOCABULARY`). "el sol" has no phrase and "la mesa" has no clips. |
| `settings` | The header and `learning_language` = `es` |
| `activity` | The header only |

```js
const sheet = createSheet({
  settings: [["key", "value"], ["learning_language", "es"], ["daily_goal", "5"]],
  activity: [
    ["date", "goal", "correct", "done"],
    ["2026-12-05", "10", "10", "1"],
  ],
});
const first = createSheet({ activity: null }); // the Activity tab does not exist yet
```

`words(...)` builds the `Words` tab. Each argument is one word: a string, or
an object with any of these keys.

| Key | Default |
|---|---|
| `word` | required |
| `translation`, `example`, `phraseTranslation` | made up from the word. `example: null` means no phrase. |
| `added`, `language` | `2026-01-01` and one day later for each next word; `es` |
| `due`, `lastReviewed`, `interval`, `shown`, `right`, `wrong` | None of them: a new word. Any of them: a reviewed word. `due` is then required and the others get plain defaults. |
| `clips` | `true`: all clips the word can have. `false`: none. `{ word, phrase, wordEn, phraseEn }` sets single clip IDs; `null` leaves one out. |

The sheet object:

| Member | What it is |
|---|---|
| `id`, `token` | The spreadsheet's ID and the access token of its account: `stub-sheet` and `stub-token`. `createSheet({ id })` makes another account, see [Two accounts](#two-accounts). |
| `tabs` | `tabs.Words`, `tabs.Settings`, `tabs.Activity`: the cells as they are now, all strings. A tab that does not exist is `null`. A check may edit them, for example to act as another device. |
| `writes` | Every write that was applied, in order, as `{ method, range, values }`, with `values` as the app sent them. An append also has `updatedRange`. An added tab is `{ method: "POST", range: null, values: null, addSheet: title }`. |
| `failWrites(status)` | The switch for failed saves. From this call on, every write is answered with this status and changes nothing. `failWrites(false)` lets writes through again. |
| `refused` | The writes that the switch refused. |
| `requests` | Every request the stub saw, as `{ method, target, status }`. For a values call `target` is the range. |
| `clips` | `fetched`: the clip IDs that were downloaded, in order. `delay[id] = ms` delays a clip. `fail[id] = true` fails it with a 500; a number sets the status. |

**Offline.** `await context.setOffline(true)` takes one device offline: its
Google calls fail as they do without a network, and `navigator.onLine` is
`false`. `setOffline(false)` brings it back.

### No token

`refuseToken(context)` makes every token request of one device fail, as when
the Google session has ended or the browser blocked the popup of a silent
request. The token client calls
`error_callback({ type: "popup_failed_to_open" })` and does not call
`callback`. That is the case `auth.js` handles for a blocked popup.
`refuseToken(context, false)` lets token requests succeed again.

```js
const { page, context } = await openApp(browser, { origin, sheet, now: "2026-12-06T10:00:00" });

await context.clock.fastForward(2 * 60 * 60 * 1000); // the app's token has run out
refuseToken(context);                                 // and it cannot get a new one
// … what the app does now
refuseToken(context, false);
await page.click("#btn-signin");                      // this request gets a token
```

- The switch can be changed while the page is open. It counts at the moment
  of a token request.
- To have it on before the app starts, open the device with
  `openApp(browser, { origin, sheet, refuseToken: true })`. The first silent
  request of the app then fails and the app ends on the `signin` screen.
- It does not take away the token the app already holds. That token stays
  valid until its hour is over, so move the clock on first (see
  [The clock](#the-clock)).
- It belongs to the device, not to the sheet: a second device on the same
  sheet still gets its token.

## Two devices

Two devices on one account are two `openApp` calls with the same sheet. Each
has its own `localStorage`; both read and write the same cells.

```js
const sheet = createSheet();
const phone = await openApp(browser, { origin, sheet, viewport: { width: 390, height: 844 } });
const laptop = await openApp(browser, { origin, sheet });
```

To open a second tab on the same device, pass the first one's context:
`openApp(browser, { context: phone.context })`. It shares `localStorage`,
the sheet and the clock. To start the app again on a device, use
`page.reload()`.

## Two accounts

A sheet is one Google account: its spreadsheet, its clips and its access
token. `createSheet()` is the default account, with the spreadsheet
`stub-sheet` and the token `stub-token`. A second account is a sheet with a
spreadsheet ID of its own; `sheet.token` is its token.

```js
const anna = createSheet();
const ben = createSheet({ id: "sheet-ben", words: words("el pan", "la sal") });
const { page, context } = await openApp(browser, { origin, sheet: anna }); // anna is signed in

useAccount(context, ben);        // the next token request of this device is for ben
await page.click("#btn-signin"); // for example on the sign-in screen
```

- `useAccount(context, sheet)` says which account the next token request of
  one device is for. It can be changed while the page is open. The app keeps
  the token it holds; it gets the other account's token with its next token
  request: after a reload, from the sign-in button, or when its token has
  run out.
- The stub answers by token. The spreadsheet discovery returns the
  spreadsheet of the token's account. A Sheets call with one account's token
  on the other account's spreadsheet is refused with 404 and "Requested
  entity was not found.", and changes nothing.
- A device knows the account it was opened with and every account named in
  a `useAccount` call, from that call on. The token of an account it does
  not know is a 401. A spreadsheet ID that none of its accounts has is an
  [unknown request](#unknown-requests), as before.
- `writes`, `refused`, `requests` and `clips` stay per sheet. A request is
  listed with the sheet it went to, so the 404 above is in `requests` of the
  spreadsheet that was asked, not of the caller. The discovery is listed
  with the account of its token. `failWrites` of one sheet does not reach
  the other.
- A clip ID belongs to the sheet that names it. When both sheets name it,
  the download counts for the caller's own sheet. With the token of an
  account whose sheet does not name it, the download is a 404, "File not
  found: <id>.".
- The audio log names clips after the sheet the device was opened with. The
  clips of an account that signs in later get the right names only when
  both sheets name their clips alike, as `words()` does by default.
- Two accounts on one device need two spreadsheet IDs. An ID has letters,
  digits, `-` and `_`.

## The clock

`now` sets the page's date and time when the app opens. It takes a `Date`, a
timestamp, or a string such as `"2026-12-06T23:59:50"`, read as local time.
Time then runs on from there. The check moves it with Playwright's clock,
`context.clock`:

```js
const { page, context } = await openApp(browser, { origin, sheet, now: "2026-12-06T23:59:50" });

await context.clock.fastForward(20_000);                 // 20 s later: past midnight
await context.clock.setSystemTime("2026-12-08T09:00:00"); // jump to another day
await context.clock.runFor(30_000);                       // let 30 s of timers run
```

| Call | Date | Timers (`setTimeout`, `setInterval`) |
|---|---|---|
| `fastForward(ms)` | moves on | each timer that came due fires once |
| `runFor(ms)` | moves on | each timer fires as often as it came due |
| `setSystemTime(time)` | jumps | nothing fires, timers keep their remaining time |

- Without `now` the page has the real time and `context.clock` is not
  installed.
- The clock belongs to the context. A reload and a second tab keep it. Two
  devices have two clocks, so set both.
- The access token lives for one hour. After a jump of more than an hour the
  app holds no valid token. A call the app then sends without fetching a new
  one is answered with 401, as Google would. To make the request for a new
  one fail, see [No token](#no-token).

## Audio and speech

A script in the page logs every `play()`, `pause()`, `playing` and `ended` on
the app's audio elements, every `speak()` and `cancel()`, and every key and
click, with the time and the screen it happened on. It only observes.

- `take(page)` returns the log entries since the last call. `fmt(entries)`
  turns them into lines to read. `sounds(entries)` lists what became audible,
  in order: clip IDs such as `w1`, and `voice:<text>` for speech.
- `audioState(page)` says what the review audio does right now.
- Audio element `#1` is the review player, `#0` is listen mode.
- Every stub clip is a silent WAV with its own length, from 1 to a few
  seconds, so the log can name a clip by its ID. `clipLength(sheet, id)` is
  that length in ms.
- `await page.evaluate(() => window.__control)` is `"NotAllowedError"` while
  Chrome's autoplay policy is active: the result of a `play()` without a user
  gesture, made before the app starts.

## Unknown requests

A request the stub has no answer for must fail the check. The stub answers
it with a 500, adds a line to `errors`, prints the line, and makes the
process exit non-zero even when the check does not look at `errors`:

```
browser-check stub: unknown request POST Activity!A2:D:clear — for POST only …:append is stubbed (https://sheets.googleapis.com/v4/spreadsheets/stub-sheet/values/Activity!A2%3AD:clear)
```

When the app starts to use a Google call the stub does not know, add the
call to `plan` in `harness.mjs`, answer as Google does, and add a check for
it to `checks/selfcheck.mjs`.
