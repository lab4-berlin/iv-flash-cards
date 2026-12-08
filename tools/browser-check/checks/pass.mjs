// The whole daily challenge, on the branch that has every part (#111).
// The per-task checks stay where they are. This file adds the walks that
// need Home, the session and the finish screen together:
//
//   node checks/pass.mjs
//
// Already covered, and not repeated here:
// - Leaving at 4 and Continue, including a reload: checks/challenge.mjs,
//   "✕ at 4 correct, and Continue".
// - A sitting across midnight: the row, the finish screen of that day, and
//   Home offering the new day — checks/finish.mjs, "The day is yesterday",
//   and checks/challenge.mjs, "A sitting across midnight".
// - Cards, Choices, Listen, Import, the empty state, onboarding, auto-play
//   and mute: checks/home.mjs, checks/smoke.mjs, checks/challenge.mjs,
//   checks/finish.mjs.
//
// Exits non-zero when a check fails.

import {
  serve,
  launch,
  createSheet,
  openApp,
  words,
  screen,
  until,
  sleep,
  checklist,
  refuseToken,
  useAccount,
  SETTINGS_HEADER,
  ACTIVITY_HEADER,
} from "../harness.mjs";

const TODAY = "2026-12-09";
const NOW = `${TODAY}T10:00:00`;
const TWO_HOURS = 2 * 60 * 60 * 1000;
const RETRY_MS = 30_000;
const STEP_AT = 400;
const FADE = 150;
const HOLD = 360; // past the 300 ms in which a challenge word takes no answer

const PHONE = { width: 375, height: 667 };
const WEB = { width: 1024, height: 768 };
const NOT_SAVED = "Today is not saved yet — retrying in the background";
const DONE_PANEL = ["✓ Daily challenge", "Done for today"];
const SESSION_EXPIRED = "Your session expired — sign in again.";

const NAMES = ["la casa", "el perro", "el sol", "la mesa", "la luna", "el gato", "el libro", "la flor", "el mar", "la calle"];
const WEEK = ["2026-12-03", "2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08"];

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const { scenario, check, note, done } = checklist();

const server = await serve();
const browser = await launch();
console.log(`Chrome ${browser.version()}${process.env.HEADED === "1" ? "" : " (headless)"}, site/ served on ${server.origin}`);

const settings = (...rows) => [SETTINGS_HEADER, ["learning_language", "es"], ...rows];
const goal = (n) => settings(["daily_goal", String(n)]);
const activity = (...rows) => [ACTIVITY_HEADER, ...rows];
const finished = (date, size = 10) => [date, String(size), String(size), "1"];
const week = () => WEEK.map((date) => finished(date));
const fresh = (names, language = "es") => words(names.map((word) => ({ word, language })));
const reviewed = (names) => words(names.map((word) => ({ word, due: "2026-12-05", interval: 3 })));

const translation = (sheet, word) => sheet.tabs.Words.find((row) => row[0] === word)?.[1];
const onDate = (sheet, date = TODAY) => sheet.tabs.Activity.filter((row) => row[0] === date);
const activityWrites = (sheet) => [...sheet.writes, ...sheet.refused].filter((w) => (w.range ?? "").startsWith("Activity!"));

async function run(name, body) {
  scenario(name);
  const contexts = [];
  const open = async (options) => {
    const app = await openApp(browser, { origin: server.origin, now: NOW, viewport: PHONE, ...options });
    contexts.push(app.context);
    return app;
  };
  try {
    await body(open);
  } catch (error) {
    check("the scenario ran to its end", false, error.stack?.split("\n").slice(0, 4).join(" | ") ?? error.message);
  } finally {
    for (const context of contexts) await context.close().catch(() => {});
  }
}

async function quiet(errors) {
  await sleep(300);
  check("no page error, no console.error", errors.length === 0, errors.join(" | "));
}

function home(page) {
  return page.evaluate(() => {
    const $ = (id) => document.getElementById(id);
    const shown = (el) => Boolean(el) && el.getClientRects().length > 0;
    const text = (el) => (shown(el) ? el.innerText.replace(/\s+/g, " ").trim() : null);
    const lines = (el) => (shown(el) ? [text(el.querySelector(".challenge-name")), text(el.querySelector(".challenge-sub"))] : null);
    const days = [...document.querySelectorAll("#home-streak .day")];
    return {
      screen: window.__screen(),
      count: text(document.querySelector("#home-streak .streak-count")),
      marks: days.map((day) => [...day.classList].filter((name) => name !== "day").sort().join("+")).join(" "),
      button: lines($("btn-challenge")),
      panel: lines($("challenge-done")),
      message: text($("home-first")),
      banner: shown($("banner")),
      status: text($("home-status")),
    };
  });
}

function finishOf(page) {
  return page.evaluate(() => {
    const $ = (id) => document.getElementById(id);
    const shown = (el) => Boolean(el) && el.getClientRects().length > 0;
    const text = (el) => (shown(el) ? el.textContent.replace(/\s+/g, " ").trim() : null);
    return {
      screen: window.__screen(),
      count: text(document.querySelector("#finish-streak .streak-count")),
      warn: text($("finish-warn")),
      banner: shown($("banner")),
    };
  });
}

const onHome = (page) => page.waitForFunction(() => window.__screen() === "home");
const onFinish = (page) => page.waitForFunction(() => window.__screen() === "finish");
const toFront = (page) => page.evaluate(() => void document.dispatchEvent(new Event("visibilitychange")));

/** Stop the page's clock one second on, so a word's 300 ms have passed and
 *  only `clock.runFor` moves time from here. */
async function stopClock(context, page) {
  const now = await page.evaluate(() => Date.now());
  await context.clock.pauseAt(now + 1000);
}

/**
 * Answer the challenge word on screen correctly. A card is revealed and
 * graded; a question is picked and confirmed. Resolves when the next word,
 * the finish screen, or the practice end screen is up.
 */
async function answerCorrect(page, sheet) {
  await page.waitForFunction(() => window.__screen().startsWith("card["));
  await sleep(HOLD);
  const choice = await page.evaluate(() => {
    const options = document.getElementById("options");
    if (options.getClientRects().length === 0) return null;
    return {
      word: document.getElementById("word-front").textContent,
      options: [...options.querySelectorAll(".opt .label")].map((el) => el.textContent),
    };
  });
  if (choice) {
    const index = choice.options.indexOf(translation(sheet, choice.word));
    if (index < 0) throw new Error(`no translation of "${choice.word}" among ${choice.options.join(" / ")}`);
    await page.keyboard.press(String(index + 1));
    await page.waitForSelector("#btn-next:not([hidden])");
    await page.keyboard.press("Enter");
  } else {
    await page.keyboard.press("Space");
    await page.waitForSelector("#grades:not([hidden])");
    await page.keyboard.press("2");
  }
  await page.waitForFunction(() => {
    const now = window.__screen();
    return now === "finish" || now === "done" || now.endsWith(":front");
  });
}

async function startChallenge(page) {
  await page.click("#btn-challenge");
  await page.waitForSelector("#card:not([hidden])");
}

// ============================================================== the full day

for (const [size, viewport] of [["375", PHONE], ["web", WEB]]) {
  await run(`The full day (${size})`, async (open) => {
    const sheet = createSheet({ words: fresh(NAMES), activity: activity(...week()) });
    const { page, context, errors } = await open({ sheet, viewport });
    const before = await home(page);
    check('Home offers "10 words", streak 4', same(before.button, ["Daily challenge", "10 words"]) && before.count === "4", JSON.stringify(before));

    await startChallenge(page);
    for (let i = 0; i < 9; i += 1) await answerCorrect(page, sheet);
    await page.waitForFunction(() => window.__screen().endsWith(":front"));
    await sleep(HOLD);
    await page.keyboard.press("Space");
    await page.waitForSelector("#grades:not([hidden])");
    await stopClock(context, page);
    await page.keyboard.press("2");
    await onFinish(page);
    check("the finish screen opens on the streak it had: 4", (await finishOf(page)).count === "4", (await finishOf(page)).count);
    await context.clock.runFor(STEP_AT + FADE + 40);
    const stepped = await finishOf(page);
    check("the streak step runs: the count is 5, and the session is gone", stepped.count === "5" && stepped.screen === "finish", JSON.stringify(stepped));
    await context.clock.resume();

    await until(() => onDate(sheet).some((row) => row[3] === "1"), { what: "the finished day to be written" }).catch(() => {});
    await page.click("#finish-done");
    await onHome(page);
    const after = await home(page);
    check(
      "Done leads Home to done today, streak 5",
      after.screen === "home" && same(after.panel, DONE_PANEL) && after.button === null && after.count === "5",
      JSON.stringify(after),
    );

    await page.reload();
    await onHome(page);
    const reloaded = await home(page);
    check(
      "after a reload it is still done, with the same streak",
      reloaded.screen === "home" && same(reloaded.panel, DONE_PANEL) && reloaded.count === "5",
      JSON.stringify(reloaded),
    );
    check("the sheet's row for today is done", onDate(sheet).some((row) => row[0] === TODAY && row[3] === "1"), JSON.stringify(onDate(sheet)));
    await quiet(errors);
  });
}

// ================================================================ two devices

await run("Two devices — Continue, then done, from the other Home", async (open) => {
  const sheet = createSheet({ words: fresh(NAMES), activity: activity(...week()) });
  const a = await open({ sheet, viewport: PHONE });
  const b = await open({ sheet, viewport: WEB });
  await b.page.evaluate(() => {
    window.__sameLoad = true;
  });

  await startChallenge(a.page);
  for (let i = 0; i < 4; i += 1) await answerCorrect(a.page, sheet);
  await until(() => onDate(sheet).some((row) => row[2] === "4"), { what: "the fourth correct answer" }).catch(() => {});
  await toFront(b.page);
  await b.page.waitForFunction(() => document.querySelector("#btn-challenge .challenge-sub")?.textContent.startsWith("Continue")).catch(() => {});
  const mid = await home(b.page);
  check(
    'device B, brought to the front, reads "Continue · 4 / 10" and did not reload',
    same(mid.button, ["Daily challenge", "Continue · 4 / 10"]) && (await b.page.evaluate(() => window.__sameLoad)) === true,
    JSON.stringify(mid.button),
  );

  for (let i = 0; i < 6; i += 1) await answerCorrect(a.page, sheet);
  await onFinish(a.page);
  await until(() => onDate(sheet).some((row) => row[3] === "1"), { what: "the day finished on A" }).catch(() => {});
  await toFront(b.page);
  await b.page.waitForSelector("#challenge-done:not([hidden])").catch(() => {});
  const end = await home(b.page);
  check(
    "device B, brought to the front again, shows done today and streak 5, still without a reload",
    same(end.panel, DONE_PANEL) && end.count === "5" && (await b.page.evaluate(() => window.__sameLoad)) === true,
    JSON.stringify(end),
  );
  await quiet(a.errors);
  await quiet(b.errors);
});

await run("Two devices — both start, one finishes, the other answers once more", async (open) => {
  const sheet = createSheet({ words: fresh(NAMES.slice(0, 4)), settings: goal(2), activity: activity(...week()) });
  const a = await open({ sheet, viewport: PHONE });
  const b = await open({ sheet, viewport: WEB });
  await startChallenge(a.page);
  await startChallenge(b.page);
  await answerCorrect(a.page, sheet);
  await answerCorrect(a.page, sheet);
  await onFinish(a.page);
  await until(() => onDate(sheet).some((row) => row[3] === "1"), { what: "A to finish the day" }).catch(() => {});
  await answerCorrect(b.page, sheet);
  await sleep(400);
  check("the day is still done in the sheet", onDate(sheet).some((row) => row[3] === "1"), JSON.stringify(onDate(sheet)));

  await a.page.reload();
  await b.page.reload();
  await onHome(a.page);
  await onHome(b.page);
  const aHome = await home(a.page);
  const bHome = await home(b.page);
  check("after a reload both devices show done today", same(aHome.panel, DONE_PANEL) && same(bHome.panel, DONE_PANEL), JSON.stringify({ a: aHome.panel, b: bHome.panel }));
  await quiet(a.errors);
  await quiet(b.errors);
});

// ================================================================== a new day

await run("The next day — the finished day counts, and today is a new challenge", async (open) => {
  const sheet = createSheet({ words: fresh(NAMES.slice(0, 4)), settings: goal(2), activity: activity(...week()) });
  const { page, context, errors } = await open({ sheet, now: `${TODAY}T23:50:00` });
  await startChallenge(page);
  await answerCorrect(page, sheet);
  await answerCorrect(page, sheet);
  await onFinish(page);
  await page.click("#finish-done");
  await onHome(page);
  check("just finished: done today, streak 5", (await home(page)).count === "5" && same((await home(page)).panel, DONE_PANEL), JSON.stringify(await home(page)));

  await context.clock.setSystemTime("2026-12-10T00:10:00");
  await toFront(page);
  await page.waitForFunction(() => !document.getElementById("btn-challenge").hidden).catch(() => {});
  const next = await home(page);
  check(
    'the next day: streak 5, today open, a fresh challenge — "2 words", not Continue',
    next.count === "5" && next.marks.endsWith("open+today") && next.marks.includes("done") && same(next.button, ["Daily challenge", "2 words"]) && next.panel === null,
    JSON.stringify(next),
  );
  await quiet(errors);
});

// =================================================================== the goal

await run("daily_goal — before the first correct answer, and after it", async (open) => {
  const sheet = createSheet({ words: fresh(NAMES), activity: activity(...week()) });
  const { page, errors } = await open({ sheet });
  const yesterday = sheet.tabs.Activity.find((row) => row[0] === "2026-12-08").slice();

  sheet.tabs.Settings.push(["daily_goal", "3"]);
  await toFront(page);
  await page.waitForFunction(() => document.querySelector("#btn-challenge .challenge-sub")?.textContent === "3 words").catch(() => {});
  check('before any correct answer, the new goal applies: "3 words"', same((await home(page)).button, ["Daily challenge", "3 words"]), JSON.stringify((await home(page)).button));
  await startChallenge(page);
  check("and the session is that size: 0 / 3", (await page.textContent("#progress-count")).trim() === "0 / 3", await page.textContent("#progress-count"));
  await page.click("#btn-close");
  await onHome(page);

  sheet.tabs.Settings.at(-1)[1] = "8";
  await toFront(page);
  await page.waitForFunction(() => document.querySelector("#btn-challenge .challenge-sub")?.textContent === "8 words").catch(() => {});
  await startChallenge(page);
  await answerCorrect(page, sheet);
  check("the first correct answer fixes the goal: 1 / 8", (await page.textContent("#progress-count")).includes("1 / 8"), await page.textContent("#progress-count"));
  await page.click("#btn-close");
  await onHome(page);

  sheet.tabs.Settings.at(-1)[1] = "2";
  await toFront(page);
  await page.waitForFunction(() => document.querySelector("#btn-challenge .challenge-sub")?.textContent.startsWith("Continue")).catch(() => {});
  const kept = await home(page);
  check('after that, today keeps its goal: "Continue · 1 / 8"', same(kept.button, ["Daily challenge", "Continue · 1 / 8"]) && kept.count === "4", JSON.stringify(kept));
  check("an earlier done day stays done, and the streak still counts it", same(sheet.tabs.Activity.find((row) => row[0] === "2026-12-08"), yesterday) && kept.count === "4", JSON.stringify(sheet.tabs.Activity));
  await quiet(errors);
});

// =============================================================== a missed day

await run("A missed day — streak 0, the missed mark, no first-time message", async (open) => {
  // Monday done, Tuesday absent, Wednesday open: a gap of one day.
  const sheet = createSheet({ words: fresh(NAMES), activity: activity(finished("2026-12-07")) });
  const { page, errors } = await open({ sheet });
  const shown = await home(page);
  check("the streak is 0", shown.count === "0", shown.count);
  check("Tuesday is missed and today is open", shown.marks === "neutral neutral neutral neutral done missed open+today", shown.marks);
  check("there is no first-time message", shown.message === null, JSON.stringify(shown.message));
  await quiet(errors);
});

// ============================================================ a day not saved

await run("Not saved — close the page, reopen with writes working", async (open) => {
  const sheet = createSheet({ words: fresh(NAMES.slice(0, 4)), settings: goal(2), activity: activity(...week()) });
  const { page, errors } = await open({ sheet });
  sheet.failWrites(503);
  await startChallenge(page);
  await answerCorrect(page, sheet);
  await answerCorrect(page, sheet);
  await onFinish(page);
  const end = await finishOf(page);
  check("the finish screen shows the banner and the not-saved line", end.banner === true && end.warn === NOT_SAVED, JSON.stringify(end));
  check("the day is not in the sheet", onDate(sheet).length === 0, JSON.stringify(onDate(sheet)));

  sheet.failWrites(false);
  await page.reload();
  await onHome(page);
  await until(() => onDate(sheet).some((row) => row[3] === "1"), { what: "the pending day to be written" }).catch(() => {});
  const again = await home(page);
  check(
    "reopened with writes working: the day is done on Home and in the sheet",
    same(again.panel, DONE_PANEL) && again.count === "5" && onDate(sheet).some((row) => same(row, [TODAY, "2", "2", "1"])),
    JSON.stringify({ home: again, rows: onDate(sheet) }),
  );
  await quiet(errors);
});

await run("Closing while the finishing write is still in flight", async (open) => {
  const sheet = createSheet({ words: fresh(NAMES.slice(0, 4)), settings: goal(2), activity: activity(...week()) });
  const { page, errors } = await open({ sheet });
  let released = false;
  let resolveGate = () => {};
  const gate = new Promise((resolve) => {
    resolveGate = resolve;
  });
  const release = () => {
    if (!released) {
      released = true;
      resolveGate();
    }
  };
  let holding = true;
  await page.route(
    (url) => url.hostname === "sheets.googleapis.com" && decodeURIComponent(url.pathname + url.search).includes("Activity"),
    async (route) => {
      const method = route.request().method();
      if (holding && (method === "POST" || method === "PUT")) await gate;
      await route.fallback().catch(() => {});
    },
  );
  try {
    await startChallenge(page);
    await answerCorrect(page, sheet);
    await answerCorrect(page, sheet);
    await onFinish(page);
    check("the finish screen is up while the write has not landed", (await screen(page)) === "finish" && onDate(sheet).length === 0, JSON.stringify(onDate(sheet)));
    holding = false;
    const reloading = page.reload();
    release();
    await reloading;
    await onHome(page);
    await until(() => onDate(sheet).some((row) => row[3] === "1"), { what: "the day to be written after the reopen" }).catch(() => {});
    const again = await home(page);
    check(
      "reopened: the day is done on Home and in the sheet",
      same(again.panel, DONE_PANEL) && again.count === "5" && onDate(sheet).some((row) => row[3] === "1"),
      JSON.stringify({ home: again, rows: onDate(sheet) }),
    );
  } finally {
    holding = false;
    release();
  }
  await quiet(errors);
});

// ==================================================================== Practice

await run("Practice does not count — a full Cards session and a full Choices session", async (open) => {
  const names = NAMES.slice(0, 4);
  const sheet = createSheet({ words: reviewed(names), activity: activity(...week()) });
  const { page, errors } = await open({ sheet });
  const rows = JSON.stringify(sheet.tabs.Activity);
  check('before: "4 words", streak 4', same((await home(page)).button, ["Daily challenge", "4 words"]) && (await home(page)).count === "4");

  await page.click("#btn-cards");
  await page.waitForSelector("#card:not([hidden])");
  while ((await screen(page)).startsWith("card[")) {
    await page.keyboard.press("Space");
    await page.waitForSelector("#grades:not([hidden])");
    await page.keyboard.press("2");
    await page.waitForFunction(() => window.__screen() === "done" || window.__screen().endsWith(":front"));
    await sleep(200);
  }
  check("Cards reaches its end screen", (await screen(page)) === "done", await screen(page));
  await page.click("#btn-done");
  await onHome(page);

  await page.click("#btn-choices");
  await page.waitForSelector("#options:not([hidden])");
  while ((await screen(page)).startsWith("card[")) {
    const choice = await page.evaluate(() => ({
      word: document.getElementById("word-front").textContent,
      options: [...document.querySelectorAll("#options .opt .label")].map((el) => el.textContent),
    }));
    const index = choice.options.indexOf(translation(sheet, choice.word));
    if (index < 0) throw new Error(`no translation of "${choice.word}" among ${choice.options.join(" / ")}`);
    await page.keyboard.press(String(index + 1));
    await page.waitForSelector("#btn-next:not([hidden])");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => window.__screen() === "done" || window.__screen().endsWith(":front"));
    await sleep(200);
  }
  check("Choices reaches its end screen", (await screen(page)) === "done", await screen(page));
  await until(() => sheet.writes.length >= 8, { what: "the eight grades" }).catch(() => {});
  await page.click("#btn-done");
  await onHome(page);
  const after = await home(page);
  check(
    'neither the challenge count nor the streak moved: still "4 words", streak 4',
    same(after.button, ["Daily challenge", "4 words"]) && after.count === "4",
    JSON.stringify(after),
  );
  check("nothing was written to Activity", activityWrites(sheet).length === 0 && JSON.stringify(sheet.tabs.Activity) === rows, activityWrites(sheet).map((w) => w.range).join(", "));
  await quiet(errors);
});

// ================================================= a token that cannot be had

await run('No token — "Done" after a Cards session', async (open) => {
  const sheet = createSheet({ words: fresh(["la casa"]) });
  const { page, context, errors } = await open({ sheet });
  await page.click("#btn-cards");
  await page.waitForSelector("#card:not([hidden])");
  await page.keyboard.press("Space");
  await page.waitForSelector("#grades:not([hidden])");
  await page.keyboard.press("2");
  await page.waitForFunction(() => window.__screen() === "done");
  await until(() => sheet.writes.length === 1, { what: "the grade" }).catch(() => {});

  await context.clock.fastForward(TWO_HOURS);
  refuseToken(context);
  await page.click("#btn-done");
  await page.waitForFunction(() => !["done", "loading"].includes(window.__screen())).catch(() => {});
  check(
    'the sign-in screen, with the "session expired" hint, and not the error screen',
    (await screen(page)) === "signin" && (await page.textContent("#signin-hint")) === SESSION_EXPIRED,
    `${await screen(page)}, "${await page.textContent("#signin-hint")}"`,
  );
  await quiet(errors);
});

await run("No token — Home comes to the front, then the refusal is lifted", async (open) => {
  const sheet = createSheet({ words: fresh(NAMES), activity: activity(...week()) });
  const { page, context, errors } = await open({ sheet });
  const before = await home(page);
  await context.clock.fastForward(TWO_HOURS);
  refuseToken(context);
  await toFront(page);
  await sleep(400);
  const stayed = await home(page);
  check(
    "Home stays as it was: no error screen and no sign-in screen",
    stayed.screen === "home" && stayed.count === before.count && same(stayed.button, before.button) && stayed.banner === false,
    JSON.stringify(stayed),
  );

  refuseToken(context, false);
  const from = sheet.requests.length;
  await toFront(page);
  await until(
    () => sheet.requests.slice(from).some((r) => r.method === "GET" && r.target === "Activity!A2:D" && r.status === 200),
    { what: "Home to read the sheet" },
  ).catch(() => {});
  const reads = sheet.requests.slice(from).filter((r) => r.method === "GET");
  check(
    "with the refusal off, bringing Home to the front reads the sheet",
    reads.some((r) => r.target === "Activity!A2:D" && r.status === 200) && reads.some((r) => r.target === "Settings!A2:B" && r.status === 200),
    JSON.stringify(reads),
  );
  check("Home is still Home", (await screen(page)) === "home", await screen(page));
  await quiet(errors);
});

// =========================================================== a second account

const mirrorKey = (id) => `iv-flash-cards.activity-last.${id}`;
const pendingKey = (id) => `iv-flash-cards.pending-activity.${id}`;

await run("A second account — A's challenge was not saved", async (open) => {
  note("A's writes to Activity are refused by this check (503) until A is signed in again. Word grades are saved. What Google answers to one account's token on the other's spreadsheet was not tried; the stub answers 404.");
  const a = createSheet({ words: fresh(NAMES.slice(0, 4)), settings: goal(2), activity: activity(...week()) });
  const b = createSheet({
    id: "sheet-b",
    words: fresh(["la sal", "el queso", "la sopa", "el arroz"]),
    activity: activity(finished("2026-12-08")),
  });
  const { page, context, errors } = await open({ sheet: a });
  let refusing = true;
  await context.route(
    (url) => url.hostname === "sheets.googleapis.com" && decodeURIComponent(url.pathname).includes(`/${a.id}/values/Activity`),
    (route) => {
      if (!refusing || route.request().method() === "GET") return route.fallback();
      return route.fulfill({
        status: 503,
        headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" },
        contentType: "application/json",
        body: JSON.stringify({ error: { code: 503, message: "check: A's writes to Activity fail" } }),
      });
    },
  );

  await startChallenge(page);
  await answerCorrect(page, a);
  await answerCorrect(page, a);
  await onFinish(page);
  const end = await finishOf(page);
  check("A finished, and the day is not saved: the banner and the not-saved line, nothing in the sheet", end.banner && end.warn === NOT_SAVED && onDate(a).length === 0, JSON.stringify({ end, rows: onDate(a) }));

  // Done on this screen returns Home from memory and does not ask for a
  // token (design/daily-challenge.md). The sign-in screen is the practice
  // end screen's Done, which is the one that reads the sheet (#119).
  await page.click("#finish-done");
  await onHome(page);
  check("Done returns Home, showing the day from memory", same((await home(page)).panel, DONE_PANEL), JSON.stringify(await home(page)));

  await page.click("#btn-cards");
  await page.waitForSelector("#card:not([hidden])");
  while ((await screen(page)).startsWith("card[")) {
    await page.keyboard.press("Space");
    await page.waitForSelector("#grades:not([hidden])");
    await page.keyboard.press("2");
    await page.waitForFunction(() => window.__screen() === "done" || window.__screen().endsWith(":front"));
    await sleep(200);
  }
  await until(() => a.writes.some((w) => (w.range ?? "").startsWith("Words!")), { what: "the practice grades" }).catch(() => {});
  check("Cards reached its end screen", (await screen(page)) === "done", await screen(page));
  // Jump the clock without firing timers. A fast-forward would run the
  // pending day's retries, and one of them would take a new token before
  // the refusal is on.
  const jumped = await page.evaluate(() => Date.now());
  await context.clock.setSystemTime(jumped + TWO_HOURS);
  refuseToken(context);
  await page.click("#btn-done");
  await page.waitForFunction(() => window.__screen() === "signin").catch(() => {});
  check(
    'with no token to be had, Done leads to the sign-in screen, not the error screen',
    (await screen(page)) === "signin" && (await page.textContent("#signin-hint")) === SESSION_EXPIRED,
    `${await screen(page)}, "${await page.textContent("#signin-hint")}"`,
  );

  const rowsA = JSON.stringify(a.tabs.Activity);
  const rowsB = JSON.stringify(b.tabs.Activity);
  useAccount(context, b);
  refuseToken(context, false);
  await page.click("#btn-signin");
  await page.waitForFunction(() => window.__screen() === "home", null, { timeout: 8000 }).catch(() => {});
  await sleep(500);
  const bHome = await home(page);
  check(
    'B\'s Home shows B\'s own day: streak 1, "4 words", not A\'s done day',
    bHome.screen === "home" && bHome.count === "1" && same(bHome.button, ["Daily challenge", "4 words"]) && bHome.panel === null,
    JSON.stringify(bHome),
  );
  await context.clock.runFor(RETRY_MS);
  await sleep(300);
  check("nothing of A's day is in B's Activity, and A's sheet gained none either", JSON.stringify(b.tabs.Activity) === rowsB && JSON.stringify(a.tabs.Activity) === rowsA, JSON.stringify({ a: a.tabs.Activity, b: b.tabs.Activity }));

  refusing = false;
  useAccount(context, a);
  // A reload drops the token held in memory. The next request is A's,
  // which is who this device now signs in.
  await page.reload();
  await onHome(page);
  await until(() => onDate(a).some((row) => row[3] === "1"), { what: "A's pending day to be written" }).catch(() => {});
  const aHome = await home(page);
  check(
    "A opens the app again with writes working: A's day is done on Home and in A's sheet",
    aHome.count === "5" && same(aHome.panel, DONE_PANEL) && onDate(a).some((row) => row[3] === "1"),
    JSON.stringify({ home: aHome, rows: onDate(a) }),
  );
  const stored = await page.evaluate(
    ({ pendingB, mirrorB }) => [localStorage.getItem(pendingB), localStorage.getItem(mirrorB)],
    { pendingB: pendingKey(b.id), mirrorB: mirrorKey(b.id) },
  );
  check("nothing of the day was stored under B's keys", same(stored, [null, null]), JSON.stringify(stored));
  await quiet(errors);
});

// =========================================================== another language

await run("Another learning language — the challenge follows it, the streak does not", async (open) => {
  const spanish = ["la casa", "el perro", "el gato", "el libro"];
  const french = ["le chat", "le chien", "la maison", "le livre"];
  const sheet = createSheet({
    words: words([
      ...spanish.map((word) => ({ word, language: "es" })),
      ...french.map((word) => ({ word, language: "fr" })),
    ]),
    activity: activity(...week()),
  });
  const { page, errors } = await open({ sheet });
  const inSpanish = await home(page);
  check('in Spanish: "4 words", streak 4', same(inSpanish.button, ["Daily challenge", "4 words"]) && inSpanish.count === "4", JSON.stringify(inSpanish));
  await startChallenge(page);
  const spanishWord = await page.textContent("#word-front");
  check("the challenge asks a Spanish word", spanish.includes(spanishWord.trim()), spanishWord);
  await page.click("#btn-close");
  await onHome(page);

  sheet.tabs.Settings.find((row) => row[0] === "learning_language")[1] = "fr";
  await page.reload();
  await onHome(page);
  const inFrench = await home(page);
  check('in French: the streak is the same, and the challenge is the French words — "4 words"', inFrench.count === "4" && same(inFrench.button, ["Daily challenge", "4 words"]), JSON.stringify(inFrench));
  await startChallenge(page);
  const seen = [];
  for (let i = 0; i < 4; i += 1) {
    await page.waitForFunction(() => window.__screen().startsWith("card["));
    seen.push((await page.textContent("#word-front")).trim());
    await answerCorrect(page, sheet);
  }
  check("every word of the challenge is French", seen.length === 4 && seen.every((word) => french.includes(word)) && seen.every((word) => !spanish.includes(word)), seen.join(", "));
  await quiet(errors);
});

await browser.close();
await server.close();
done();
