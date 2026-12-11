// The review queue per spreadsheet (issue #120): the grades that could not be
// saved are kept on the device under a key that carries the spreadsheet ID,
// `iv-flash-cards.pending-writes.<id>`. Checked here:
// - entries under another spreadsheet's key are not written into this sheet
//   and are still there afterwards;
// - two accounts on one device: account A's unsaved grades stay with A when
//   B signs in on A's sign-in screen;
// - a grade that cannot be saved is kept under this sheet's key and is sent
//   again after a reload;
// - the entries under the key of before #120 are taken over by the first
//   spreadsheet that loads, and the old key is removed.
//
//   node checks/review-queue.mjs          HEADED=1 for a real Chrome window
//
// What Google answers to one account's token on another account's
// spreadsheet is not known; the stub answers 404 (README, "Two accounts").
//
// Exits non-zero when a check fails.

import {
  serve,
  launch,
  createSheet,
  openApp,
  refuseToken,
  useAccount,
  words,
  wordRow,
  screen,
  until,
  sleep,
  checklist,
} from "../harness.mjs";

const TODAY = "2026-12-09";
const NOW = `${TODAY}T10:00:00`;
const TWO_HOURS = 2 * 60 * 60 * 1000; // a token lives for one
const RETRY_MS = 30_000; // site/js/queue.js: retry timer while writes are pending

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const { scenario, check, note, done } = checklist();

const server = await serve();
const browser = await launch();
console.log(`Chrome ${browser.version()}${process.env.HEADED === "1" ? "" : " (headless)"}, site/ served on ${server.origin}`);

/** The key of the review queue of one spreadsheet, and the one of before #120. */
const queueKey = (id) => `iv-flash-cards.pending-writes.${id}`;
const OLD_KEY = "iv-flash-cards.pending-writes";

const A_NAMES = ["la casa", "el perro", "el sol", "la mesa", "la luna", "el gato", "el libro", "la flor", "el mar", "la calle", "el pan", "la nube"];
const A_DUE = 2;
const B_NAMES = ["la sal", "el queso", "la sopa", "el arroz", "la fruta", "el huevo", "la carne", "el vino", "el agua", "la leche", "el aceite"];
const accountA = () =>
  createSheet({
    id: "sheet-a",
    words: words(A_NAMES.map((word, i) => (i < A_DUE ? word : { word, due: "2026-12-10" }))),
  });
const accountB = () => createSheet({ id: "sheet-b", words: words(B_NAMES) });

/** The entry of a review as the app stores it: the full values of G:L. */
const entry = (rowIndex, timesShown) => ({
  rowIndex,
  timesShown,
  timesRight: timesShown,
  timesWrong: 0,
  lastReviewed: TODAY,
  intervalDays: 3,
  dueDate: "2026-12-12",
});

const stored = (page, key) => page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? "null"), key);
const rawStored = (page, key) => page.evaluate((k) => localStorage.getItem(k), key);
const putStored = (page, key, value) => page.evaluate(({ k, v }) => localStorage.setItem(k, JSON.stringify(v)), { k: key, v: value });
const storageKeys = (page) => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("iv-flash-cards.pending-writes")).sort());
const wordsRows = (sheet) => JSON.stringify(sheet.tabs.Words);
const wordWrites = (sheet) => [...sheet.writes, ...sheet.refused].filter((w) => (w.range ?? "").startsWith("Words!"));

async function run(name, body) {
  scenario(name);
  const contexts = [];
  const open = async (options) => {
    const app = await openApp(browser, { origin: server.origin, now: NOW, ...options });
    contexts.push(app.context);
    return app;
  };
  try {
    await body(open);
  } catch (error) {
    check("the scenario ran to its end", false, error.message.split("\n")[0]);
  } finally {
    for (const context of contexts) await context.close().catch(() => {});
  }
}

async function quiet(errors) {
  await sleep(300);
  check("no page error, no console.error", errors.length === 0, errors.join(" | "));
}

const onHome = (page) => page.waitForFunction(() => window.__screen() === "home");
const bannerShown = (page) => page.evaluate(() => Boolean(document.getElementById("banner")) && !document.getElementById("banner").hidden);

/** Grade every card of a Cards session "Knew it", up to its end screen. */
async function gradeAll(page, count) {
  await page.click("#btn-cards");
  for (let i = 0; i < count; i += 1) {
    await page.waitForFunction(() => window.__screen().endsWith(":front"));
    await page.keyboard.press("Space");
    await page.waitForSelector("#grades:not([hidden])");
    await page.keyboard.press("2");
  }
  await page.waitForFunction(() => window.__screen() === "done");
}

// ========================================== entries of another spreadsheet

await run("Entries stored under another spreadsheet's key", async (open) => {
  const b = accountB();
  const { page, context, errors } = await open({ sheet: b });
  const aEntries = [entry(2, 7), entry(3, 4)];
  await putStored(page, queueKey("sheet-a"), aEntries);
  const before = wordsRows(b);
  await page.reload();
  await onHome(page);

  check("Home shows, with no unsaved-reviews banner: A's entries are not B's", (await screen(page)) === "home" && !(await bannerShown(page)));
  await context.clock.runFor(RETRY_MS);
  await sleep(300);
  check("no write to the Words tab of B's sheet was sent or refused, also once the retry timer came due", wordWrites(b).length === 0, JSON.stringify(wordWrites(b)));
  check("B's words are unchanged", wordsRows(b) === before);
  check("the entries are still under the other key, unchanged", same(await stored(page, queueKey("sheet-a")), aEntries), JSON.stringify(await stored(page, queueKey("sheet-a"))));
  check("nothing was put under B's key", (await rawStored(page, queueKey("sheet-b"))) === null);
  check("and the key of before #120 was not created", (await rawStored(page, OLD_KEY)) === null);
  await quiet(errors);
});

// ====================================================== two accounts, one device

await run("Account A has unsaved reviews, account B signs in on A's sign-in screen", async (open) => {
  note("A's grades are unsaved because the check refuses A's writes (503) while A is at work; from the sign-in screen on, every write reaches the stub");
  note("one account's token on the other account's spreadsheet: the stub answers 404; what Google answers was not tried");
  const a = accountA();
  const { page, context, errors } = await open({ sheet: a });
  a.failWrites(503);
  await gradeAll(page, A_DUE);
  await until(async () => ((await stored(page, queueKey(a.id))) ?? []).length === A_DUE, { what: "A's grades to be kept" }).catch(() => {});
  const kept = await stored(page, queueKey(a.id));
  check(`A's ${A_DUE} grades are kept under A's key`, kept?.length === A_DUE, JSON.stringify(kept));
  check("and under no other key", same(await storageKeys(page), [queueKey(a.id)]), JSON.stringify(await storageKeys(page)));
  a.failWrites(false);

  refuseToken(context);
  await context.clock.fastForward(TWO_HOURS);
  await page.click("#btn-done");
  await page.waitForFunction(() => !["done", "loading"].includes(window.__screen())).catch(() => {});
  check("two hours later, with no token to be had, \"Done\" leads to the sign-in screen", (await screen(page)) === "signin", await screen(page));

  const b = accountB();
  const aBefore = wordsRows(a);
  const bBefore = wordsRows(b);
  const fromA = a.requests.length;
  let loads = 0;
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) loads += 1;
  });
  useAccount(context, b);
  refuseToken(context, false);
  await page.click("#btn-signin");
  await page.waitForFunction(() => !["signin", "loading", "onboard-setup", "?"].includes(window.__screen())).catch(() => {});
  await sleep(600);

  check("the page reloads once and B lands on Home", loads === 1 && (await screen(page).catch(() => "?")) === "home", `${loads} loads, ${await screen(page).catch(() => "?")}`);
  check("with the banner hidden: A's unsaved reviews are not B's", !(await bannerShown(page)));
  await context.clock.runFor(RETRY_MS);
  await sleep(300);
  check("no write to the Words tab of B's sheet", wordWrites(b).length === 0 && wordsRows(b) === bBefore, JSON.stringify(wordWrites(b)));
  check("A's sheet was not written to or changed: every request to it after B's click got a 404", wordWrites(a).length === a.refused.length && wordsRows(a) === aBefore && a.requests.slice(fromA).every((r) => r.status === 404), a.requests.slice(fromA).map((r) => `${r.method} ${r.target} ${r.status}`).join(", "));
  check("A's grades are still under A's key, unchanged", same(await stored(page, queueKey(a.id)), kept), JSON.stringify(await stored(page, queueKey(a.id))));
  check("nothing was put under B's key", (await rawStored(page, queueKey(b.id))) === null);
  await quiet(errors);
});

// ================================================ a failed grade, then a reload

await run("A grade that cannot be saved", async (open) => {
  const sheet = accountB();
  const { page, context, errors } = await open({ sheet });
  sheet.failWrites(503);
  await page.click("#btn-cards");
  await page.waitForSelector("#card:not([hidden])");
  const word = await page.textContent("#word-front");
  const row = wordRow(sheet, word);
  await page.keyboard.press("Space");
  await page.waitForSelector("#grades:not([hidden])");
  await page.keyboard.press("2");
  await until(async () => ((await stored(page, queueKey(sheet.id))) ?? []).length === 1, { what: "the grade to be kept" }).catch(() => {});

  const kept = await stored(page, queueKey(sheet.id));
  check(`the grade of "${word}" is kept under this sheet's key, as row ${row}`, kept?.length === 1 && kept[0].rowIndex === row && kept[0].timesShown === 1, JSON.stringify(kept));
  check("and under no other key", same(await storageKeys(page), [queueKey(sheet.id)]), JSON.stringify(await storageKeys(page)));
  check("the banner shows", await bannerShown(page));
  check("nothing reached the sheet", sheet.writes.length === 0);

  sheet.failWrites(false);
  const start = sheet.writes.length;
  await page.reload();
  await onHome(page);
  await until(() => sheet.writes.length > start, { what: "the pending write to be sent after the reload" }).catch(() => {});
  check(`after the reload the grade is sent again: PUT Words!G${row}:L${row}`, same(sheet.writes.slice(start).map((w) => `${w.method} ${w.range}`), [`PUT Words!G${row}:L${row}`]), JSON.stringify(sheet.writes.slice(start).map((w) => w.range)));
  check("with the values of the grade", same(sheet.tabs.Words[row - 1].slice(6, 10), ["1", "1", "0", TODAY]), JSON.stringify(sheet.tabs.Words[row - 1].slice(6, 12)));
  await sleep(300);
  check("the key is gone and the banner is hidden", (await rawStored(page, queueKey(sheet.id))) === null && !(await bannerShown(page)));
  await context.clock.runFor(RETRY_MS);
  await quiet(errors);
});

// ================================================== the key of before #120

await run("Entries under the key of before #120, writes working", async (open) => {
  const sheet = accountB();
  const { page, errors } = await open({ sheet });
  const rows = [2, 3];
  await putStored(page, OLD_KEY, rows.map((row) => entry(row, 5)));
  const start = sheet.writes.length;
  await page.reload();
  await onHome(page);
  await until(() => sheet.writes.length >= start + rows.length, { what: "the old entries to be sent" }).catch(() => {});
  check("the first spreadsheet to load takes them: both are sent to its sheet", same(sheet.writes.slice(start).map((w) => w.range), rows.map((row) => `Words!G${row}:L${row}`)), JSON.stringify(sheet.writes.slice(start).map((w) => w.range)));
  await sleep(300);
  check("the old key is removed, and no key is left", same(await storageKeys(page), []), JSON.stringify(await storageKeys(page)));
  check("the banner is hidden", !(await bannerShown(page)));
  await quiet(errors);
});

await run("Entries under the key of before #120, writes failing", async (open) => {
  const sheet = accountB();
  const { page, context, errors } = await open({ sheet });
  const old = [entry(2, 5), entry(3, 5)];
  await putStored(page, OLD_KEY, old);
  sheet.failWrites(503);
  await page.reload();
  await onHome(page);
  await page.waitForSelector("#banner:not([hidden])", { timeout: 5000 }).catch(() => {});
  check("they move to this sheet's key, unchanged, and the old key is removed", same(await storageKeys(page), [queueKey(sheet.id)]) && same(await stored(page, queueKey(sheet.id)), old), JSON.stringify(await storageKeys(page)));
  check("the banner shows", await bannerShown(page));

  // A second spreadsheet on the same device finds nothing to take over.
  const other = createSheet({ id: "sheet-c", words: words(B_NAMES) });
  const second = await open({ sheet: other, context: undefined });
  check("another spreadsheet, opened later on a new device, starts with nothing", (await rawStored(second.page, queueKey(other.id))) === null && !(await bannerShown(second.page)));

  sheet.failWrites(false);
  await context.clock.runFor(RETRY_MS);
  await until(() => wordWrites(sheet).length >= old.length + sheet.refused.length, { what: "the entries to be sent" }).catch(() => {});
  await until(async () => (await rawStored(page, queueKey(sheet.id))) === null, { what: "the key to be emptied" }).catch(() => {});
  check("once writes work they are sent from the new key, and it is removed", (await rawStored(page, queueKey(sheet.id))) === null && sheet.writes.length >= old.length, JSON.stringify(sheet.writes.map((w) => w.range)));
  await quiet(errors);
});

await browser.close();
await server.close();
done();
