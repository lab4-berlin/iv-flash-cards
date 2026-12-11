// Two accounts on one device, at the sign-in screen (bug #123): account A's
// token has run out and cannot be renewed without a click, so the sign-in
// screen shows. Then
// - account B signs in there: the page reloads once and B gets B's own
//   vocabulary and day; nothing of A reaches a sheet, and A's day stays on
//   the device under A's keys;
// - account A signs in there again: Home, with no reload.
//
//   node checks/second-account.mjs          HEADED=1 for a real Chrome window
//
// Two things here are not the real thing and are said so in the output:
// - A's day is pending because the check itself refuses A's writes to
//   `Activity` (503) while A is at work. From the sign-in screen on, every
//   write reaches the stub.
// - What Google answers to one account's token on another account's
//   spreadsheet is not known. The stub answers 404 (README, "Two accounts").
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
  screen,
  until,
  sleep,
  checklist,
  ACTIVITY_HEADER,
} from "../harness.mjs";

// A Wednesday, as in checks/home.mjs.
const TODAY = "2026-12-09";
const NOW = `${TODAY}T10:00:00`;
const TWO_HOURS = 2 * 60 * 60 * 1000; // a token lives for one
const RETRY_MS = 30_000; // site/js/queue.js: retry timer while writes are pending

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const { scenario, check, note, done } = checklist();

const server = await serve();
const browser = await launch();
console.log(`Chrome ${browser.version()}${process.env.HEADED === "1" ? "" : " (headless)"}, site/ served on ${server.origin}`);

// ================================================================== fixtures

const activity = (...rows) => [ACTIVITY_HEADER, ...rows];
const finished = (date, goal = 10) => [date, goal, goal, 1];
const started = (date, correct, goal = 10) => [date, goal, correct, ""];

// Account A: a streak of 3; today's row in the sheet says 2 of 10. Twelve
// words, two of them due.
const A_NAMES = ["la casa", "el perro", "el sol", "la mesa", "la luna", "el gato", "el libro", "la flor", "el mar", "la calle", "el pan", "la nube"];
const A_DUE = 2;
const A_SHEET_ROW = started(TODAY, 2);
const accountA = () =>
  createSheet({
    words: words(A_NAMES.map((word, i) => (i < A_DUE ? word : { word, due: "2026-12-10" }))),
    activity: activity(finished("2026-12-06"), finished("2026-12-07"), finished("2026-12-08"), A_SHEET_ROW),
  });

// What A's device holds for today and the sheet does not: 4 of 10.
const A_DEVICE_DAY = { date: TODAY, goal: 10, correct: 4, done: false };

// Account B: a streak of 1; today's row says 7 of 10. Eleven other words,
// all due.
const B_NAMES = ["la sal", "el queso", "la sopa", "el arroz", "la fruta", "el huevo", "la carne", "el vino", "el agua", "la leche", "el aceite"];
const accountB = () =>
  createSheet({
    id: "sheet-b",
    words: words(B_NAMES),
    activity: activity(finished("2026-12-08"), started(TODAY, 7)),
  });

/** The keys of the day data on the device, for one spreadsheet (#108). */
const mirrorKey = (id) => `iv-flash-cards.activity-last.${id}`;
const pendingKey = (id) => `iv-flash-cards.pending-activity.${id}`;
const reviewsKey = (id) => `iv-flash-cards.pending-writes.${id}`;

// ================================================================== the page

/** One scenario: its own devices, closed at the end; a thrown error is a
 *  failed check, and the next scenario still runs. */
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

/** Nothing went wrong in the page, including shortly after the last step. */
async function quiet(errors) {
  await sleep(300);
  check("no page error, no console.error", errors.length === 0, errors.join(" | "));
}

/** What Home says about the day and the words, read from the page. */
function home(page) {
  return page.evaluate(() => {
    const shown = (el) => Boolean(el) && el.getClientRects().length > 0;
    const text = (selector) => {
      const el = document.querySelector(selector);
      return shown(el) ? el.innerText.replace(/\s+/g, " ").trim() : null;
    };
    return {
      streak: text("#home-streak .streak-count"),
      challenge: text("#btn-challenge .challenge-sub"),
      status: text("#home-status"),
      banner: shown(document.getElementById("banner")),
    };
  });
}

const onHome = (page) => page.waitForFunction(() => window.__screen() === "home");

/** The mirror and the pending entries of one spreadsheet, as stored. */
const dayData = (page, id) =>
  page.evaluate(({ mirror, pending }) => [localStorage.getItem(mirror), localStorage.getItem(pending)], { mirror: mirrorKey(id), pending: pendingKey(id) });

const lines = (requests) => requests.map((r) => `${r.method} ${r.target} ${r.status}`);
const activityWrites = (sheet) => [...sheet.writes, ...sheet.refused].filter((w) => (w.range ?? "").startsWith("Activity!"));
const discoveries = (sheet, from) => sheet.requests.slice(from).filter((r) => r.target === "Drive files (spreadsheet)").length;

/** Count the loads of the page from now on. A reload is one. */
function countLoads(page) {
  let loads = 0;
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) loads += 1;
  });
  return () => loads;
}

/**
 * Wait until the sign-in button has led somewhere: any screen but the
 * sign-in screen and the ones the app only passes through. Then give a
 * second reload, or a late write, the time to happen.
 */
async function afterSignin(page) {
  await page
    .waitForFunction(() => !["signin", "loading", "onboard-setup", "?"].includes(window.__screen()))
    .catch(() => {});
  await sleep(600);
  return screen(page).catch(() => "?");
}

/**
 * Account A up to its sign-in screen, on a new device:
 * 1. A pending day and a mirror for today under A's keys, ahead of the row
 *    in A's sheet. The app sends the day at its start and the write is
 *    refused, so the day stays pending, as it would with no network.
 * 2. A Cards session over the due words, to the end screen. The grades are
 *    saved: no review is left pending (that would be bug #120).
 * 3. No token can be had, the clock moves on by two hours, "Done".
 *
 * Returns the device, A's sheet and what A's keys hold. From here on the
 * check refuses nothing itself.
 */
async function accountAToSignin(open) {
  const a = accountA();
  const { page, context, errors } = await open({ sheet: a });
  check("A's Home shows the day of A's sheet: \"Continue · 2 / 10\", streak 3", same(await home(page), { streak: "3", challenge: "Continue · 2 / 10", status: "2 due · 12 words", banner: false }), JSON.stringify(await home(page)));

  // 1. The day on the device, and A's writes to Activity refused.
  let refusing = true;
  let refusedDays = 0;
  await context.route(
    (url) => url.hostname === "sheets.googleapis.com" && decodeURIComponent(url.pathname).includes(`/${a.id}/values/Activity!`),
    (route) => {
      if (!refusing || route.request().method() === "GET") return route.fallback();
      refusedDays += 1;
      return route.fulfill({
        status: 503,
        headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" },
        contentType: "application/json",
        body: JSON.stringify({ error: { code: 503, message: "check: A's writes to Activity fail" } }),
      });
    },
  );
  await page.evaluate(
    ({ mirror, pending, entry }) => {
      localStorage.setItem(mirror, JSON.stringify(entry));
      localStorage.setItem(pending, JSON.stringify([entry]));
    },
    { mirror: mirrorKey(a.id), pending: pendingKey(a.id), entry: A_DEVICE_DAY },
  );
  await page.reload();
  await onHome(page);
  await until(() => refusedDays >= 1, { what: "A's day to be sent" }).catch(() => {});
  await page.waitForSelector("#banner:not([hidden])", { timeout: 5000 }).catch(() => {});
  const shown = await home(page);
  check("with a pending day and a mirror of 4 of 10 under A's keys, A's Home reads \"Continue · 4 / 10\"", shown.challenge === "Continue · 4 / 10" && shown.streak === "3", JSON.stringify(shown));
  check("the day was sent and refused: it is pending (the banner shows) and A's sheet still says 2", refusedDays >= 1 && shown.banner === true && same(a.tabs.Activity.at(-1), A_SHEET_ROW.map(String)), `${refusedDays} refused, banner ${shown.banner}, row ${JSON.stringify(a.tabs.Activity.at(-1))}`);

  // 2. A Cards session to its end.
  await page.click("#btn-cards");
  for (let i = 0; i < A_DUE; i += 1) {
    await page.waitForFunction(() => window.__screen().endsWith(":front"));
    await page.keyboard.press("Space");
    await page.waitForSelector("#grades:not([hidden])");
    await page.keyboard.press("2");
  }
  await page.waitForFunction(() => window.__screen() === "done");
  await until(() => a.writes.length === A_DUE, { what: "the grades to be written" }).catch(() => {});
  check(
    `a Cards session is finished and its ${A_DUE} grades are saved: no review is pending`,
    (await screen(page)) === "done" && a.writes.length === A_DUE && a.writes.every((w) => /^Words!G\d+:L\d+$/.test(w.range)) && (await page.evaluate((key) => localStorage.getItem(key), reviewsKey(a.id))) === null,
    `${await screen(page)}, ${JSON.stringify(a.writes.map((w) => w.range))}`,
  );

  // 3. Two hours later no token can be had.
  refuseToken(context);
  await context.clock.fastForward(TWO_HOURS);
  await page.click("#btn-done");
  await page.waitForFunction(() => !["done", "loading"].includes(window.__screen())).catch(() => {});
  check("two hours later, with no token to be had, \"Done\" leads to the sign-in screen", (await screen(page)) === "signin" && (await page.textContent("#signin-hint")) === "Your session expired — sign in again.", `${await screen(page)}, "${await page.textContent("#signin-hint")}"`);

  refusing = false;
  const stored = await dayData(page, a.id);
  check("A's pending day and A's mirror are in localStorage: today, 4 of 10", same(stored, [JSON.stringify(A_DEVICE_DAY), JSON.stringify([A_DEVICE_DAY])]), JSON.stringify(stored));
  return { page, context, errors, a, stored };
}

// ======================================================= account B signs in

await run("Account B signs in on account A's sign-in screen", async (open) => {
  note("A's day is pending because the check refuses A's writes to Activity (503) until the sign-in screen shows");
  note("one account's token on the other account's spreadsheet: the stub answers 404; what Google answers was not tried");
  const { page, context, errors, a, stored } = await accountAToSignin(open);
  const b = accountB();
  const rowsA = JSON.stringify(a.tabs.Activity);
  const rowsB = JSON.stringify(b.tabs.Activity);

  const loads = countLoads(page);
  const fromA = a.requests.length;
  useAccount(context, b);
  refuseToken(context, false);
  await page.click("#btn-signin");
  const where = await afterSignin(page);

  check("the page reloads exactly once", loads() === 1, `${loads()} loads`);
  check("B lands on Home", where === "home", where);
  const shown = await home(page);
  check(
    "Home shows the day of B's sheet, not A's count: \"Continue · 7 / 10\", streak 1",
    shown.challenge === "Continue · 7 / 10" && shown.streak === "1",
    JSON.stringify(shown),
  );
  check("and B's words: \"11 due · 11 words\"", shown.status === "11 due · 11 words", String(shown.status));
  check("the sync banner is hidden: A's pending day is not B's", shown.banner === false);

  // A pending queue sends its entries again every 30 s. Let that time pass
  // before looking at what reached the sheets.
  await context.clock.runFor(RETRY_MS);
  await sleep(300);
  check(
    "nothing was written to Activity in A's sheet, also once the retry timers came due",
    activityWrites(a).length === 0 && JSON.stringify(a.tabs.Activity) === rowsA,
    JSON.stringify(activityWrites(a)),
  );
  check(
    "nothing was written to Activity in B's sheet",
    activityWrites(b).length === 0 && JSON.stringify(b.tabs.Activity) === rowsB,
    JSON.stringify(activityWrites(b)),
  );
  check("B's sheet was only read: every request to it is a GET answered with 200", b.requests.length > 0 && b.requests.every((r) => r.method === "GET" && r.status === 200), lines(b.requests.filter((r) => r.method !== "GET" || r.status !== 200)).join(", "));
  // Without the fix the app asks A's spreadsheet with B's token here, and
  // the stub refuses with 404.
  check("after B's click nothing of A's spreadsheet was read or changed: no request to it got an answer other than 404", a.requests.slice(fromA).every((r) => r.status === 404), lines(a.requests.slice(fromA)).join(", "));
  check("the page did not reload a second time", loads() === 1 && (await screen(page).catch(() => "?")) === "home", `${loads()} loads, ${await screen(page).catch(() => "?")}`);

  const after = await dayData(page, a.id).catch(() => null);
  check("A's pending day and A's mirror are still in localStorage, unchanged", same(after, stored), JSON.stringify(after));
  const own = await dayData(page, b.id).catch(() => null);
  check("and nothing was put under the keys of B's spreadsheet", same(own, [null, null]), JSON.stringify(own));
  await quiet(errors);
});

// ================================================= account A signs in again

await run("Account A signs in again on its own sign-in screen", async (open) => {
  note("A's day is pending because the check refuses A's writes to Activity (503) until the sign-in screen shows");
  const { page, context, errors, a } = await accountAToSignin(open);

  const loads = countLoads(page);
  await page.evaluate(() => {
    window.__sameLoad = true;
  });
  const from = a.requests.length;
  refuseToken(context, false); // the same account: its session is back
  await page.click("#btn-signin");
  const where = await afterSignin(page);

  check("A lands on Home", where === "home", where);
  check("with no reload", loads() === 0 && (await page.evaluate(() => window.__sameLoad).catch(() => undefined)) === true, `${loads()} loads`);
  check("the spreadsheet was looked for again: one more Drive request, and it is the same one", discoveries(a, from) === 1, lines(a.requests.slice(from)).join(", "));
  const shown = await home(page);
  check("Home shows A's day as A's device has it: \"Continue · 4 / 10\", streak 3", shown.challenge === "Continue · 4 / 10" && shown.streak === "3", JSON.stringify(shown));

  // The day store of this page load is still A's: now that writes work, it
  // saves the pending day.
  await until(() => a.tabs.Activity.at(-1)[2] === "4", { what: "A's pending day to be written" }).catch(() => {});
  check("A's pending day is now written to A's sheet: today's row says 4", same(a.tabs.Activity.at(-1), [TODAY, "10", "4", ""]) && a.tabs.Activity.length === 5, JSON.stringify(a.tabs.Activity.at(-1)));
  const hidden = await page.waitForSelector("#banner", { state: "hidden", timeout: 5000 }).then(() => true, () => false);
  check("and the banner disappears", hidden);
  check("no request was answered with 401 or 404", a.requests.slice(from).every((r) => r.status === 200), lines(a.requests.slice(from).filter((r) => r.status !== 200)).join(", "));
  await quiet(errors);
});

await browser.close();
await server.close();
done();
