// The harness checks itself (issue #113): what the stubbed Google side
// answers, asked directly with `fetch` from the real page instead of through
// the app; the two switches of a device (a refused token request, the
// account); the clock; two devices; the audio log. Run it after a change to
// harness.mjs.
//
//   node checks/selfcheck.mjs
//
// This check sends requests the stub does not know ON PURPOSE. The harness
// prints each one ("browser-check stub: unknown request …"); those lines
// are expected here.

import {
  serve,
  launch,
  createSheet,
  openApp,
  refuseToken,
  useAccount,
  words,
  wordRow,
  clipLength,
  screen,
  until,
  sleep,
  take,
  fmt,
  sounds,
  audioState,
  checklist,
  WORDS_HEADER,
  SETTINGS_HEADER,
  ACTIVITY_HEADER,
} from "../harness.mjs";

const SHEETS = "https://sheets.googleapis.com/v4/spreadsheets/stub-sheet";
const DRIVE = "https://www.googleapis.com/drive/v3/files";
const RAW = "valueInputOption=RAW";

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const { scenario, check, done } = checklist();

const server = await serve();
const browser = await launch();
const open = (options) => openApp(browser, { origin: server.origin, ...options });

/** One request from the page, as the app would send it. Returns
 *  `{ status, body }`, or `{ threw }` when the request did not complete. */
function call(page, method, url, body, { token = "stub-token" } = {}) {
  return page.evaluate(
    async ({ method, url, body, token }) => {
      try {
        const response = await fetch(url, {
          method,
          headers: {
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
            ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
        const type = response.headers.get("content-type") ?? "";
        if (!type.includes("json")) return { status: response.status, type, size: (await response.blob()).size };
        return { status: response.status, body: await response.json() };
      } catch (error) {
        return { threw: error.name };
      }
    },
    { method, url, body, token },
  );
}
const range = (a1) => `${SHEETS}/values/${encodeURIComponent(a1)}`;
/** Drive discovery, as drive.js asks for it. */
const list = (mime) => `${DRIVE}?${new URLSearchParams({ q: `mimeType='${mime}' and trashed=false`, fields: "files(id,createdTime)", orderBy: "createdTime" })}`;

/**
 * One token request from the page, on a token client of the check's own,
 * used the way auth.js uses its client. Returns the callbacks that were
 * called, in order, as `[name, argument]`.
 */
function tokenRequest(page) {
  return page.evaluate(
    () =>
      new Promise((resolve) => {
        const calls = [];
        const client = google.accounts.oauth2.initTokenClient({ client_id: "selfcheck", scope: "", callback: () => {} });
        client.callback = (response) => calls.push(["callback", response]);
        client.error_callback = (error) => calls.push(["error_callback", error]);
        client.requestAccessToken({ prompt: "" });
        // The first call, then time for a second one that must not come.
        const wait = () => (calls.length > 0 ? setTimeout(() => resolve(calls), 50) : setTimeout(wait, 10));
        wait();
      }),
  );
}
const NO_TOKEN = [["error_callback", { type: "popup_failed_to_open" }]];
const tokenOf = (account) => [["callback", { access_token: account.token, expires_in: 3600 }]];

/** "Home comes to the front": the event the app listens to (as checks/home.mjs). */
const toFront = (page) => page.evaluate(() => void document.dispatchEvent(new Event("visibilitychange")));

// ------------------------------------------------------------------ fixtures

scenario("createSheet and words");
{
  const sheet = createSheet();
  check("default sheet: the three tabs with their headers", same(sheet.tabs.Words[0], WORDS_HEADER) && same(sheet.tabs.Settings, [SETTINGS_HEADER, ["learning_language", "es"]]) && same(sheet.tabs.Activity, [ACTIVITY_HEADER]));
  check("default vocabulary: 8 new words", sheet.tabs.Words.length === 9 && sheet.tabs.Words.slice(1).every((row) => row.slice(6, 12).join("") === ""));
  check("a tab given as null does not exist", createSheet({ activity: null }).tabs.Activity === null);

  const tab = words(
    "uno",
    { word: "dos", translation: "two", example: null, clips: false },
    { word: "tres", due: "2026-12-10", interval: 3, wrong: 2, shown: 5 },
    { word: "cuatro", due: "2026-12-06", clips: { phrase: null, wordEn: "custom" } },
  );
  check("words(): header row first, one row per word, 16 cells each", same(tab[0], WORDS_HEADER) && tab.length === 5 && tab.every((row) => row.length === 16));
  check("a new word: text, date, language, blank stats, four clips", same(tab[1], ["uno", "uno (en)", "Frase con uno.", "Phrase with uno.", "2026-01-01", "es", "", "", "", "", "", "", "w1", "p1", "we1", "pe1"]), JSON.stringify(tab[1]));
  check("no phrase and no clips", same(tab[2], ["dos", "two", "", "", "2026-01-02", "es", "", "", "", "", "", "", "", "", "", ""]), JSON.stringify(tab[2]));
  check("a reviewed word with given stats and due date", same(tab[3].slice(6, 12), ["5", "3", "2", "2026-12-07", "3", "2026-12-10"]), JSON.stringify(tab[3].slice(6, 12)));
  check("a reviewed word with defaults", same(tab[4].slice(6, 12), ["1", "1", "0", "2026-12-05", "1", "2026-12-06"]), JSON.stringify(tab[4].slice(6, 12)));
  check("single clips set or left out", same(tab[4].slice(12), ["w4", "", "custom", "pe4"]), JSON.stringify(tab[4].slice(12)));
  let refused = false;
  try {
    words({ word: "cinco", shown: 2 });
  } catch {
    refused = true;
  }
  check("stats without a due date are refused", refused);
  const given = [["key", "value"], ["daily_goal", 5]];
  const copy = createSheet({ settings: given });
  copy.tabs.Settings[1][1] = "7";
  check("createSheet copies the rows it is given, cells become strings", given[1][1] === 5 && createSheet({ settings: given }).tabs.Settings[1][1] === "5");
  check("wordRow finds a word's sheet row", wordRow(sheet, "el perro") === 3 && wordRow(sheet, "nada") === null);
}

// -------------------------------------------------------------------- values

scenario("Sheets: reading");
const sheet = createSheet({ activity: [ACTIVITY_HEADER, ["2026-12-01", "10", "10", "1"], ["2026-12-02", "10", "4", ""]] });
const { page, context, errors } = await open({ sheet });
check("the app is on Home", (await screen(page)) === "home");
{
  let r = await call(page, "GET", range("Activity!A2:D"));
  check("GET returns the cells of the range", r.status === 200 && same(r.body.values, [["2026-12-01", "10", "10", "1"], ["2026-12-02", "10", "4"]]), JSON.stringify(r));
  check("trailing empty cells are left out, as with Google", r.body.values[1].length === 3);
  r = await call(page, "GET", range("Activity!A1:D1"));
  check("a one-row range", same(r.body.values, [ACTIVITY_HEADER]), JSON.stringify(r));
  r = await call(page, "GET", range("Activity!C3"));
  check("a single cell", same(r.body.values, [["4"]]), JSON.stringify(r));
  r = await call(page, "GET", range("Activity!A4:D"));
  check("an empty range has no values field", r.status === 200 && !("values" in r.body), JSON.stringify(r));
  r = await call(page, "GET", range("Activity!D3:D3"));
  check("an empty cell has no values field", r.status === 200 && !("values" in r.body), JSON.stringify(r));
  r = await call(page, "GET", range("Words!A2:P"));
  check("Words!A2:P returns all 8 words", r.body.values.length === 8 && r.body.values[0][0] === "la casa");
  r = await call(page, "GET", range("Nowhere!A1:B2"));
  check("a read on a tab that does not exist is a 400", r.status === 400 && r.body.error.message === "Unable to parse range: Nowhere!A1:B2", JSON.stringify(r));
  r = await call(page, "GET", range("Activity!A2:D"), undefined, { token: null });
  check("a call without a token is a 401", r.status === 401, JSON.stringify(r));
  r = await call(page, "GET", range("Activity!A2:D"), undefined, { token: "null" });
  check("a call with a wrong token is a 401", r.status === 401, JSON.stringify(r));
}

scenario("Sheets: update (PUT)");
{
  const writes = sheet.writes.length;
  let r = await call(page, "PUT", `${range("Activity!A3:C3")}?${RAW}`, { values: [["2026-12-02", 10, 5]] });
  check("PUT writes the cells", r.status === 200 && same(sheet.tabs.Activity[2], ["2026-12-02", "10", "5", ""]), JSON.stringify(sheet.tabs.Activity[2]));
  check("and answers with the updated range", r.body.updatedRange === "Activity!A3:C3" && r.body.updatedCells === 3, JSON.stringify(r.body));
  check("the write is recorded as { method, range, values }, values as sent", same(sheet.writes.slice(writes), [{ method: "PUT", range: "Activity!A3:C3", values: [["2026-12-02", 10, 5]] }]), JSON.stringify(sheet.writes.slice(writes)));
  r = await call(page, "PUT", `${range("Activity!A3:D3")}?${RAW}`, { values: [[null, null, 10, 1]] });
  check("a null leaves its cell as it is", same(sheet.tabs.Activity[2], ["2026-12-02", "10", "10", "1"]), JSON.stringify(sheet.tabs.Activity[2]));
  r = await call(page, "PUT", `${range("Activity!A3:C3")}?${RAW}`, { values: [["2026-12-02", 10, 3, ""]] });
  check("values wider than the range are a 400 and change nothing", r.status === 400 && sheet.tabs.Activity[2][2] === "10", JSON.stringify(r));
  r = await call(page, "PUT", `${range("Activity!A3:C3")}?${RAW}`, { values: [["a"], ["b"]] });
  check("more rows than the range are a 400", r.status === 400, JSON.stringify(r));
  r = await call(page, "PUT", range("Activity!A3:C3"), { values: [["x"]] });
  check("without valueInputOption it is a 400", r.status === 400 && sheet.tabs.Activity[2][0] === "2026-12-02", JSON.stringify(r));
  r = await call(page, "PUT", `${range("Nowhere!A1:B1")}?${RAW}`, { values: [["x"]] });
  check("a write on a tab that does not exist is a 400", r.status === 400, JSON.stringify(r));
  r = await call(page, "PUT", `${range("Activity!A9:B9")}?${RAW}`, { values: [["2026-12-09", 10]] });
  check("a write below the last row grows the tab", r.status === 200 && sheet.tabs.Activity.length === 9 && same(sheet.tabs.Activity[8], ["2026-12-09", "10"]), JSON.stringify(sheet.tabs.Activity));
  r = await call(page, "GET", range("Activity!A2:D"));
  check("a read then has empty rows in between", r.body.values.length === 8 && same(r.body.values[2], []) && same(r.body.values[7], ["2026-12-09", "10"]), JSON.stringify(r.body.values));
  sheet.tabs.Activity.length = 3; // back to two days
}

scenario("Sheets: append");
{
  const writes = sheet.writes.length;
  const append = (a1) => `${range(a1)}:append?insertDataOption=INSERT_ROWS&${RAW}`;
  let r = await call(page, "POST", append("Activity!A2:D"), { values: [["2026-12-03", 10, 1, ""]] });
  check("append adds the row after the last one", r.status === 200 && sheet.tabs.Activity.length === 4 && same(sheet.tabs.Activity[3], ["2026-12-03", "10", "1", ""]), JSON.stringify(sheet.tabs.Activity));
  check("and answers with updates.updatedRange", r.body.updates?.updatedRange === "Activity!A4:D4", JSON.stringify(r.body));
  r = await call(page, "POST", append("Activity!A2:D"), { values: [["2026-12-04", 10, 1, ""], ["2026-12-05", 10, 2, ""]] });
  check("two rows at once", r.body.updates?.updatedRange === "Activity!A5:D6" && sheet.tabs.Activity.length === 6, JSON.stringify(r.body));
  check("an append is recorded with where it landed", same(sheet.writes.slice(writes)[0], { method: "POST", range: "Activity!A2:D", values: [["2026-12-03", 10, 1, ""]], updatedRange: "Activity!A4:D4" }), JSON.stringify(sheet.writes.slice(writes)[0]));
  r = await call(page, "POST", append("Settings!A2:B"), { values: [["daily_goal", "5"]] });
  check("on Settings", r.body.updates?.updatedRange === "Settings!A3:B3" && same(sheet.tabs.Settings[2], ["daily_goal", "5"]), JSON.stringify(r.body));
  r = await call(page, "POST", append("Nowhere!A2:D"), { values: [["x"]] });
  check("an append on a tab that does not exist is a 400", r.status === 400, JSON.stringify(r));
}

scenario("Sheets: addSheet");
{
  const add = (title) => call(page, "POST", `${SHEETS}:batchUpdate`, { requests: [{ addSheet: { properties: { title } } }] });
  const writes = sheet.writes.length;
  let r = await add("Extra");
  check("addSheet creates the tab, empty", r.status === 200 && same(sheet.tabs.Extra, []) && r.body.replies[0].addSheet.properties.title === "Extra", JSON.stringify(r));
  check("it is recorded as a write", same(sheet.writes.slice(writes), [{ method: "POST", range: null, values: null, addSheet: "Extra" }]), JSON.stringify(sheet.writes.slice(writes)));
  r = await call(page, "GET", range("Extra!A1:D1"));
  check("a read of the new tab is a 200 without values", r.status === 200 && !("values" in r.body), JSON.stringify(r));
  r = await call(page, "POST", `${range("Extra!A2:D")}:append?${RAW}`, { values: [["first"]] });
  check("an append to an empty tab lands on the first row of the range", r.body.updates?.updatedRange === "Extra!A2:A2", JSON.stringify(r.body));
  r = await add("Extra");
  check("adding a tab that exists is a 400", r.status === 400 && r.body.error.message.includes('"Extra" already exists'), JSON.stringify(r));

  // A tab that is `null`, on a tab the app does not own: the app adds its
  // own missing tabs at startup (`Activity` since #107), before a check
  // can read them.
  sheet.tabs.Notes = null;
  r = await call(page, "GET", range("Notes!A1:D1"));
  const missing = r.status;
  r = await add("Notes");
  check("a tab that is null does not exist: read 400, then addSheet creates it", missing === 400 && r.status === 200 && same(sheet.tabs.Notes, []), `${missing}, ${r.status}`);
}

// --------------------------------------------------- failure switch, offline

scenario("Writes set to fail");
{
  const writes = sheet.writes.length;
  const snapshot = JSON.stringify(sheet.tabs);
  sheet.failWrites(503);
  const put = await call(page, "PUT", `${range("Activity!A3:C3")}?${RAW}`, { values: [["2026-12-02", 10, 1]] });
  const append = await call(page, "POST", `${range("Activity!A2:D")}:append?${RAW}`, { values: [["2026-12-06", 10, 1, ""]] });
  const add = await call(page, "POST", `${SHEETS}:batchUpdate`, { requests: [{ addSheet: { properties: { title: "More" } } }] });
  check("update, append and addSheet answer with the chosen status", same([put.status, append.status, add.status], [503, 503, 503]), `${put.status}, ${append.status}, ${add.status}`);
  check("nothing changes and nothing is recorded as written", JSON.stringify(sheet.tabs) === snapshot && sheet.writes.length === writes);
  check("the refused writes are listed", same(sheet.refused.map((w) => w.range ?? `addSheet ${w.addSheet}`), ["Activity!A3:C3", "Activity!A2:D", "addSheet More"]), JSON.stringify(sheet.refused));
  const read = await call(page, "GET", range("Activity!A2:D"));
  check("reads still work", read.status === 200);
  sheet.failWrites(429);
  check("the status can be chosen", (await call(page, "PUT", `${range("Activity!A3:C3")}?${RAW}`, { values: [["2026-12-02"]] })).status === 429);
  sheet.failWrites(false);
  const again = await call(page, "PUT", `${range("Activity!A3:C3")}?${RAW}`, { values: [["2026-12-02", 10, 10]] });
  check("switched off, writes work again", again.status === 200 && sheet.failing === null);
}

scenario("Offline");
{
  const writes = sheet.writes.length;
  await context.setOffline(true);
  const put = await call(page, "PUT", `${range("Activity!A3:C3")}?${RAW}`, { values: [["2026-12-02", 10, 2]] });
  const read = await call(page, "GET", range("Activity!A2:D"));
  check("a context taken offline: Google calls do not complete", put.threw === "TypeError" && read.threw === "TypeError", JSON.stringify([put, read]));
  check("and nothing is written", sheet.writes.length === writes);
  check("the page knows it is offline", (await page.evaluate(() => navigator.onLine)) === false);
  await context.setOffline(false);
  const back = await call(page, "GET", range("Activity!A2:D"));
  check("back online, calls work again", back.status === 200, JSON.stringify(back));
}

scenario("Token requests refused");
{
  const TWO_HOURS = 2 * 60 * 60 * 1000; // a token lives for one
  const account = createSheet();
  const app = await open({ sheet: account, now: "2026-12-06T10:00:00", refuseToken: true });
  const sent = () => account.requests.map((r) => `${r.method} ${r.target} ${r.status}`);
  check("on from the start: the app ends on the sign-in screen", (await screen(app.page)) === "signin", await screen(app.page));
  check("and has sent no call to Google", same(sent(), ["GET sign-in script 200"]), sent().join(", "));
  let calls = await tokenRequest(app.page);
  check('a token request gets error_callback({ type: "popup_failed_to_open" }) and no callback', same(calls, NO_TOKEN), JSON.stringify(calls));
  const hint = await app.page.textContent("#signin-hint");
  await app.page.click("#btn-signin");
  await app.page.waitForFunction((before) => document.getElementById("signin-hint").textContent !== before, hint).catch(() => {});
  check(
    "the sign-in button gets no token either: the app says so and stays on the sign-in screen",
    (await screen(app.page)) === "signin" && (await app.page.textContent("#signin-hint")) !== hint && account.requests.length === 1,
    `${await screen(app.page)}, "${await app.page.textContent("#signin-hint")}", ${sent().join(", ")}`,
  );

  refuseToken(app.context, false);
  calls = await tokenRequest(app.page);
  check("switched off, a token request gets the token", same(calls, tokenOf(account)), JSON.stringify(calls));
  await app.page.click("#btn-signin");
  await app.page.waitForFunction(() => window.__screen() === "home").catch(() => {});
  check("and the sign-in button leads to Home", (await screen(app.page)) === "home", await screen(app.page));

  await app.context.clock.fastForward(TWO_HOURS);
  refuseToken(app.context);
  calls = await tokenRequest(app.page);
  check("switched on while Home is open, two hours later: a token request fails", same(calls, NO_TOKEN), JSON.stringify(calls));
  let from = account.requests.length;
  await toFront(app.page); // the app's token has run out: it asks for a new one
  await sleep(300);
  check(
    "the app gets none when Home comes to the front: it sends no call and stays on Home",
    account.requests.length === from && (await screen(app.page)) === "home",
    `${await screen(app.page)}, ${sent().slice(from).join(", ")}`,
  );
  refuseToken(app.context, false);
  await toFront(app.page);
  await until(() => account.requests.slice(from).some((r) => r.target === "Activity!A2:D"), { what: "Home to read the sheet" }).catch(() => {});
  await sleep(200);
  check(
    "switched off again, the app gets one: Home reads the sheet and no call is a 401",
    account.requests.length > from && account.requests.slice(from).every((r) => r.status === 200),
    sent().slice(from).join(", ") || "no call",
  );

  const tab = await open({ context: app.context, refuseToken: true });
  check("openApp on the same device sets the switch for it too: the new tab ends on the sign-in screen", (await screen(tab.page)) === "signin", await screen(tab.page));
  calls = await tokenRequest(app.page);
  check("and the first tab gets no token either", same(calls, NO_TOKEN), JSON.stringify(calls));
  const second = await open({ sheet: account });
  check("the switch belongs to the device: a second device on the same account reaches Home", (await screen(second.page)) === "home", await screen(second.page));
  await second.context.close();
  check("no page error", app.errors.length === 0, app.errors.join(" | "));
  await app.context.close();
}

// ----------------------------------------------------------------- two devices

scenario("Two devices on one sheet");
{
  const second = await open({ sheet });
  check("a second openApp with the same sheet reaches Home", (await screen(second.page)) === "home");
  await call(page, "PUT", `${range("Activity!A3:C3")}?${RAW}`, { values: [["2026-12-02", 10, 7]] });
  const r = await call(second.page, "GET", range("Activity!C3"));
  check("what one device writes, the other reads", same(r.body.values, [["7"]]), JSON.stringify(r));
  await page.evaluate(() => localStorage.setItem("probe", "first"));
  check("each device has its own localStorage", (await second.page.evaluate(() => localStorage.getItem("probe"))) === null);
  const tab = await open({ context });
  check("another tab of the same context shares it", (await tab.page.evaluate(() => localStorage.getItem("probe"))) === "first" && tab.sheet === sheet && tab.errors === errors);
  await tab.page.close();
  await second.context.close();
}

// ------------------------------------------------------------- two accounts

scenario("Two accounts on one device");
{
  const anna = createSheet();
  const ben = createSheet({ id: "sheet-ben", words: words("el pan", { word: "la sal", clips: { word: "ben-clip" } }) });
  check("the default account is as before: spreadsheet stub-sheet, token stub-token", anna.id === "stub-sheet" && anna.token === "stub-token", `${anna.id}, ${anna.token}`);
  check("createSheet({ id }) is an account with its own spreadsheet ID and its own token", ben.id === "sheet-ben" && ben.token === "stub-token-sheet-ben", `${ben.id}, ${ben.token}`);
  let refused = false;
  try {
    createSheet({ id: "not/an:id" });
  } catch {
    refused = true;
  }
  check("an ID that cannot be a spreadsheet ID is refused", refused);

  const app = await open({ sheet: anna });
  const { page } = app;
  await until(() => anna.clips.fetched.length >= 2, { what: "Home to warm the first card" }).catch(() => {});
  const as = (account) => ({ token: account.token });
  const on = (account, a1) => `https://sheets.googleapis.com/v4/spreadsheets/${account.id}/values/${encodeURIComponent(a1)}`;
  const addTab = (account, title) => [`https://sheets.googleapis.com/v4/spreadsheets/${account.id}:batchUpdate`, { requests: [{ addSheet: { properties: { title } } }] }];
  const lines = (account, from) => account.requests.slice(from).map((r) => `${r.method} ${r.target} ${r.status}`);
  const SPREADSHEET = "application/vnd.google-apps.spreadsheet";
  const FOLDER = "application/vnd.google-apps.folder";
  const GRADE = { values: [[1, 1, 0, "2026-12-06", 1, "2026-12-07"]] };
  const DAY = { values: [["2026-12-06", 10, 1, ""]] };

  // ---- the switch
  let calls = await tokenRequest(page);
  check("a token request is for the account the device was opened with", same(calls, tokenOf(anna)), JSON.stringify(calls));
  let r = await call(page, "GET", list(SPREADSHEET), undefined, as(ben));
  check("the token of an account the device does not know is a 401", r.status === 401, JSON.stringify(r));
  useAccount(app.context, ben);
  calls = await tokenRequest(page);
  check("after the switch, the next token request in the open page is for the other account", same(calls, tokenOf(ben)), JSON.stringify(calls));
  useAccount(app.context, anna);
  calls = await tokenRequest(page);
  check("and switched back, for the first one again", same(calls, tokenOf(anna)), JSON.stringify(calls));

  // ---- the stub answers by token
  const ids = async (mime, account) => (await call(page, "GET", list(mime), undefined, as(account))).body?.files?.map((f) => f.id);
  const found = [await ids(SPREADSHEET, anna), await ids(SPREADSHEET, ben)];
  check("each account's token finds its own spreadsheet", same(found, [["stub-sheet"], ["sheet-ben"]]), JSON.stringify(found));
  const folders = [await ids(FOLDER, anna), await ids(FOLDER, ben)];
  check("and its own audio folder", same(folders, [["stub-folder"], ["stub-folder-sheet-ben"]]), JSON.stringify(folders));
  r = await call(page, "GET", on(ben, "Words!A2:A"), undefined, as(ben));
  check("an account reads its own spreadsheet", r.status === 200 && same(r.body.values, [["el pan"], ["la sal"]]), JSON.stringify(r));

  const snapshot = JSON.stringify([anna.tabs, ben.tabs]);
  const written = [anna.writes.length, ben.writes.length];
  let from = [anna.requests.length, ben.requests.length];
  const notFound = (answer) => answer.status === 404 && answer.body.error.message === "Requested entity was not found." && answer.body.error.status === "NOT_FOUND";
  const read = await call(page, "GET", on(ben, "Words!A2:P"), undefined, as(anna));
  check('a read with one account\'s token on the other account\'s spreadsheet is a 404, "Requested entity was not found."', notFound(read), JSON.stringify(read));
  const put = await call(page, "PUT", `${on(ben, "Words!G2:L2")}?${RAW}`, GRADE, as(anna));
  const append = await call(page, "POST", `${on(ben, "Activity!A2:D")}:append?${RAW}`, DAY, as(anna));
  const add = await call(page, "POST", ...addTab(ben, "More"), as(anna));
  check("so is a write: update, append and addSheet", [put, append, add].every(notFound), JSON.stringify([put, append, add]));
  ben.failWrites(503);
  const failing = await call(page, "PUT", `${on(ben, "Words!G2:L2")}?${RAW}`, GRADE, as(anna));
  ben.failWrites(false);
  check("also while that sheet's writes are set to fail", notFound(failing), JSON.stringify(failing));
  const back = [await call(page, "GET", on(anna, "Words!A2:P"), undefined, as(ben)), await call(page, "PUT", `${on(anna, "Words!G2:L2")}?${RAW}`, GRADE, as(ben))];
  check("the same the other way round", back.every(notFound), JSON.stringify(back));
  check(
    "none of them changes a cell, and none is listed as written or as refused by the failure switch",
    JSON.stringify([anna.tabs, ben.tabs]) === snapshot && same([anna.writes.length, ben.writes.length], written) && anna.refused.length === 0 && ben.refused.length === 0,
    JSON.stringify([anna.writes.slice(written[0]), ben.writes.slice(written[1]), anna.refused, ben.refused]),
  );
  check(
    "each of them is listed in `requests` of the sheet it went to",
    same(lines(ben, from[1]), ["GET Words!A2:P 404", "PUT Words!G2:L2 404", "POST Activity!A2:D:append 404", "POST :batchUpdate addSheet More 404", "PUT Words!G2:L2 404"]) &&
      same(lines(anna, from[0]), ["GET Words!A2:P 404", "PUT Words!G2:L2 404"]),
    JSON.stringify([lines(anna, from[0]), lines(ben, from[1])]),
  );

  // ---- writes and refused stay per sheet
  ben.failWrites(503);
  const own = [await call(page, "POST", `${on(anna, "Activity!A2:D")}:append?${RAW}`, DAY, as(anna)), await call(page, "POST", `${on(ben, "Activity!A2:D")}:append?${RAW}`, DAY, as(ben))];
  ben.failWrites(false);
  check(
    "each account writes its own sheet, and the failure switch of one sheet does not reach the other",
    same(own.map((answer) => answer.status), [200, 503]) && anna.writes.length === written[0] + 1 && anna.refused.length === 0 && ben.writes.length === written[1] && same(ben.refused.map((w) => w.range), ["Activity!A2:D"]) && anna.tabs.Activity.length === 2 && ben.tabs.Activity.length === 1,
    JSON.stringify([own.map((answer) => answer.status), anna.writes.slice(written[0]), ben.refused]),
  );

  // ---- clips
  const fetched = [anna.clips.fetched.length, ben.clips.fetched.length];
  from = [anna.requests.length, ben.requests.length];
  const size = (ms) => 44 + ms * 48; // 24 kHz, 16 bit, mono
  r = await call(page, "GET", `${DRIVE}/w1?alt=media`, undefined, as(ben));
  check("a clip both sheets name is listed with the sheet of the caller", r.status === 200 && same(ben.clips.fetched.slice(fetched[1]), ["w1"]) && anna.clips.fetched.length === fetched[0], JSON.stringify([r, anna.clips.fetched, ben.clips.fetched]));
  r = await call(page, "GET", `${DRIVE}/ben-clip?alt=media`, undefined, as(ben));
  check("a clip only one sheet names is downloaded with that account's token", r.status === 200 && r.size === size(clipLength(ben, "ben-clip")) && ben.clips.fetched.at(-1) === "ben-clip", JSON.stringify(r));
  r = await call(page, "GET", `${DRIVE}/ben-clip?alt=media`, undefined, as(anna));
  check(
    "with the other account's token it is a 404 and is not downloaded",
    r.status === 404 && r.body.error.message === "File not found: ben-clip." && ben.clips.fetched.length === fetched[1] + 2 && same(lines(ben, from[1]).at(-1), "GET Drive clip ben-clip 404") && anna.requests.length === from[0],
    JSON.stringify([r, lines(anna, from[0]), lines(ben, from[1])]),
  );

  // ---- through the app
  useAccount(app.context, ben);
  from = [anna.requests.length, ben.requests.length];
  await page.reload();
  await page.waitForFunction(() => window.__screen() === "home").catch(() => {});
  const calledBen = lines(ben, from[1]);
  check(
    "after the switch and a reload the app runs on the second account: it finds and reads that spreadsheet",
    (await screen(page)) === "home" && calledBen.includes("GET Drive files (spreadsheet) 200") && calledBen.includes("GET Words!A2:P 200") && calledBen.every((line) => line.endsWith(" 200")),
    `${await screen(page)}: ${calledBen.join(", ")}`,
  );
  check("and sends nothing to the first account's sheet", anna.requests.length === from[0], lines(anna, from[0]).join(", "));
  await page.click("#btn-cards");
  await page.waitForSelector("#card:not([hidden])").catch(() => {});
  const word = await page.textContent("#word-front");
  check("a session shows a word of the second account", ["el pan", "la sal"].includes(word), word);
  check("no page error", app.errors.length === 0, app.errors.join(" | "));

  const other = await open({ sheet: ben });
  check("a device opened with the second account reaches Home", (await screen(other.page)) === "home" && other.sheet === ben, await screen(other.page));
  let clash = false;
  try {
    useAccount(other.context, createSheet({ id: "sheet-ben" }));
  } catch {
    clash = true;
  }
  check("a second account with the spreadsheet ID of the first is refused", clash);
  await other.context.close();
  await app.context.close();
}

// ----------------------------------------------------------------------- Drive

scenario("Drive");
{
  let r = await call(page, "GET", list("application/vnd.google-apps.spreadsheet"));
  check("discovery finds the spreadsheet", r.status === 200 && same(r.body.files.map((f) => f.id), ["stub-sheet"]), JSON.stringify(r));
  r = await call(page, "GET", list("application/vnd.google-apps.folder"));
  check("discovery finds the audio folder", r.status === 200 && r.body.files.length === 1, JSON.stringify(r));

  const before = sheet.clips.fetched.length;
  r = await call(page, "GET", `${DRIVE}/w2?alt=media`);
  const size = (ms) => 44 + ms * 48; // 24 kHz, 16 bit, mono
  check("a clip download is a WAV of that clip's own length", r.status === 200 && r.type === "audio/wav" && r.size === size(clipLength(sheet, "w2")), JSON.stringify(r));
  const ids = sheet.tabs.Words.slice(1).flatMap((row) => row.slice(12).filter(Boolean));
  const lengths = new Set(ids.map((id) => clipLength(sheet, id)));
  check("every clip of the sheet has its own length", ids.length === 26 && lengths.size === 26 && !lengths.has(undefined), `${ids.length} clips, ${lengths.size} lengths`);
  check("downloads are listed in order", same(sheet.clips.fetched.slice(before), ["w2"]));
  sheet.clips.delay.p2 = 400;
  const t0 = Date.now();
  r = await call(page, "GET", `${DRIVE}/p2?alt=media`);
  check("a clip can be delayed", r.status === 200 && Date.now() - t0 >= 400, `${Date.now() - t0} ms`);
  sheet.clips.fail.w5 = true;
  r = await call(page, "GET", `${DRIVE}/w5?alt=media`);
  check("a clip can be made to fail", r.status === 500, JSON.stringify(r));
  sheet.clips.fail.w5 = 404;
  r = await call(page, "GET", `${DRIVE}/w5?alt=media`);
  check("with a chosen status", r.status === 404, JSON.stringify(r));
}

// ------------------------------------------------------------------- the clock

scenario("The clock");
{
  const app = await open({ sheet: createSheet(), now: "2026-12-06T23:59:50" });
  const today = () => app.page.evaluate(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  });
  check("`now` sets the page's date", (await today()) === "2026-12-06", await today());
  check("the app starts as usual under the set clock", (await screen(app.page)) === "home");
  await app.context.clock.fastForward(20_000);
  check("fastForward moves it over midnight", (await today()) === "2026-12-07", await today());
  await app.context.clock.setSystemTime("2026-12-09T08:00:00");
  check("setSystemTime jumps to a later day", (await today()) === "2026-12-09", await today());
  await app.page.reload();
  check("a reload keeps the clock", (await today()) === "2026-12-09", await today());
  const real = await page.evaluate(() => Date.now());
  check("without `now` the page has the real time", Math.abs(real - Date.now()) < 5000);
  await app.context.close();
}

// --------------------------------------------------------------- the audio log

scenario("What the page plays (the log kept from #102)");
{
  const app = await open({ sheet: createSheet() });
  const log = [];
  /** Do something, then collect the log until `enough(log)`. */
  const after = async (page, action, enough) => {
    log.length = 0;
    await take(page);
    await action();
    await until(async () => {
      log.push(...(await take(page)));
      return enough(log);
    }, { timeout: 3000 }).catch(() => {});
    return log;
  };
  const playing = (clip) => (entries) => entries.some((e) => e.k === "audio" && e.n === 1 && e.ev === "playing" && e.clip === clip);

  check("control: without a user gesture Chrome refuses to play", (await app.page.evaluate(() => window.__control)) === "NotAllowedError");
  await until(() => app.sheet.clips.fetched.length >= 2, { what: "Home to warm the first card" }).catch(() => {});
  // Since #109 Home also downloads the clips of the first word of the
  // challenge it drew, which can be any word.
  const warmed = app.sheet.clips.fetched;
  check("Home downloads the first card's clips, each clip once", same(warmed.slice(0, 2), ["w1", "p1"]) && new Set(warmed).size === warmed.length, warmed.join(","));

  let entries = await after(app.page, () => app.page.click("#btn-cards"), playing("w1"));
  check("the log names the clip that started by its ID", same(sounds(entries), ["w1"]), fmt(entries));
  check("and has the click that caused it, before it", entries.findIndex((e) => e.k === "input" && e.ev === "click btn-cards") === 0, fmt(entries));

  entries = await after(app.page, () => app.page.keyboard.press("Space"), playing("p1"));
  const cut = entries.findIndex((e) => e.k === "audio" && e.ev === "pause() cuts" && e.clip === "w1");
  const started = entries.findIndex((e) => e.k === "audio" && e.ev === "playing" && e.clip === "p1");
  check("what was cut and what started, in order: w1 cut, then p1", cut !== -1 && cut < started && same(sounds(entries), ["p1"]), fmt(entries));
  check("each entry says which screen it happened on", entries[started]?.screen === "card[la casa]:back", entries[started]?.screen);
  const state = await audioState(app.page);
  check("audioState: the phrase is playing on the card's back", state.screen === "card[la casa]:back" && state.playing === true && state.pressed === "false", JSON.stringify(state));
  check("fmt writes one line per entry", fmt(entries).split("\n").length === entries.length);
  check("no page error", app.errors.length === 0, app.errors.join(" | "));
  await app.context.close();

  const mute = await open({ sheet: createSheet({ words: words({ word: "la mesa", clips: false }) }), noVoices: true });
  entries = await after(mute.page, () => mute.page.click("#btn-cards"), () => false);
  check("noVoices: a word without clips starts no sound and no speech", same(sounds(entries), []) && (await screen(mute.page)) === "card[la mesa]:front", fmt(entries));
  await mute.context.close();
}

// ------------------------------------------------------------ unknown requests

scenario("Requests the stub does not know");
{
  check("so far nothing was reported", errors.length === 0 && process.exitCode === undefined, errors.join(" | "));
  const unknown = [
    ["POST", `${range("Activity!A2:D")}:clear`, {}, "POST Activity!A2:D:clear"],
    ["GET", `${range("Words!A2:P")}?majorDimension=COLUMNS`, undefined, "GET Words!A2:P?majorDimension=COLUMNS"],
    ["PUT", `${range("Words!G2:L2")}?valueInputOption=USER_ENTERED`, { values: [[1]] }, "PUT Words!G2:L2?valueInputOption=USER_ENTERED"],
    ["POST", `${SHEETS}:batchUpdate`, { requests: [{ deleteSheet: { sheetId: 1 } }] }, "POST :batchUpdate deleteSheet"],
    ["GET", "https://sheets.googleapis.com/v4/spreadsheets/another-sheet/values/Words!A2%3AP", undefined, "GET Sheets /v4/spreadsheets/another-sheet/values/Words!A2:P"],
    ["POST", `${DRIVE}?fields=id`, { name: "IV Flash Cards Audio" }, "POST Drive /drive/v3/files?fields=id"],
    ["GET", `${DRIVE}/not-in-the-sheet?alt=media`, undefined, "GET Drive clip not-in-the-sheet"],
    ["GET", "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1", undefined, "GET https://generativelanguage.googleapis.com/v1beta/models?pageSize=1"],
  ];
  const snapshot = JSON.stringify(sheet.tabs);
  for (const [method, url, body, named] of unknown) {
    const reported = errors.length;
    const r = await call(page, method, url, body);
    const line = errors[reported] ?? "";
    check(
      `${named}: a 500 that names the request`,
      r.status === 500 && r.body.error.message.includes(`unknown request ${named}`) && line.startsWith(`stub: unknown request ${named} — `) && errors.length === reported + 1,
      line || JSON.stringify(r),
    );
  }
  check("none of them changed the sheet", JSON.stringify(sheet.tabs) === snapshot);
  check("an unknown request makes the process exit non-zero", process.exitCode === 1);
  // The requests above were sent on purpose: from here on the exit code is
  // this check's own result again.
  process.exitCode = undefined;
}

await browser.close();
await server.close();
done();
