// The challenge finish screen with the streak moment (issue #110): every
// finish state at 375x667 and a web width, measured against
// design/mockups/daily-challenge.html; the streak moment step by step;
// reduced motion; a sitting across midnight; leaving within the first
// 400 ms; failing writes and the "not saved yet" line; the Practice row;
// the keyboard and the accessible names.
//
//   node checks/finish.mjs          HEADED=1 for a real Chrome window
//
// Every scenario reaches the screen the way a learner does: the Daily
// challenge button on Home, then correct answers until the day is done. So
// this check needs the challenge session of #109; while `startChallenge()`
// is still the placeholder of #108, every scenario fails at its first step.
//
// The layout is compared with the mockup as checks/home.mjs does it for
// Home: the mockup is opened in the same Chrome and measured with the same
// code as the app.
//
// The streak moment is checked on a stopped clock (README, "The clock"):
// the check stops the page's time before the last answer and then moves it
// on itself, so "after 400 ms" is exact and not a matter of timing. The
// fades are CSS and run in real time.
//
// Exits non-zero when a check fails.

import { pathToFileURL, fileURLToPath } from "node:url";
import {
  serve,
  launch,
  createSheet,
  openApp,
  words,
  screen,
  until,
  sleep,
  take,
  sounds,
  checklist,
  SETTINGS_HEADER,
  ACTIVITY_HEADER,
} from "../harness.mjs";

// A Wednesday, like the mockup: its strip reads T F S S M T W.
const TODAY = "2026-12-09";
const TOMORROW = "2026-12-10";
const NOW = `${TODAY}T10:00:00`;
const RETRY_MS = 30_000; // site/js/queue.js: retry timer while writes are pending

const PHONE = { width: 375, height: 667 };
const SHORT = { width: 375, height: 420 };
const WEB = { width: 1024, height: 768 };

// site/js/finishscreen.js: the block stays in the before state for 400 ms,
// then the count and today's mark fade out (150 ms), change, and fade in.
const STEP_AT = 400;
const FADE = 150;

// After a word appears: its fade, and the 300 ms in which a challenge takes
// no answer (design/daily-challenge.md).
const SETTLE = 450;

const TITLE = "Daily challenge done";
const MESSAGE = "Come back tomorrow to keep it going.";
const NOT_SAVED = "Today is not saved yet — retrying in the background";
const CAPTION = "Choices needs at least 4 words";

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const { scenario, check, note, done } = checklist();

const server = await serve();
const browser = await launch();
console.log(`Chrome ${browser.version()}${process.env.HEADED === "1" ? "" : " (headless)"}, site/ served on ${server.origin}`);

// ================================================================== fixtures

const settings = (...rows) => [SETTINGS_HEADER, ["learning_language", "es"], ...rows];
const activity = (...rows) => [ACTIVITY_HEADER, ...rows];
const finished = (date, goal = 10) => [date, goal, goal, 1];

// A challenge of two words: two correct answers finish the day.
const GOAL_2 = settings(["daily_goal", "2"]);

// The week of the mockup: Thursday done, Friday missed, Saturday to Tuesday
// done. A streak of 4 while today is open, 5 once today is done.
const WEEK = ["2026-12-03", "2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08"].map((date) => finished(date));
const WEEK_SENTENCE = "Last 7 days: Thursday done, Friday missed, Saturday done, Sunday done, Monday done, Tuesday done";
const WEEK_MARKS = "done missed done done done done";

const NAMES = ["la casa", "el perro", "el sol", "la mesa", "la luna", "el gato", "el libro", "la flor", "el mar", "la calle", "el pan", "la nube"];

/** A `Words` tab of `count` words; without `spec` they are new (and due).
 *  New words are Cards in a challenge, reviewed ones are questions. */
const vocabulary = (count = 12, spec = {}) => words(NAMES.slice(0, count).map((word) => ({ word, ...spec })));

/** The usual sheet: 12 new words, a goal of 2, the week of the mockup. */
const weekSheet = (tabs = {}) => createSheet({ words: vocabulary(), settings: GOAL_2, activity: activity(...WEEK), ...tabs });

const translationOf = (sheet, word) => (sheet.tabs.Words ?? []).find((row, i) => i > 0 && row[0] === word)?.[1];
const lastActivityRow = (sheet) => sheet.tabs.Activity.at(-1);
const activityWrites = (list) => list.filter((w) => (w.range ?? "").startsWith("Activity!"));
/** The reads of the sheet since request number `from` (clip downloads are
 *  not reads of the sheet). */
const sheetReads = (sheet, from) => sheet.requests.slice(from).filter((r) => r.method === "GET" && !r.target.startsWith("Drive"));

// ================================================================== the page

/** One scenario: its own devices, closed at the end; a thrown error is a
 *  failed check, and the next scenario still runs. */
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

/** What the finish screen says, read from the page. */
function finish(page) {
  return page.evaluate(() => {
    const $ = (id) => document.getElementById(id);
    const shown = (el) => Boolean(el) && el.getClientRects().length > 0;
    const text = (el) => (shown(el) ? el.textContent.replace(/\s+/g, " ").trim() : null);
    // The text of a button without the shortcut caption printed inside it.
    const label = (el) =>
      [...el.childNodes]
        .filter((node) => !(node.nodeType === 1 && node.classList.contains("key")))
        .map((node) => node.textContent)
        .join("")
        .replace(/\s+/g, " ")
        .trim();
    const root = $("state-finish");
    const days = [...root.querySelectorAll(".day")];
    const buttons = [...root.querySelectorAll("button")].filter(shown);
    return {
      shown: shown(root),
      title: text(root.querySelector(".home-title")),
      count: text(root.querySelector(".streak-count")),
      label: text(root.querySelector(".streak-label")),
      marks: days.map((day) => [...day.classList].filter((name) => name !== "day").sort().join("+")).join(" "),
      letters: days.map((day) => day.querySelector(".wd").textContent).join(" "),
      sentence: $("finish-streak").getAttribute("aria-label"),
      fading: $("finish-streak").classList.contains("fading"),
      message: text(root.querySelector(".finish-msg")),
      warn: text($("finish-warn")),
      group: text(root.querySelector(".group-label")),
      status: text($("finish-status")),
      buttons: buttons.map(label),
      enabled: buttons.filter((button) => !button.disabled).map(label),
      caption: text($("finish-choices-caption")),
      solid: [...root.querySelectorAll(".solid")].filter(shown).map((el) => el.id),
      banner: shown($("banner")),
      // What a session screen has and this one must not.
      session: ["progress", "btn-close", "btn-mute", "card", "grades", "options", "btn-next"].filter((id) => shown($(id))),
    };
  });
}

/** What Home says, read from the page: the part the finish screen leads to. */
function home(page) {
  return page.evaluate(() => {
    const $ = (id) => document.getElementById(id);
    const shown = (el) => Boolean(el) && el.getClientRects().length > 0;
    const text = (el) => (shown(el) ? el.innerText.replace(/\s+/g, " ").trim() : null);
    const lines = (el) => (shown(el) ? [text(el.querySelector(".challenge-name")), text(el.querySelector(".challenge-sub"))] : null);
    const days = [...document.querySelectorAll("#home-streak .day")];
    return {
      count: text(document.querySelector("#home-streak .streak-count")),
      marks: days.map((day) => [...day.classList].filter((name) => name !== "day").sort().join("+")).join(" "),
      letters: days.map((day) => day.querySelector(".wd").textContent).join(" "),
      button: lines($("btn-challenge")),
      panel: lines($("challenge-done")),
      status: text($("home-status")),
      choices: !$("btn-choices").disabled,
      banner: shown($("banner")),
    };
  });
}

const DONE_PANEL = ["✓ Daily challenge", "Done for today"];
const onHome = (page) => page.waitForFunction(() => window.__screen() === "home");
const onFinish = (page) => page.waitForFunction(() => window.__screen() === "finish");

// ====================================================== playing the challenge

/** How many correct answers finish today's challenge, read from Home's
 *  button: "2 words", or "Continue · 1 / 2". */
async function left(page) {
  const sub = (await page.textContent("#btn-challenge .challenge-sub")).trim();
  const size = /^(\d+) words?$/.exec(sub);
  if (size) return Number(size[1]);
  const progress = /(\d+) \/ (\d+)$/.exec(sub);
  if (progress) return Number(progress[2]) - Number(progress[1]);
  throw new Error(`Home's challenge button reads "${sub}"`);
}

/**
 * Bring the word on screen to its last step: a card is revealed and its
 * grading row is there; a question is answered correctly and Next is there.
 * What is still missing is one input: "Knew it" for the card, Next for the
 * question (see `complete`).
 */
async function toLastStep(page, sheet) {
  const shown = await page.evaluate(() => {
    const options = document.getElementById("options");
    return {
      screen: window.__screen(),
      word: document.getElementById("word-front").textContent,
      options: options.getClientRects().length > 0 ? [...options.querySelectorAll(".opt .label")].map((el) => el.textContent) : null,
    };
  });
  if (!shown.screen.startsWith("card[")) throw new Error(`no word is on screen: the screen is "${shown.screen}"`);
  if (shown.options) {
    const index = shown.options.indexOf(translationOf(sheet, shown.word));
    if (index === -1) throw new Error(`no option of "${shown.word}" is its translation: ${shown.options.join(" / ")}`);
    await page.keyboard.press(String(index + 1));
    await page.waitForSelector("#btn-next:not([hidden])");
    return { word: shown.word, format: "choices" };
  }
  await page.keyboard.press("Space");
  await page.waitForSelector("#grades:not([hidden])");
  return { word: shown.word, format: "cards" };
}

/** The one input that completes a word brought `toLastStep`: with a key,
 *  or with a click on the button. */
async function complete(page, step, { mouse = false } = {}) {
  if (step.format === "choices") {
    if (mouse) await page.click("#btn-next");
    else await page.keyboard.press("Enter");
  } else if (mouse) await page.click("#btn-right");
  else await page.keyboard.press("2");
}

/** Answer the word on screen correctly and wait for what follows it. */
async function answer(page, sheet) {
  const step = await toLastStep(page, sheet);
  await complete(page, step);
  await page.waitForFunction((word) => {
    const now = window.__screen();
    return now === "finish" || (now.endsWith(":front") && !now.startsWith(`card[${word}]`));
  }, step.word);
  await sleep(SETTLE);
}

/**
 * Open the app, start the Daily challenge from Home and answer every word
 * but the last one. Returns the app; the last word is on screen and
 * untouched.
 */
async function play(open, options) {
  const app = await open(options);
  const { page, sheet } = app;
  const where = await screen(page);
  if (where !== "home") throw new Error(`the app opened on "${where}", not on Home`);
  const answers = await left(page);
  await page.click("#btn-challenge");
  const started = await page.waitForSelector("#card:not([hidden])", { timeout: 3000 }).then(() => true, () => false);
  if (!started) throw new Error("the Daily challenge button started no session (the challenge session is task #109)");
  await sleep(SETTLE);
  for (let i = 1; i < answers; i += 1) await answer(page, sheet);
  return app;
}

/** Play the whole challenge: the finish screen is on show, in real time. */
async function playToFinish(open, options, { mouse = false } = {}) {
  const app = await play(open, options);
  const step = await toLastStep(app.page, app.sheet);
  await complete(app.page, step, { mouse });
  await onFinish(app.page);
  return app;
}

/** Wait until the streak moment is over (in real time). */
const stepOver = (page, count) =>
  page.waitForFunction(
    (expected) => {
      const block = document.getElementById("finish-streak");
      return !block.classList.contains("fading") && block.querySelector(".streak-count")?.textContent === expected;
    },
    String(count),
    { timeout: 3000 },
  );

// ------------------------------------------------------- the stopped clock

/** Stop the page's time (one second on from now: whatever a word was still
 *  waiting for has run). Only `clock.runFor` moves it from here. */
async function stopClock(context, page) {
  const now = await page.evaluate(() => Date.now());
  await context.clock.pauseAt(now + 1000);
}

/**
 * On a stopped clock: move time on in steps of 10 ms until the finish
 * screen is on show. Returns the time that took: 0 when the last answer
 * opened the screen itself.
 */
async function finishOpens(context, page) {
  for (let waited = 0; waited <= 1000; waited += 10) {
    if ((await screen(page)) === "finish") return waited;
    await context.clock.runFor(10);
  }
  throw new Error("the finish screen did not open within 1 s of the last answer");
}

/**
 * From now on, note what the finish screen shows every time it changes
 * while it is on show, and every fade that starts in the page.
 * Observation only.
 */
const watch = (page) =>
  page.evaluate(() => {
    const root = document.getElementById("state-finish");
    window.__frames = [];
    const frame = () => {
      if (root.hidden) return;
      const now = JSON.stringify({
        text: root.innerText.replace(/\s+/g, " ").trim(),
        count: root.querySelector(".streak-count")?.textContent ?? null,
        today: [...(root.querySelector(".day:last-child")?.classList ?? [])].sort().join(" "),
        fading: root.querySelector(".streak").classList.contains("fading"),
        notSaved: !document.getElementById("finish-warn").hidden,
      });
      if (window.__frames.at(-1) !== now) window.__frames.push(now);
    };
    new MutationObserver(frame).observe(root, { subtree: true, childList: true, attributes: true, characterData: true });
    window.__fades = [];
    const what = (el) => el.id || [...el.classList].join(".");
    document.addEventListener("animationstart", (e) => window.__fades.push(`animation ${e.animationName} on ${what(e.target)}`), true);
    document.addEventListener("transitionrun", (e) => window.__fades.push(`transition ${e.propertyName} on ${what(e.target)}`), true);
  });
const frames = async (page) => (await page.evaluate(() => window.__frames)).map((frame) => JSON.parse(frame));
const fades = (page) => page.evaluate(() => window.__fades.splice(0));

/** How the parts of the streak block are drawn right now. */
const drawn = (page) =>
  page.evaluate(() => {
    const root = document.getElementById("state-finish");
    const of = (el) => {
      const style = getComputedStyle(el);
      return { opacity: style.opacity, property: style.transitionProperty, duration: style.transitionDuration };
    };
    const marks = [...root.querySelectorAll(".day .mark")];
    return {
      screen: { opacity: getComputedStyle(root).opacity, animation: getComputedStyle(root).animationName, duration: getComputedStyle(root).animationDuration },
      count: of(root.querySelector(".streak-count")),
      today: of(marks.at(-1)),
      // Everything else that could move: the label, the other marks, the
      // letters, the message, the buttons.
      others: [root.querySelector(".streak-label"), ...marks.slice(0, -1), ...root.querySelectorAll(".wd, .finish-msg, .btn, .group-label, .status, .home-title")].map(of),
    };
  });

// ================================================== measuring: app and mockup

// The parts of the finish column, top to bottom: [role, selector in the
// mockup, selector in the app]. Of several matches the visible one counts.
const PARTS = [
  ["title", ".title", ".home-title"],
  ["count", ".streak .num", ".streak-count"],
  ["label", ".streak .lbl", ".streak-label"],
  ["strip", ".strip", ".strip"],
  ["message", ".finish-msg", ".finish-msg"],
  ["warn", ".warn", "#finish-warn"],
  ["done", ".done-btn", "#finish-done"],
  ["key-enter", ".done-btn .key", "#finish-done .key"],
  ["group", ".group-label", ".group-label"],
  ["status", ".status", "#finish-status"],
  ["cards", ".row3 > :nth-child(1)", ".row3 > :nth-child(1)"],
  ["choices", ".row3 > :nth-child(2)", ".row3 > :nth-child(2)"],
  ["listen", ".row3 > :nth-child(3)", ".row3 > :nth-child(3)"],
  ["keys", ".keys3", ".keys3"],
  ["key-f", ".keys3 > :nth-child(1)", ".keys3 > :nth-child(1)"],
  ["key-c", ".keys3 > :nth-child(2)", ".keys3 > :nth-child(2)"],
  ["key-l", ".keys3 > :nth-child(3)", ".keys3 > :nth-child(3)"],
  ["caption", ".btn-cap", "#finish-choices-caption"],
];
const MOCK_PARTS = PARTS.map(([role, selector]) => [role, selector]);
const APP_PARTS = PARTS.map(([role, , selector]) => [role, selector]);

// Boxes whose own font is not what the learner reads: only their fill and
// border are compared with the mockup.
const BOXES = ["strip", "keys"];
const TEXT_STYLE = ["fontSize", "fontWeight", "fontStyle", "lineHeight", "letterSpacing", "textTransform", "color"];
const BOX_STYLE = ["backgroundColor", "borderTopWidth", "borderTopStyle", "borderTopColor"];

/** Runs in the page (the app or the mockup): where every part of the
 *  column `column` is, relative to the column, and how it is drawn. The
 *  code of checks/home.mjs. */
function measureColumn({ column, parts }) {
  const col = document.querySelector(column);
  const box = col.getBoundingClientRect();
  const shown = (el) => el.getClientRects().length > 0;
  const round = (n) => Math.round(n * 100) / 100;
  const PROPS = ["fontSize", "fontWeight", "fontStyle", "lineHeight", "letterSpacing", "textTransform", "color", "backgroundColor", "borderTopWidth", "borderTopStyle", "borderTopColor"];
  const css = (el) => {
    const style = getComputedStyle(el);
    return Object.fromEntries(PROPS.map((prop) => [prop, style[prop]]));
  };
  // The text of an element without the shortcut caption printed inside it.
  const label = (el) =>
    [...el.childNodes]
      .filter((node) => !(node.nodeType === 1 && node.classList.contains("key")))
      .map((node) => node.textContent)
      .join("")
      .replace(/\s+/g, " ")
      .trim();

  const out = { width: round(box.width), top: round(box.top), bottom: round(box.bottom), left: round(box.left), parts: [], days: [] };
  for (const [role, selector] of parts) {
    const el = [...col.querySelectorAll(selector)].find(shown);
    if (!el) continue;
    const r = el.getBoundingClientRect();
    out.parts.push({ role, top: round(r.top - box.top), left: round(r.left - box.left), width: round(r.width), height: round(r.height), text: label(el), style: css(el) });
  }
  const stripEl = col.querySelector(".strip");
  if (stripEl && shown(stripEl)) {
    const strip = stripEl.getBoundingClientRect();
    for (const day of stripEl.querySelectorAll(".day")) {
      const mark = day.querySelector(".mark");
      const letter = day.querySelector(".wd");
      const m = mark.getBoundingClientRect();
      const dot = getComputedStyle(mark, "::after");
      out.days.push({
        // The mockup calls the neutral state "none".
        state: [...day.classList].filter((name) => name !== "day").map((name) => (name === "none" ? "neutral" : name)).sort().join("+"),
        letter: letter.textContent,
        left: round(m.left - strip.left),
        top: round(m.top - strip.top),
        width: round(m.width),
        height: round(m.height),
        letterTop: round(letter.getBoundingClientRect().top - strip.top),
        mark: css(mark),
        dot: dot.content === "none" ? null : [dot.width, dot.height, dot.backgroundColor],
        letterStyle: css(letter),
      });
    }
  }
  return out;
}

const measureApp = (page) => page.evaluate(measureColumn, { column: "#state-finish", parts: APP_PARTS });

// The mockup, opened once, in the same Chrome.
const mockupUrl = pathToFileURL(fileURLToPath(new URL("../../../design/mockups/daily-challenge.html", import.meta.url))).href;
const mockupContext = await browser.newContext({ viewport: { width: 1400, height: 900 } });
const mockup = await mockupContext.newPage();
await mockup.goto(mockupUrl);
const measureMockup = (frame) => mockup.evaluate(measureColumn, { column: `#${frame} .finish`, parts: MOCK_PARTS });

const near = (a, b) => Math.abs(a - b) <= 0.6;

/**
 * Every difference between the app's finish screen and a frame of the
 * mockup, as lines of text. Positions are relative to the column.
 *
 * Not compared, on purpose (as for Home):
 * - the status line's text, and so its width (the fixtures have other word
 *   counts): on web its centre is compared instead;
 * - on a phone, left edges and widths: the mockup's phone frame has a 1px
 *   border inside its 375px, so its column is 341px wide, not 343px.
 */
function differences(app, mock, { web }) {
  const out = [];
  const roles = (m) => m.parts.map((p) => p.role).join(" ");
  if (roles(app) !== roles(mock)) {
    out.push(`parts: app [${roles(app)}], mockup [${roles(mock)}]`);
    return out;
  }
  app.parts.forEach((a, i) => {
    const m = mock.parts[i];
    const isKey = a.role.startsWith("key-");
    // The status line is as wide as its text, and the text is not the same.
    const isStatus = a.role === "status";
    for (const side of web && !isKey && !isStatus ? ["top", "height", "left", "width"] : isKey ? ["top", "height", "left"] : ["top", "height"]) {
      if (!near(a[side], m[side])) out.push(`${a.role}.${side}: app ${a[side]}, mockup ${m[side]}`);
    }
    if (web && isStatus && !near(a.left + a.width / 2, m.left + m.width / 2)) {
      out.push(`status centre: app ${a.left + a.width / 2}, mockup ${m.left + m.width / 2}`);
    }
    const isBox = BOXES.includes(a.role);
    if (!isStatus && !isBox && a.text !== m.text) out.push(`${a.role} text: app "${a.text}", mockup "${m.text}"`);
    for (const prop of isBox ? BOX_STYLE : [...TEXT_STYLE, ...BOX_STYLE]) {
      if (a.style[prop] !== m.style[prop]) out.push(`${a.role} ${prop}: app ${a.style[prop]}, mockup ${m.style[prop]}`);
    }
  });
  if (app.days.length !== mock.days.length) out.push(`day marks: app ${app.days.length}, mockup ${mock.days.length}`);
  app.days.forEach((a, i) => {
    const m = mock.days[i];
    if (!m) return;
    for (const key of ["state", "letter"]) {
      if (a[key] !== m[key]) out.push(`day ${i + 1} ${key}: app ${a[key]}, mockup ${m[key]}`);
    }
    for (const key of ["left", "top", "width", "height", "letterTop"]) {
      if (!near(a[key], m[key])) out.push(`day ${i + 1} ${key}: app ${a[key]}, mockup ${m[key]}`);
    }
    for (const key of ["mark", "dot", "letterStyle"]) {
      if (!same(a[key], m[key])) out.push(`day ${i + 1} ${key}: app ${JSON.stringify(a[key])}, mockup ${JSON.stringify(m[key])}`);
    }
  });
  return out;
}

/**
 * The rules of design/daily-challenge.md ("The finish screen") that hold in
 * every state and at every size, as lines of text for each one that is
 * broken: the column's width and place, the spacing, the sizes.
 */
async function layoutFaults(page, { web }) {
  const m = await measureApp(page);
  const view = await page.evaluate(() => {
    const stage = document.querySelector(".stage");
    const box = stage.getBoundingClientRect();
    const first = { scrollTop: stage.scrollTop, scrollHeight: stage.scrollHeight, clientHeight: stage.clientHeight };
    const column = document.getElementById("state-finish");
    stage.scrollTop = stage.scrollHeight; // as far down as it goes
    const reach = column.getBoundingClientRect().bottom;
    stage.scrollTop = 0;
    return {
      ...first,
      top: box.top,
      bottom: box.bottom,
      width: window.innerWidth,
      height: window.innerHeight,
      pageWidth: document.documentElement.scrollWidth,
      endScrolledDown: reach,
    };
  });
  const faults = [];
  const expect = (what, pass, detail) => {
    if (!pass) faults.push(`${what}: ${detail}`);
  };
  const part = (role) => m.parts.find((p) => p.role === role);
  const bottom = (p) => p.top + p.height;
  const gap = (from, to, px) => {
    const a = part(from);
    const b = part(to);
    if (!a || !b) return expect(`${from} → ${to}`, false, `${a ? to : from} is not shown`);
    expect(`${from} → ${to} is ${px}px`, near(b.top - bottom(a), px), `${Math.round((b.top - bottom(a)) * 100) / 100}px`);
  };

  const column = web ? 360 : view.width - 32;
  expect(`the column is ${column}px wide`, near(m.width, column), `${m.width}px`);
  expect("the column is centered", near(m.left, (view.width - m.width) / 2), `left edge at ${m.left}px`);
  expect("nothing is wider than the screen", view.pageWidth <= view.width, `${view.pageWidth}px`);

  // Vertical place: centered when it fits, else from the top and scrolling.
  const room = view.bottom - view.top - 32; // the stage without its padding
  const tall = m.bottom - m.top;
  if (tall <= room) {
    expect("the column is centered in the stage", near(m.top - view.top, view.bottom - m.bottom), `${m.top - view.top}px above, ${view.bottom - m.bottom}px below`);
    expect("nothing scrolls", view.scrollHeight <= view.clientHeight, `${view.scrollHeight}px in ${view.clientHeight}px`);
  } else {
    expect("a column taller than the screen starts at the top", near(m.top - view.top, 16), `${m.top - view.top}px`);
    expect("and its end can be scrolled to", view.endScrolledDown <= view.height, `its bottom edge stays at ${view.endScrolledDown}px of ${view.height}px`);
  }

  // Spacing, top to bottom.
  gap("title", "count", 24);
  gap("label", "strip", 16);
  gap("strip", "message", 16);
  if (part("warn")) gap("message", "warn", 12);
  gap(part("warn") ? "warn" : "message", "done", 24);
  gap("done", "group", 32);
  gap("group", "status", 4);
  gap("status", "cards", 12);
  let last = "cards";
  if (web) {
    gap(last, "keys", 8);
    last = "keys";
  } else {
    expect("no shortcut is printed on a phone", !m.parts.some((p) => p.role.startsWith("key")), m.parts.filter((p) => p.role.startsWith("key")).map((p) => p.role).join(" "));
  }
  if (part("caption")) gap(last, "caption", 8);

  // Sizes.
  const doneButton = part("done");
  expect("Done is 48px high and as wide as the column", near(doneButton.height, 48) && near(doneButton.width, m.width), `${doneButton.width}x${doneButton.height}`);
  const [cards, choices, listen] = ["cards", "choices", "listen"].map(part);
  expect("the three Practice buttons are equally wide", near(cards.width, choices.width) && near(choices.width, listen.width), `${cards.width}, ${choices.width}, ${listen.width}`);
  expect("with 12px between them", near(choices.left - (cards.left + cards.width), 12) && near(listen.left - (choices.left + choices.width), 12), `${choices.left - (cards.left + cards.width)}px, ${listen.left - (choices.left + choices.width)}px`);
  expect("and fill the column", near(cards.left, 0) && near(listen.left + listen.width, m.width), `${cards.left}px to ${listen.left + listen.width}px`);
  expect("each 48px high", [cards, choices, listen].every((p) => near(p.height, 48)), [cards, choices, listen].map((p) => p.height).join(", "));
  expect("the strip is 7 marks of 24px with 16px between them", m.days.length === 7 && m.days.every((d, i) => near(d.width, 24) && near(d.height, 24) && near(d.left, i * 40)), m.days.map((d) => `${d.left}:${d.width}x${d.height}`).join(" "));
  expect(`the streak count is set in ${web ? 64 : 44}px`, part("count").style.fontSize === `${web ? 64 : 44}px`, part("count").style.fontSize);

  if (web) {
    const keys = ["key-enter", "key-f", "key-c", "key-l"];
    const printed = keys.map((role) => part(role)?.text ?? "(none)").join(" ");
    expect("the shortcuts are printed", printed === "enter F C L", printed);
    expect("in the Caption style (uppercase)", keys.every((role) => part(role)?.style.textTransform === "uppercase"), keys.map((role) => part(role)?.style.textTransform).join(" "));
    const enter = part("key-enter");
    const inset = enter.left - doneButton.left;
    expect("\"ENTER\" is inside Done, at its left edge", inset > 0 && inset <= 24 && enter.top >= doneButton.top && bottom(enter) <= bottom(doneButton), `${inset}px in, ${enter.top}px to ${bottom(enter)}px in ${doneButton.top}px to ${bottom(doneButton)}px`);
  }
  return faults;
}

/** The layout checks of one state at one size: the rules, and the mockup's
 *  frame when it has one for this state. */
async function looksRight(page, label, { web, frame = null }) {
  const faults = await layoutFaults(page, { web });
  check(`${label}: the layout rules of daily-challenge.md hold`, faults.length === 0, faults.join("; "));
  if (!frame) return;
  if (!(await mockup.$(`#${frame}`))) {
    check(`${label}: the mockup has the frame #${frame}`, false);
    return;
  }
  const diff = differences(await measureApp(page), await measureMockup(frame), { web });
  check(`${label}: same places, sizes, marks and type as the mockup's #${frame}`, diff.length === 0, diff.join("; "));
}

/** What every finish state shows, whatever the streak. */
function alwaysThere(shown, { choices = true, notSaved = false } = {}) {
  check(`the title: "${TITLE}"`, shown.title === TITLE, shown.title);
  check(`the message: "${MESSAGE}"`, shown.message === MESSAGE, shown.message);
  check("the label \"day streak\" and seven days", shown.label === "day streak" && shown.letters.split(" ").length === 7, `${shown.label}, ${shown.letters}`);
  check("Done, then the group \"Keep practicing\" with Cards, Choices and Listen", same(shown.buttons, ["Done", "Cards", "Choices", "Listen"]) && shown.group === "Keep practicing", `${JSON.stringify(shown.buttons)}, ${shown.group}`);
  check("Done is the only solid button", same(shown.solid, ["finish-done"]), JSON.stringify(shown.solid));
  check("no ✕, no mute switch, no progress row, nothing of the session", shown.session.length === 0, shown.session.join(" "));
  if (choices) {
    check("every button can be pressed, and there is no caption", same(shown.enabled, shown.buttons) && shown.caption === null, `${JSON.stringify(shown.enabled)}, ${shown.caption}`);
  } else {
    check(`Choices is disabled, with its caption "${CAPTION}"`, same(shown.enabled, ["Done", "Cards", "Listen"]) && shown.caption === CAPTION, `${JSON.stringify(shown.enabled)}, ${shown.caption}`);
  }
  if (notSaved) {
    check(`the line "${NOT_SAVED}" and the banner show`, shown.warn === NOT_SAVED && shown.banner === true, `${shown.warn}, banner ${shown.banner}`);
  } else {
    check("no \"not saved\" line and no banner", shown.warn === null && shown.banner === false, `${shown.warn}, banner ${shown.banner}`);
  }
}

// ========================================================= the streak moment

for (const [size, viewport, beforeFrame, afterFrame] of [
  ["375x667", PHONE, "f-before-m", "f-after-m"],
  ["web 1024x768", WEB, null, "f-after-w"],
]) {
  const web = viewport === WEB;
  await run(`The streak moment — the streak continues (4 → 5), ${size}`, async (open) => {
    const sheet = weekSheet();
    const { page, context, errors } = await play(open, { sheet, viewport });
    const step = await toLastStep(page, sheet);
    note(`the last word is ${step.format === "cards" ? "a card, revealed" : "a question, answered"}: one input is missing`);
    await watch(page);
    await stopClock(context, page);
    await complete(page, step);
    const waited = await finishOpens(context, page);
    check("the last answer opens the finish screen", (await screen(page)) === "finish", await screen(page));
    if (waited > 0) note(`the screen opened ${waited - 10} to ${waited} ms after the last answer; the times below are counted from there, 10 ms uncertain`);

    // ---- the first 400 ms: the before state
    let shown = await finish(page);
    alwaysThere(shown);
    check("it opens in the before state: 4, today's mark open", shown.count === "4" && shown.marks === `${WEEK_MARKS} open+today` && !shown.fading, `${shown.count}, ${shown.marks}`);
    check("the days are T F S S M T W", shown.letters === "T F S S M T W", shown.letters);
    check("read out as the streak before: 4 days, today not finished yet", shown.sentence === `4 day streak. ${WEEK_SENTENCE}, today not finished yet.`, shown.sentence);
    check("the status line: \"10 due · 12 words\"", shown.status === "10 due · 12 words", shown.status);
    await looksRight(page, `${size}, before`, { web, frame: beforeFrame });
    await sleep(FADE + 100); // the fade is CSS: real time, and it starts with the browser's next frame
    const opening = await fades(page);
    const opened = (await drawn(page)).screen;
    check("the screen opens with a fade: an opacity animation of 150 ms, and no other", same(opening, ["animation finish-open on state-finish"]) && opened.duration === "0.15s" && opened.opacity === "1", `${opening.join(", ")}; ${JSON.stringify(opened)}`);

    await context.clock.runFor(STEP_AT - 20);
    shown = await finish(page);
    check("at 380 ms: still 4 and the open mark, nothing has changed", shown.count === "4" && shown.marks.endsWith("open+today") && !shown.fading && (await frames(page)).length === 1, `${shown.count}, ${shown.marks}, fading ${shown.fading}, ${(await frames(page)).length} frames`);

    // ---- the step
    await context.clock.runFor(20);
    shown = await finish(page);
    let style = await drawn(page);
    check("at 400 ms the step begins: the count and today's mark start to fade out, still 4 and open", shown.fading && shown.count === "4" && shown.marks.endsWith("open+today"), `fading ${shown.fading}, ${shown.count}, ${shown.marks}`);
    check("both with an opacity transition of 150 ms", [style.count, style.today].every((s) => s.property === "opacity" && s.duration === "0.15s"), JSON.stringify([style.count, style.today]));
    check("nothing else on the screen has a transition", style.others.every((s) => s.duration === "0s"), JSON.stringify(style.others.filter((s) => s.duration !== "0s")));
    await sleep(FADE + 100); // the fade itself is CSS: real time
    style = await drawn(page);
    check("faded out: the count and today's mark are at opacity 0, everything else at 1", style.count.opacity === "0" && style.today.opacity === "0" && style.others.every((s) => s.opacity === "1") && style.screen.opacity === "1", JSON.stringify({ count: style.count.opacity, today: style.today.opacity, screen: style.screen.opacity }));
    const out = await fades(page);
    check("the two fades started together, and no other", same([...out].sort(), ["transition opacity on mark", "transition opacity on streak-count"]), out.join(", "));

    await context.clock.runFor(FADE - 20);
    shown = await finish(page);
    check("at 530 ms: still faded out, still 4", shown.fading && shown.count === "4", `fading ${shown.fading}, ${shown.count}`);
    await context.clock.runFor(20);
    shown = await finish(page);
    check("at 550 ms, in one step: the count is 5 and today's mark is solid", shown.count === "5" && shown.marks === `${WEEK_MARKS} done+today` && !shown.fading, `${shown.count}, ${shown.marks}, fading ${shown.fading}`);
    check("read out as the streak now: 5 days, today done", shown.sentence === `5 day streak. ${WEEK_SENTENCE}, today done.`, shown.sentence);
    await sleep(FADE + 100);
    style = await drawn(page);
    check("and both fade back in: everything is at opacity 1", style.count.opacity === "1" && style.today.opacity === "1" && style.others.every((s) => s.opacity === "1"), JSON.stringify({ count: style.count.opacity, today: style.today.opacity }));

    // ---- nothing else moved, and nothing follows
    await context.clock.runFor(5000);
    const seen = await frames(page);
    check("the screen changed three times in all: opened, began to fade, changed", seen.length === 3, `${seen.length} frames`);
    const [first, fading, last] = seen;
    check("the count and the mark changed in the same step: no frame has only one of them", seen.every((f) => (f.count === "4" && f.today === "day open today") || (f.count === "5" && f.today === "day done today")), JSON.stringify(seen.map((f) => [f.count, f.today])));
    check("the fade changed nothing but the fade", Boolean(fading) && same({ ...fading, fading: false }, first), JSON.stringify(fading));
    check("apart from the count and the mark the screen reads the same before and after", Boolean(last) && last.text === first.text.replace("4 DAY STREAK", "5 DAY STREAK") && last.text !== first.text, `${first.text} → ${last?.text}`);
    alwaysThere(await finish(page));
    await looksRight(page, `${size}, after`, { web, frame: afterFrame });

    // ---- the day is saved
    await context.clock.resume();
    const saved = await until(() => same(lastActivityRow(sheet), [TODAY, "2", "2", "1"]), { what: "the finished day in the sheet" }).then(() => true, () => false);
    check("the sheet's Activity row for today: goal 2, correct 2, done 1", saved, JSON.stringify(lastActivityRow(sheet)));
    await quiet(errors);
  });
}

await run("The streak moment — other sizes: web after a resize, and a screen too short for the column", async (open) => {
  const sheet = weekSheet();
  const { page, errors } = await playToFinish(open, { sheet });
  await stepOver(page, 5);
  await page.setViewportSize(WEB);
  await looksRight(page, "web 1024x768", { web: true, frame: "f-after-w" });
  await page.setViewportSize(SHORT);
  await looksRight(page, "375x420", { web: false });
  check("at 375x420 the column is taller than the screen", await page.evaluate(() => document.querySelector(".stage").scrollHeight > document.querySelector(".stage").clientHeight));
  await quiet(errors);
});

await run("The streak moment — in real time", async (open) => {
  const sheet = weekSheet();
  const { page, context, errors } = await play(open, { sheet });
  const step = await toLastStep(page, sheet);
  await watch(page);
  const from = Date.now();
  await complete(page, step);
  await onFinish(page);
  await stepOver(page, 5);
  const took = Date.now() - from;
  const seen = await frames(page);
  check("the screen opens with 4 and the open mark, then shows 5 and the solid mark", seen.length === 3 && seen[0].count === "4" && seen[0].today === "day open today" && seen.at(-1).count === "5" && seen.at(-1).today === "day done today", JSON.stringify(seen.map((f) => [f.count, f.today, f.fading])));
  check("about 550 ms after the last answer (400 ms, then the fade out)", took >= STEP_AT + FADE - 20 && took < 1500, `${took} ms`);
  await sleep(FADE + 100);
  const style = await drawn(page);
  check("and ends fully visible", style.screen.opacity === "1" && style.count.opacity === "1" && style.today.opacity === "1", JSON.stringify(style.screen));
  await sleep(2000);
  check("the step does not play again: nothing changes in the next two seconds", (await frames(page)).length === 3, `${(await frames(page)).length} frames`);
  await page.keyboard.press("Enter");
  await onHome(page);
  const before = await home(page);
  check("Done: Home shows 5 and the solid mark at once", before.count === "5" && before.marks === `${WEEK_MARKS} done+today`, `${before.count}, ${before.marks}`);
  await context.clock.runFor(2000);
  check("and nothing plays on Home", same(await home(page), before));
  await quiet(errors);
});

// ============================================================= finish states

await run("First finished challenge (0 → 1)", async (open) => {
  const sheet = createSheet({ words: vocabulary(), settings: GOAL_2 });
  const { page, context, errors } = await play(open, { sheet });
  const step = await toLastStep(page, sheet);
  await stopClock(context, page);
  await complete(page, step);
  await finishOpens(context, page);
  let shown = await finish(page);
  check("before: 0, six neutral days, today's mark open", shown.count === "0" && shown.marks === "neutral neutral neutral neutral neutral neutral open+today", `${shown.count}, ${shown.marks}`);
  await context.clock.runFor(STEP_AT + FADE + 10);
  shown = await finish(page);
  check("after: 1, the earlier days still neutral, today's mark solid", shown.count === "1" && shown.marks === "neutral neutral neutral neutral neutral neutral done+today", `${shown.count}, ${shown.marks}`);
  check("read out: \"1 day streak. Last 7 days: today done.\"", shown.sentence === "1 day streak. Last 7 days: today done.", shown.sentence);
  alwaysThere(shown); // the same message as on every other day
  await looksRight(page, "375x667", { web: false, frame: "f-first-m" });
  await context.clock.resume();
  await page.setViewportSize(WEB);
  await looksRight(page, "web 1024x768", { web: true });
  await quiet(errors);
});

await run("First after a lost streak (0 → 1)", async (open) => {
  // Thursday to Sunday done, Monday and Tuesday missed.
  const sheet = createSheet({ words: vocabulary(), settings: GOAL_2, activity: activity(...["2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"].map((date) => finished(date))) });
  const { page, context, errors } = await play(open, { sheet });
  const step = await toLastStep(page, sheet);
  await stopClock(context, page);
  await complete(page, step);
  await finishOpens(context, page);
  let shown = await finish(page);
  check("before: 0, the missed days in the strip, today's mark open", shown.count === "0" && shown.marks === "done done done done missed missed open+today", `${shown.count}, ${shown.marks}`);
  await context.clock.runFor(STEP_AT + FADE + 10);
  shown = await finish(page);
  check("after: 1, the earlier days done and missed as before, today's mark solid", shown.count === "1" && shown.marks === "done done done done missed missed done+today", `${shown.count}, ${shown.marks}`);
  check("read out with the missed days", shown.sentence === "1 day streak. Last 7 days: Thursday done, Friday done, Saturday done, Sunday done, Monday missed, Tuesday missed, today done.", shown.sentence);
  alwaysThere(shown);
  await looksRight(page, "375x667", { web: false });
  await context.clock.resume();
  await quiet(errors);
});

await run("Reduced motion (emulated)", async (open) => {
  const sheet = weekSheet();
  const { page, context, errors } = await play(open, { sheet });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const step = await toLastStep(page, sheet);
  await watch(page);
  await stopClock(context, page);
  await complete(page, step);
  await finishOpens(context, page);
  const shown = await finish(page);
  check("the screen opens in the after state: 5, today's mark solid", shown.count === "5" && shown.marks === `${WEEK_MARKS} done+today` && !shown.fading, `${shown.count}, ${shown.marks}`);
  check("read out as the streak now", shown.sentence === `5 day streak. ${WEEK_SENTENCE}, today done.`, shown.sentence);
  alwaysThere(shown);
  const style = await drawn(page);
  check("with no fade on opening and no transition on the count and the mark", style.screen.animation === "none" && style.screen.opacity === "1" && style.count.duration === "0s" && style.today.duration === "0s", JSON.stringify({ screen: style.screen, count: style.count, today: style.today }));
  await context.clock.runFor(5000);
  await sleep(FADE + 100);
  check("nothing changes afterwards: one frame, no fade started", (await frames(page)).length === 1 && (await fades(page)).length === 0, `${(await frames(page)).length} frames`);
  await looksRight(page, "375x667", { web: false, frame: "f-after-m" });
  await context.clock.resume();
  await quiet(errors);
});

// ====================================================== a sitting past midnight

await run("The day is yesterday — the clock crosses midnight during the sitting", async (open) => {
  const sheet = weekSheet();
  const { page, context, errors } = await play(open, { sheet, now: `${TODAY}T23:59:00` });
  await context.clock.fastForward(2 * 60 * 1000); // 00:01 on Thursday the 10th
  check("the clock is past midnight", (await page.evaluate(() => new Date().getDate())) === 10);
  const step = await toLastStep(page, sheet);
  await watch(page);
  await complete(page, step);
  await onFinish(page);
  await stepOver(page, 5);
  const shown = await finish(page);
  check("the strip ends on the day the sitting started: T F S S M T W", shown.letters === "T F S S M T W", shown.letters);
  const seen = await frames(page);
  check("that day's mark was open and fills, and the count goes from 4 to 5", seen[0]?.count === "4" && seen[0]?.today === "day open today" && shown.count === "5" && shown.marks === `${WEEK_MARKS} done+today`, `${JSON.stringify(seen.map((f) => [f.count, f.today]))} → ${shown.count}, ${shown.marks}`);
  alwaysThere(shown);
  const saved = await until(() => same(lastActivityRow(sheet), [TODAY, "2", "2", "1"]), { what: "the finished day in the sheet" }).then(() => true, () => false);
  check("the day that is done in the sheet is Wednesday the 9th; there is no row for the 10th", saved && !sheet.tabs.Activity.some((row) => row[0] === TOMORROW), JSON.stringify(sheet.tabs.Activity.slice(-2)));

  const from = sheet.requests.length;
  await page.keyboard.press("Enter");
  await onHome(page);
  const at = await home(page);
  check("Done shows Home for the real today: the strip ends on Thursday, F S S M T W T", at.letters === "F S S M T W T", at.letters);
  check("with yesterday done and today open, the streak still 5", at.count === "5" && at.marks === "missed done done done done done open+today", `${at.count}, ${at.marks}`);
  check("and a new challenge to start: \"2 words\"", same(at.button, ["Daily challenge", "2 words"]) && at.panel === null, JSON.stringify(at.button));
  check("the Practice status line of the finish screen was Home's, for the real today", shown.status === at.status, `finish "${shown.status}", Home "${at.status}"`);
  check("from memory: the sheet was not read", sheetReads(sheet, from).length === 0, JSON.stringify(sheetReads(sheet, from)));
  await quiet(errors);
});

// ================================================ leaving in the first 400 ms

await run("Done within the first 400 ms", async (open) => {
  const sheet = weekSheet();
  const { page, context, errors } = await play(open, { sheet, viewport: WEB });
  await page.evaluate(() => {
    window.__sameLoad = true;
  });
  const step = await toLastStep(page, sheet);
  await stopClock(context, page);
  await complete(page, step);
  await finishOpens(context, page);
  await context.clock.runFor(200);
  check("200 ms in: the before state, 4", (await finish(page)).count === "4");
  const from = sheet.requests.length;
  await page.keyboard.press("Enter");
  check("Enter leaves at once: Home", (await screen(page)) === "home", await screen(page));
  const at = await home(page);
  check("Home shows the day as done: 5, today's mark solid, the done panel", at.count === "5" && at.marks === `${WEEK_MARKS} done+today` && same(at.panel, DONE_PANEL) && at.button === null, JSON.stringify(at));
  check("from memory: no reload, no loading screen, the sheet is not read", (await page.evaluate(() => window.__sameLoad)) === true && sheetReads(sheet, from).length === 0, JSON.stringify(sheetReads(sheet, from)));

  // From here on, count every change to Home and to the screen that was left.
  await page.evaluate(() => {
    window.__changes = 0;
    const observer = new MutationObserver((records) => {
      window.__changes += records.length;
    });
    for (const id of ["state-home", "state-finish"]) {
      observer.observe(document.getElementById(id), { subtree: true, childList: true, attributes: true, characterData: true });
    }
  });
  await context.clock.runFor(5000); // the step would have come due
  await sleep(300);
  check("no late timer: nothing on Home or on the screen that was left changes in the next five seconds", (await page.evaluate(() => window.__changes)) === 0, `${await page.evaluate(() => window.__changes)} changes`);
  check("Home is as it was", same(await home(page), at));
  const behind = await page.evaluate(() => {
    const block = document.getElementById("finish-streak");
    return [block.querySelector(".streak-count").textContent, block.classList.contains("fading")];
  });
  check("the step never ran: the screen that was left still holds its before state", same(behind, ["4", false]), JSON.stringify(behind));
  await context.clock.resume();
  await quiet(errors);
});

await run("Leaving while the count and the mark fade out", async (open) => {
  const sheet = weekSheet();
  const { page, context, errors } = await play(open, { sheet });
  const step = await toLastStep(page, sheet);
  await stopClock(context, page);
  await complete(page, step);
  await finishOpens(context, page);
  await context.clock.runFor(STEP_AT + 50);
  check("450 ms in: the fade out is running", (await finish(page)).fading);
  await page.click("#finish-done");
  check("Done leaves at once: Home, with 5 and the solid mark", (await screen(page)) === "home" && (await home(page)).count === "5", await screen(page));
  const at = await home(page);
  await context.clock.runFor(5000);
  check("Home is not changed afterwards", same(await home(page), at));
  await context.clock.resume();
  await quiet(errors);
});

// ============================================================ writes failing

await run("Writes failing when finishing — the day is not saved yet", async (open) => {
  const sheet = weekSheet();
  const { page, context, errors } = await play(open, { sheet });
  await page.evaluate(() => {
    window.__sameLoad = true;
  });
  sheet.failWrites(503);
  const step = await toLastStep(page, sheet);
  await complete(page, step);
  await onFinish(page);
  await stepOver(page, 5);
  await page.waitForSelector("#finish-warn:not([hidden])", { timeout: 5000 }).catch(() => {});
  await page.waitForSelector("#banner:not([hidden])", { timeout: 5000 }).catch(() => {});
  let shown = await finish(page);
  check("the write of the finished day was sent and refused", activityWrites(sheet.refused).some((w) => same(w.values, [[TODAY, 2, 2, 1]])), JSON.stringify(activityWrites(sheet.refused)));
  check("the streak shows as earned: 5, today's mark solid", shown.count === "5" && shown.marks === `${WEEK_MARKS} done+today`, `${shown.count}, ${shown.marks}`);
  alwaysThere(shown, { notSaved: true }); // the line, the banner, and no button is blocked
  await looksRight(page, "375x667", { web: false, frame: "f-unsaved-m" });
  await page.setViewportSize(WEB);
  await looksRight(page, "web 1024x768", { web: true });
  await page.setViewportSize(PHONE);

  sheet.failWrites(false);
  await context.clock.runFor(RETRY_MS); // the queues' retry timers come due
  const saved = await until(() => same(lastActivityRow(sheet), [TODAY, "2", "2", "1"]), { what: "the finished day in the sheet" }).then(() => true, () => false);
  check("when writes work again the day is written: done 1", saved, JSON.stringify(lastActivityRow(sheet)));
  const gone = await page.waitForSelector("#finish-warn", { state: "hidden", timeout: 5000 }).then(() => true, () => false);
  check("and the line disappears", gone);
  const hidden = await page.waitForSelector("#banner", { state: "hidden", timeout: 5000 }).then(() => true, () => false);
  check("and the banner too, once the review is saved as well", hidden);
  shown = await finish(page);
  check("without a reload, on the same screen", (await page.evaluate(() => window.__sameLoad)) === true && shown.shown && shown.count === "5", await screen(page));
  alwaysThere(shown);
  await quiet(errors);
});

await run("Writes failing — the buttons work, and the screen stops following the save when it is left", async (open) => {
  const sheet = weekSheet();
  const { page, context, errors } = await play(open, { sheet });
  sheet.failWrites(503);
  const step = await toLastStep(page, sheet);
  await complete(page, step);
  await onFinish(page);
  await page.waitForSelector("#finish-warn:not([hidden])", { timeout: 5000 }).catch(() => {});
  check("the day is not saved: the line shows", (await finish(page)).warn === NOT_SAVED);

  await page.click("#finish-cards");
  await page.waitForSelector("#card:not([hidden])").catch(() => {});
  check("Cards starts a session all the same", (await screen(page)).endsWith(":front"), await screen(page));
  await page.click("#btn-close");
  await onHome(page);
  const at = await home(page);
  check("Home shows the streak as earned, with the banner: 5, the done panel", at.count === "5" && same(at.panel, DONE_PANEL) && at.banner === true, JSON.stringify(at));

  sheet.failWrites(false);
  await context.clock.runFor(RETRY_MS);
  await until(() => same(lastActivityRow(sheet), [TODAY, "2", "2", "1"]), { what: "the finished day in the sheet" }).catch(() => {});
  await page.waitForSelector("#banner", { state: "hidden", timeout: 5000 }).catch(() => {});
  check("the day is saved after all and the banner is gone", same(lastActivityRow(sheet), [TODAY, "2", "2", "1"]) && (await home(page)).banner === false, JSON.stringify(lastActivityRow(sheet)));
  check("the screen that was left did not follow it: its line is as it was left", (await page.evaluate(() => document.getElementById("finish-warn").hidden)) === false);
  await quiet(errors);
});

await run("Writes failing — a review is not saved, the day is: the banner without the line", async (open) => {
  const sheet = weekSheet();
  const { page, context, errors } = await play(open, { sheet });
  // Only the review stats fail; the Activity row goes through.
  await context.route(
    (url) => url.hostname === "sheets.googleapis.com" && decodeURIComponent(url.pathname).includes("/values/Words!G"),
    (route) =>
      route.request().method() === "PUT"
        ? route.fulfill({
            status: 503,
            headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" },
            contentType: "application/json",
            body: JSON.stringify({ error: { code: 503, message: "check: the review writes fail" } }),
          })
        : route.fallback(),
  );
  const step = await toLastStep(page, sheet);
  await complete(page, step);
  await onFinish(page);
  await page.waitForSelector("#banner:not([hidden])", { timeout: 5000 }).catch(() => {});
  await until(() => same(lastActivityRow(sheet), [TODAY, "2", "2", "1"]), { what: "the finished day in the sheet" }).catch(() => {});
  await sleep(300);
  const shown = await finish(page);
  check("the day is saved, a review is not: the banner shows", same(lastActivityRow(sheet), [TODAY, "2", "2", "1"]) && shown.banner === true, `${JSON.stringify(lastActivityRow(sheet))}, banner ${shown.banner}`);
  check("and the \"today is not saved\" line does not", shown.warn === null, shown.warn);
  await quiet(errors);
});

// ====================================================== Choices unavailable

await run("Choices unavailable (3 words)", async (open) => {
  // Three words, none due, a first streak day yesterday: the mockup's frame.
  const sheet = createSheet({ words: vocabulary(3, { due: TOMORROW }), activity: activity(finished("2026-12-08")) });
  const { page, errors } = await playToFinish(open, { sheet });
  await stepOver(page, 2);
  const shown = await finish(page);
  check("the streak is 2: yesterday and today", shown.count === "2" && shown.marks === "neutral neutral neutral neutral neutral done done+today", `${shown.count}, ${shown.marks}`);
  alwaysThere(shown, { choices: false });
  check("the Choices button is drawn disabled", await page.evaluate(() => { const b = document.getElementById("finish-choices"); return b.disabled && b.classList.contains("disabled") && !b.classList.contains("outline"); }));
  await looksRight(page, "375x667", { web: false, frame: "f-small-m" });

  await page.keyboard.press("c");
  await page.click("#finish-choices", { force: true }).catch(() => {});
  await sleep(200);
  check("C and a click on the disabled button do nothing: the finish screen stays", (await screen(page)) === "finish", await screen(page));
  // From Done on: where Tab starts from depends on what was clicked before.
  const order = [await page.evaluate(() => (document.getElementById("finish-done").focus(), document.activeElement?.id))];
  for (let i = 0; i < 2; i += 1) {
    await page.keyboard.press("Tab");
    order.push(await page.evaluate(() => document.activeElement?.id));
  }
  check("Tab goes from Done to Cards to Listen: the disabled button is skipped", same(order, ["finish-done", "finish-cards", "finish-listen"]), order.join(", "));
  await page.evaluate(() => document.activeElement.blur());

  await page.setViewportSize(WEB);
  await looksRight(page, "web 1024x768", { web: true });
  await page.keyboard.press("f");
  await page.waitForSelector("#card:not([hidden])").catch(() => {});
  check("the screen still works after that: F starts Cards", (await screen(page)).endsWith(":front") && (await page.isHidden("#options")), await screen(page));
  await page.click("#btn-close");
  await onHome(page);
  const at = await home(page);
  check("Home agrees: Choices unavailable there too, the same status line", at.choices === false && at.status === shown.status, `finish "${shown.status}", Home "${at.status}"`);
  await quiet(errors);
});

// ============================================================ the Practice row

await run("Practice from the row — Cards, to the end of the session", async (open) => {
  const sheet = createSheet({ words: vocabulary(4), settings: GOAL_2, activity: activity(...WEEK) });
  const { page, errors } = await playToFinish(open, { sheet });
  const shown = await finish(page);
  check("two of the four words are still due: \"2 due · 4 words\"", shown.status === "2 due · 4 words", shown.status);
  await until(() => activityWrites(sheet.writes).length === 2, { what: "the two writes of the day" }).catch(() => {});
  await sleep(600); // the challenge's writes are in, its last sound is over
  const writesBefore = sheet.writes.length;
  await take(page);

  await page.click("#finish-cards");
  await page.waitForSelector("#card:not([hidden])").catch(() => {});
  const first = await screen(page);
  const word = /^card\[(.*)\]:front$/.exec(first)?.[1];
  check("Cards opens a card's front, with the progress row and the counter 1 / 2", Boolean(word) && (await page.isVisible("#btn-close")) && (await page.textContent("#progress-count")) === "1 / 2" && (await page.isHidden("#options")), `${first} ${await page.textContent("#progress-count")}`);
  await sleep(700);
  const heard = sounds(await take(page));
  const clip = `w${NAMES.indexOf(word) + 1}`;
  check(`with sound, as from Home: the word is played as the card opens (${clip})`, heard[0] === clip, heard.join(", "));

  for (let i = 0; i < 2; i += 1) {
    await page.keyboard.press("Space");
    await page.waitForSelector("#grades:not([hidden])");
    await page.keyboard.press("2");
    await sleep(300);
  }
  await page.waitForFunction(() => window.__screen() === "done").catch(() => {});
  check("the Practice session ends on its own end screen: 2 reviewed · 2 knew · 0 didn't", (await screen(page)) === "done" && (await page.textContent("#done-stats")) === "2 reviewed · 2 knew · 0 didn't", `${await screen(page)} ${await page.textContent("#done-stats")}`);
  await page.click("#btn-done");
  await onHome(page);
  const at = await home(page);
  check("and its Done returns Home: the day done, the streak 5", at.count === "5" && same(at.panel, DONE_PANEL), JSON.stringify(at));
  check("Practice wrote two more reviews and nothing to Activity", sheet.writes.length === writesBefore + 2 && activityWrites(sheet.writes).length === 2, JSON.stringify(sheet.writes.map((w) => w.range)));
  await quiet(errors);
});

await run("Practice from the row — Choices and Listen", async (open) => {
  const first = await playToFinish(open, { sheet: weekSheet() });
  await first.page.click("#finish-choices");
  await first.page.waitForSelector("#options:not([hidden])").catch(() => {});
  check("Choices opens a question with four options", (await screen(first.page)).startsWith("card[") && (await first.page.locator("#options .opt").count()) === 4 && (await first.page.isVisible("#options")), await screen(first.page));
  await first.page.keyboard.press("1");
  await first.page.waitForSelector("#btn-next:not([hidden])").catch(() => {});
  check("and it takes an answer", await first.page.isVisible("#btn-next"));
  await first.page.click("#btn-close");
  check("its ✕ returns Home", (await screen(first.page)) === "home", await screen(first.page));
  await quiet(first.errors);

  const second = await playToFinish(open, { sheet: weekSheet() });
  await second.page.click("#finish-listen");
  check("Listen opens", (await screen(second.page)) === "listen", await screen(second.page));
  await second.page.click("#listen-close");
  check("and its ✕ returns Home, the day done", (await screen(second.page)) === "home" && same((await home(second.page)).panel, DONE_PANEL), await screen(second.page));
  await quiet(second.errors);
});

// ================================================================ the keyboard

for (const [key, what, arrived] of [
  ["Enter", "Done: Home, the day done", async (page) => (await screen(page)) === "home" && same((await home(page)).panel, DONE_PANEL)],
  ["Space", "Done: Home, the day done", async (page) => (await screen(page)) === "home" && same((await home(page)).panel, DONE_PANEL)],
  ["f", "Cards: a card's front, with no options", async (page) => (await screen(page)).endsWith(":front") && (await page.isHidden("#options")) && (await page.isVisible("#hint"))],
  ["Shift+F", "Cards too", async (page) => (await screen(page)).endsWith(":front") && (await page.isHidden("#options"))],
  ["c", "Choices: a question with four options", async (page) => (await screen(page)).startsWith("card[") && (await page.isVisible("#options"))],
  ["l", "Listen", async (page) => (await screen(page)) === "listen"],
]) {
  await run(`Keyboard — ${key === "f" || key === "c" || key === "l" ? key.toUpperCase() : key}`, async (open) => {
    const { page, errors } = await playToFinish(open, { sheet: weekSheet(), viewport: WEB });
    for (const combination of ["Control+f", "Alt+l", "Meta+c", "x", "i", "1", "2", "Escape"]) await page.keyboard.press(combination);
    await sleep(150);
    check("keys with Ctrl, Alt or Cmd, and other keys (X, I, 1, 2, Esc), do nothing", (await screen(page)) === "finish", await screen(page));
    await page.keyboard.press(key);
    await sleep(350);
    check(`${key} is ${what}`, await arrived(page), await screen(page));
    await quiet(errors);
  });
}

await run("Keyboard — a focused button activates natively, once", async (open) => {
  const first = await playToFinish(open, { sheet: weekSheet(), viewport: WEB });
  const order = [];
  for (let i = 0; i < 4; i += 1) {
    await first.page.keyboard.press("Tab");
    order.push(await first.page.evaluate(() => document.activeElement?.id));
  }
  check("Tab goes: Done, Cards, Choices, Listen", same(order, ["finish-done", "finish-cards", "finish-choices", "finish-listen"]), order.join(", "));
  await first.page.focus("#finish-cards");
  await first.page.keyboard.press("Enter");
  await first.page.waitForSelector("#card:not([hidden])").catch(() => {});
  check("Enter on the focused Cards button starts Cards — not Done as well", (await screen(first.page)).endsWith(":front") && (await first.page.isHidden("#options")), await screen(first.page));
  await quiet(first.errors);

  const second = await playToFinish(open, { sheet: weekSheet(), viewport: WEB });
  await second.page.focus("#finish-listen");
  await second.page.keyboard.press("Space");
  check("Space on the focused Listen button opens Listen — not Done as well", (await screen(second.page)) === "listen", await screen(second.page));
  await quiet(second.errors);

  const third = await playToFinish(open, { sheet: weekSheet(), viewport: WEB });
  await third.page.focus("#finish-done");
  await third.page.keyboard.press("Enter");
  check("Enter on the focused Done button returns Home", (await screen(third.page)) === "home", await screen(third.page));
  await quiet(third.errors);
});

await run("Keyboard — the key of the last answer, held, does not leave the screen", async (open) => {
  // Reviewed words are questions: the last input is Next, which is Enter.
  const sheet = createSheet({ words: vocabulary(12, { due: TODAY }), settings: GOAL_2, activity: activity(...WEEK) });
  const { page, errors } = await play(open, { sheet, viewport: WEB });
  const step = await toLastStep(page, sheet);
  check("the last word is a question, answered: Next is the missing input", step.format === "choices", step.format);
  await page.keyboard.down("Enter"); // Next
  await onFinish(page);
  for (let i = 0; i < 5; i += 1) await page.keyboard.down("Enter"); // the key repeats while it is held
  await sleep(200);
  check("Enter held down after Next: the finish screen stays", (await screen(page)) === "finish", await screen(page));
  await page.keyboard.up("Enter");
  await stepOver(page, 5);
  check("and shows 5 and the solid mark", (await finish(page)).marks === `${WEEK_MARKS} done+today`);
  await page.keyboard.press("Enter");
  check("a new press of Enter is Done", (await screen(page)) === "home", await screen(page));
  await quiet(errors);
});

await run("Keyboard — after a last answer given with the mouse", async (open) => {
  const { page, errors } = await playToFinish(open, { sheet: weekSheet(), viewport: WEB }, { mouse: true });
  check("the last answer was a click, and the finish screen is on show", (await screen(page)) === "finish", await screen(page));
  await page.keyboard.press("Enter");
  check("Enter is Done: the clicked button, now hidden, does not swallow it", (await screen(page)) === "home", await screen(page));
  await quiet(errors);
});

// ============================================================ accessible names

await run("Accessible names", async (open) => {
  const { page, errors } = await playToFinish(open, { sheet: weekSheet() });
  await stepOver(page, 5);
  const sentence = `5 day streak. ${WEEK_SENTENCE}, today done.`;
  check(`the streak block is one image named "${sentence}"`, (await page.getByRole("img", { name: sentence, exact: true }).count()) === 1);
  const names = await page.getByRole("button").evaluateAll((buttons) => buttons.filter((b) => b.getClientRects().length > 0).map((b) => b.getAttribute("aria-label") ?? b.innerText.trim()));
  check("the buttons, in order: Done, Cards, Choices, Listen", same(names, ["Done", "Cards", "Choices", "Listen"]), JSON.stringify(names));
  const phoneTree = await page.locator("#state-finish").ariaSnapshot();
  await quiet(errors);

  // Web prints the shortcuts; they are for the eye only.
  const web = await playToFinish(open, { sheet: weekSheet(), viewport: WEB });
  await stepOver(web.page, 5);
  const printed = await web.page.evaluate(() =>
    [...document.querySelectorAll("#state-finish .key, #state-finish .keys3 span")].filter((el) => el.getClientRects().length > 0).map((el) => el.innerText.trim()),
  );
  check("on web the shortcuts are printed: ENTER, F, C, L", same(printed, ["ENTER", "F", "C", "L"]), JSON.stringify(printed));
  check("the Done button is still named \"Done\"", (await web.page.getByRole("button", { name: "Done", exact: true }).count()) === 1);
  const webTree = await web.page.locator("#state-finish").ariaSnapshot();
  check("and are not read aloud: the accessibility tree is the one of the phone, where none is printed", webTree === phoneTree && phoneTree.includes("Keep practicing"), `web:\n${webTree}\nphone:\n${phoneTree}`);
  await quiet(web.errors);
});

await mockupContext.close();
await browser.close();
await server.close();
done();
