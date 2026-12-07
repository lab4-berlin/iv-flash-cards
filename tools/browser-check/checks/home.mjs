// Home with the streak and the Daily challenge button (issue #108): every
// Home state, produced through the stubbed sheet's `Activity`, `Settings`
// and `Words` rows, at 375x667, 375x550 and a web width; the first paint;
// Home coming to the front; the day data per spreadsheet; a token that has
// run out (bug #119); the keyboard and the accessible names.
//
//   node checks/home.mjs          HEADED=1 for a real Chrome window
//
// The layout is compared with design/mockups/home.html: the mockup is
// opened in the same Chrome and measured with the same code as the app.
//
// One thing here is not the real thing and is said so in the output:
// Chrome under the driver never reports a tab as hidden, so "Home comes to
// the front" is the check dispatching `visibilitychange` / `pageshow`.
//
// What the challenge does once it has started is in checks/challenge.mjs
// (issue #109).
//
// Exits non-zero when a check fails.

import { pathToFileURL, fileURLToPath } from "node:url";
import {
  serve,
  launch,
  createSheet,
  openApp,
  words,
  wordRow,
  screen,
  until,
  sleep,
  checklist,
  WORDS_HEADER,
  SETTINGS_HEADER,
  ACTIVITY_HEADER,
} from "../harness.mjs";

// A Wednesday, like the mockup: its strip reads T F S S M T W.
const TODAY = "2026-12-09";
const NOW = `${TODAY}T10:00:00`;
const TWO_HOURS = 2 * 60 * 60 * 1000;
const RETRY_MS = 30_000; // site/js/queue.js: retry timer while writes are pending

const PHONE = { width: 375, height: 667 };
const SHORT = { width: 375, height: 550 };
const WEB = { width: 1024, height: 768 };

const MESSAGE = "Finish the daily challenge every day to build a streak. Practice doesn't count.";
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
const started = (date, correct, goal = 10) => [date, goal, correct, ""];

// The week of the mockup: Thursday done, Friday missed, Saturday to Tuesday
// done. A streak of 4 while today is open, 5 once today is done.
const WEEK = ["2026-12-03", "2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08"].map((date) => finished(date));
const WEEK_SENTENCE = "Last 7 days: Thursday done, Friday missed, Saturday done, Sunday done, Monday done, Tuesday done";

const NAMES = ["la casa", "el perro", "el sol", "la mesa", "la luna", "el gato", "el libro", "la flor", "el mar", "la calle", "el pan", "la nube"];

/** A `Words` tab of `count` words; without `spec` they are new (and due). */
const vocabulary = (count = 12, spec = {}) => words(NAMES.slice(0, count).map((word) => ({ word, ...spec })));

/** The keys of the day data on the device, for one spreadsheet (#108, 5). */
const mirrorKey = (id) => `iv-flash-cards.activity-last.${id}`;
const pendingKey = (id) => `iv-flash-cards.pending-activity.${id}`;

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

/** What Home says, read from the page. */
function home(page) {
  return page.evaluate(() => {
    const $ = (id) => document.getElementById(id);
    const shown = (el) => Boolean(el) && el.getClientRects().length > 0;
    const text = (el) => (shown(el) ? el.innerText.replace(/\s+/g, " ").trim() : null);
    const lines = (el) => (shown(el) ? [text(el.querySelector(".challenge-name")), text(el.querySelector(".challenge-sub"))] : null);
    const days = [...document.querySelectorAll("#home-streak .day")];
    return {
      streak: shown($("home-streak")),
      count: text(document.querySelector("#home-streak .streak-count")),
      label: text(document.querySelector("#home-streak .streak-label")),
      marks: days.map((day) => [...day.classList].filter((name) => name !== "day").sort().join("+")).join(" "),
      letters: days.map((day) => day.querySelector(".wd").textContent).join(" "),
      sentence: $("home-streak").getAttribute("aria-label"),
      message: text($("home-first")),
      button: lines($("btn-challenge")),
      name: shown($("btn-challenge")) ? $("btn-challenge").getAttribute("aria-label") : null,
      panel: lines($("challenge-done")),
      status: text($("home-status")),
      choices: !$("btn-choices").disabled,
      caption: text($("choices-caption")),
      solid: [...document.querySelectorAll("#state-home .solid")].filter(shown).map((el) => el.id),
      banner: shown($("banner")),
    };
  });
}

const onHome = (page) => page.waitForFunction(() => window.__screen() === "home");

/** Start the app again on this device and wait for Home. */
async function restart(page) {
  await page.reload();
  await onHome(page);
}

/**
 * "Home comes to the front." Chrome under the driver keeps every tab
 * visible, so the check sends the two events the app listens to itself.
 */
const toFront = (page) => page.evaluate(() => void document.dispatchEvent(new Event("visibilitychange")));
const pageShow = (page) => page.evaluate(() => void window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));

const requestsTo = (sheet, target, from = 0) => sheet.requests.slice(from).filter((r) => r.method === "GET" && r.target === target).length;
const activityWrites = (sheet) => [...sheet.writes, ...sheet.refused].filter((w) => (w.range ?? "").startsWith("Activity!"));

// ================================================== measuring: app and mockup

// The parts of the Home column, top to bottom: [role, selector in the
// mockup, selector in the app]. Of several matches the visible one counts.
const PARTS = [
  ["title", ".title", ".home-title"],
  ["count", ".streak .num", ".streak-count"],
  ["label", ".streak .lbl", ".streak-label"],
  ["strip", ".strip", ".strip"],
  ["message", ".streak-msg", "#home-first"],
  ["challenge", ".challenge", "#btn-challenge, #challenge-done"],
  ["line1", ".challenge .name", ".challenge .challenge-name"],
  ["line2", ".challenge .sub", ".challenge .challenge-sub"],
  ["key-enter", ".challenge .key", ".challenge .key"],
  ["group", ".group-label", ".group-label"],
  ["status", ".status", "#home-status"],
  ["cards", ".row3 > :nth-child(1)", ".row3 > :nth-child(1)"],
  ["choices", ".row3 > :nth-child(2)", ".row3 > :nth-child(2)"],
  ["listen", ".row3 > :nth-child(3)", ".row3 > :nth-child(3)"],
  ["keys", ".keys3", ".keys3"],
  ["key-f", ".keys3 > :nth-child(1)", ".keys3 > :nth-child(1)"],
  ["key-c", ".keys3 > :nth-child(2)", ".keys3 > :nth-child(2)"],
  ["key-l", ".keys3 > :nth-child(3)", ".keys3 > :nth-child(3)"],
  ["caption", ".btn-cap", "#choices-caption"],
  ["import", ".import", "#btn-import"],
  ["key-import", ".import .key", "#btn-import .key"],
];
const MOCK_PARTS = PARTS.map(([role, selector]) => [role, selector]);
const APP_PARTS = PARTS.map(([role, , selector]) => [role, selector]);

// Boxes whose own font is not what the learner reads: only their fill and
// border are compared with the mockup.
const BOXES = ["challenge", "strip", "keys"];
const TEXT_STYLE = ["fontSize", "fontWeight", "fontStyle", "lineHeight", "letterSpacing", "textTransform", "color"];
const BOX_STYLE = ["backgroundColor", "borderTopWidth", "borderTopStyle", "borderTopColor"];

/** Runs in the page (the app or the mockup): where every part of the Home
 *  column `column` is, relative to the column, and how it is drawn. */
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

const measureApp = (page) => page.evaluate(measureColumn, { column: "#state-home", parts: APP_PARTS });

// The mockup, opened once, in the same Chrome.
const mockupUrl = pathToFileURL(fileURLToPath(new URL("../../../design/mockups/home.html", import.meta.url))).href;
const mockupContext = await browser.newContext({ viewport: { width: 1400, height: 900 } });
const mockup = await mockupContext.newPage();
await mockup.goto(mockupUrl);
const measureMockup = (frame) => mockup.evaluate(measureColumn, { column: `#${frame} .home`, parts: MOCK_PARTS });

const near = (a, b) => Math.abs(a - b) <= 0.6;

/**
 * Every difference between the app's Home and a frame of the mockup, as
 * lines of text. Positions are relative to the column.
 *
 * Not compared, on purpose:
 * - the status line's text, and so its width (the fixtures have other word
 *   counts): on web its centre is compared instead;
 * - on a phone, left edges and widths: the mockup's phone frame has a 1px
 *   border inside its 375px, so its column is 341px wide, not 343px;
 * - the letter case of the printed shortcuts: the mockup prints "enter" as
 *   typed, the app prints shortcuts in the Caption style (uppercase), as
 *   design-system.md says and as Home did before.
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
    if (a.role !== "status" && !isBox && a.text !== m.text) out.push(`${a.role} text: app "${a.text}", mockup "${m.text}"`);
    const props = isBox ? BOX_STYLE : [...TEXT_STYLE, ...BOX_STYLE];
    for (const prop of props) {
      if (isKey && prop === "textTransform") continue;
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
 * The rules of design/home-screen.md that hold in every state and at every
 * size, as lines of text for each one that is broken: the column's width
 * and place, the spacing, the sizes, the challenge control in view.
 */
async function layoutFaults(page, { web }) {
  const m = await measureApp(page);
  const view = await page.evaluate(() => {
    const stage = document.querySelector(".stage");
    const box = stage.getBoundingClientRect();
    const first = { scrollTop: stage.scrollTop, scrollHeight: stage.scrollHeight, clientHeight: stage.clientHeight };
    stage.scrollTop = stage.scrollHeight; // as far down as it goes
    const reach = document.getElementById("btn-import").getBoundingClientRect().bottom;
    stage.scrollTop = 0;
    return {
      ...first,
      top: box.top,
      bottom: box.bottom,
      width: window.innerWidth,
      height: window.innerHeight,
      pageWidth: document.documentElement.scrollWidth,
      importBottomScrolledDown: reach,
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
    expect("and Import can be scrolled to", view.importBottomScrolledDown <= view.height, `its bottom edge stays at ${view.importBottomScrolledDown}px of ${view.height}px`);
  }

  // The challenge control: 72px, the column's width, in view without scrolling.
  const challenge = part("challenge");
  expect("the challenge control is 72px high", near(challenge.height, 72), `${challenge.height}px`);
  expect("and as wide as the column", near(challenge.width, m.width), `${challenge.width}px`);
  expect("and fully in view without scrolling", view.scrollTop === 0 && m.top + challenge.top >= 0 && m.top + bottom(challenge) <= view.height, `${m.top + challenge.top}px to ${m.top + bottom(challenge)}px of ${view.height}px`);

  // Spacing, top to bottom.
  gap("title", "count", 24);
  gap("label", "strip", 16);
  if (part("message")) gap("strip", "message", 12);
  gap(part("message") ? "message" : "strip", "challenge", 24);
  gap("challenge", "group", 32);
  gap("group", "status", 4);
  gap("status", "cards", 12);
  let last = "cards";
  if (web) {
    gap(last, "keys", 8);
    last = "keys";
  } else {
    expect("no shortcut is printed on a phone", !m.parts.some((p) => p.role.startsWith("key")), m.parts.filter((p) => p.role.startsWith("key")).map((p) => p.role).join(" "));
  }
  if (part("caption")) {
    gap(last, "caption", 8);
    last = "caption";
  }
  gap(last, "import", 24);

  // Sizes.
  const [cards, choices, listen] = ["cards", "choices", "listen"].map(part);
  expect("the three Practice buttons are equally wide", near(cards.width, choices.width) && near(choices.width, listen.width), `${cards.width}, ${choices.width}, ${listen.width}`);
  expect("with 12px between them", near(choices.left - (cards.left + cards.width), 12) && near(listen.left - (choices.left + choices.width), 12), `${choices.left - (cards.left + cards.width)}px, ${listen.left - (choices.left + choices.width)}px`);
  expect("and fill the column", near(cards.left, 0) && near(listen.left + listen.width, m.width), `${cards.left}px to ${listen.left + listen.width}px`);
  expect("each 48px high", [cards, choices, listen].every((p) => near(p.height, 48)), [cards, choices, listen].map((p) => p.height).join(", "));
  const imp = part("import");
  expect("Import is 48px high and as wide as the column", near(imp.height, 48) && near(imp.width, m.width), `${imp.width}x${imp.height}`);
  expect("the strip is 7 marks of 24px with 16px between them", m.days.length === 7 && m.days.every((d, i) => near(d.width, 24) && near(d.height, 24) && near(d.left, i * 40)), m.days.map((d) => `${d.left}:${d.width}x${d.height}`).join(" "));
  expect(`the streak count is set in ${web ? 64 : 44}px`, part("count").style.fontSize === `${web ? 64 : 44}px`, part("count").style.fontSize);

  if (web) {
    const keys = ["key-enter", "key-f", "key-c", "key-l", "key-import"].filter((role) => role !== "key-enter" || challenge.text.startsWith("Daily"));
    const printed = keys.map((role) => part(role)?.text ?? "(none)").join(" ");
    expect("the shortcuts are printed", printed === (keys.length === 5 ? "enter F C L I" : "F C L I"), printed);
    expect("in the Caption style (uppercase)", keys.every((role) => part(role)?.style.textTransform === "uppercase"), keys.map((role) => part(role)?.style.textTransform).join(" "));
  }
  return faults;
}

// ============================================================== Home's states

const SENTENCE_OPEN = `${WEEK_SENTENCE}, today not finished yet.`;

const STATES = [
  {
    name: "Not started",
    mock: "home-not-started",
    sheet: () => createSheet({ words: vocabulary(), activity: activity(...WEEK) }),
    expect: {
      count: "4",
      marks: "done missed done done done done open+today",
      sentence: `4 day streak. ${SENTENCE_OPEN}`,
      message: null,
      button: ["Daily challenge", "10 words"],
      name: "Daily challenge, 10 words",
      panel: null,
      status: "12 due · 12 words",
      choices: true,
    },
  },
  {
    name: "In progress (today's row: correct 4, goal 10)",
    mock: "home-in-progress",
    sheet: () => createSheet({ words: vocabulary(), activity: activity(...WEEK, started(TODAY, 4)) }),
    expect: {
      count: "4",
      marks: "done missed done done done done open+today",
      sentence: `4 day streak. ${SENTENCE_OPEN}`,
      message: null,
      button: ["Daily challenge", "Continue · 4 / 10"],
      name: "Daily challenge, continue, 4 of 10 done",
      panel: null,
      status: "12 due · 12 words",
      choices: true,
    },
  },
  {
    name: "Done today",
    mock: "home-done",
    sheet: () => createSheet({ words: vocabulary(), activity: activity(...WEEK, finished(TODAY)) }),
    expect: {
      count: "5",
      marks: "done missed done done done done done+today",
      sentence: `5 day streak. ${WEEK_SENTENCE}, today done.`,
      message: null,
      button: null,
      name: null,
      panel: ["✓ Daily challenge", "Done for today"],
      status: "12 due · 12 words",
      choices: true,
    },
  },
  {
    name: "First time (no done row; yesterday's challenge was started, not finished)",
    mock: "home-first",
    // Started but never finished: the day stays neutral, the message stays.
    sheet: () => createSheet({ words: vocabulary(), activity: activity(started("2026-12-08", 7)) }),
    expect: {
      count: "0",
      marks: "neutral neutral neutral neutral neutral neutral open+today",
      sentence: "0 day streak. Last 7 days: today not finished yet.",
      message: MESSAGE,
      button: ["Daily challenge", "10 words"],
      name: "Daily challenge, 10 words",
      panel: null,
      status: "12 due · 12 words",
      choices: true,
    },
  },
  {
    name: "Streak lost (yesterday not done)",
    mock: "home-lost",
    sheet: () => createSheet({ words: vocabulary(), activity: activity(...["2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"].map((date) => finished(date))) }),
    expect: {
      count: "0",
      marks: "done done done done missed missed open+today",
      sentence: "0 day streak. Last 7 days: Thursday done, Friday done, Saturday done, Sunday done, Monday missed, Tuesday missed, today not finished yet.",
      message: null,
      button: ["Daily challenge", "10 words"],
      name: "Daily challenge, 10 words",
      panel: null,
      status: "12 due · 12 words",
      choices: true,
    },
  },
  {
    name: "First week (the first challenge was finished on Monday)",
    mock: "home-first-week",
    sheet: () => createSheet({ words: vocabulary(), activity: activity(finished("2026-12-07"), finished("2026-12-08")) }),
    expect: {
      count: "2",
      marks: "neutral neutral neutral neutral done done open+today",
      sentence: "2 day streak. Last 7 days: Monday done, Tuesday done, today not finished yet.",
      message: null,
      button: ["Daily challenge", "10 words"],
      name: "Daily challenge, 10 words",
      panel: null,
      status: "12 due · 12 words",
      choices: true,
    },
  },
  {
    name: "Nothing due",
    mock: "home-nothing-due",
    sheet: () => createSheet({ words: vocabulary(12, { due: "2026-12-10" }), activity: activity(...WEEK) }),
    expect: {
      count: "4",
      marks: "done missed done done done done open+today",
      sentence: `4 day streak. ${SENTENCE_OPEN}`,
      message: null,
      button: ["Daily challenge", "10 words"],
      name: "Daily challenge, 10 words",
      panel: null,
      status: "Nothing due · next 12 tomorrow",
      choices: true,
    },
  },
  {
    name: "Choices unavailable (3 words: fewer than 4, and fewer than the goal)",
    mock: "home-small",
    sheet: () => createSheet({ words: vocabulary(3, { due: "2026-12-10" }), activity: activity(finished("2026-12-08")) }),
    expect: {
      count: "1",
      marks: "neutral neutral neutral neutral neutral done open+today",
      sentence: "1 day streak. Last 7 days: Tuesday done, today not finished yet.",
      message: null,
      button: ["Daily challenge", "3 words"],
      name: "Daily challenge, 3 words",
      panel: null,
      status: "Nothing due · next 3 tomorrow",
      choices: false,
      caption: CAPTION,
    },
  },
  {
    name: "Fewer words than the goal (6 words, goal 10)",
    sheet: () => createSheet({ words: vocabulary(6), activity: activity(...WEEK) }),
    expect: {
      count: "4",
      marks: "done missed done done done done open+today",
      sentence: `4 day streak. ${SENTENCE_OPEN}`,
      message: null,
      button: ["Daily challenge", "6 words"],
      name: "Daily challenge, 6 words",
      panel: null,
      status: "6 due · 6 words",
      choices: true,
    },
  },
  {
    name: "One word, first time, Choices unavailable: the tallest Home",
    sheet: () => createSheet({ words: vocabulary(1) }),
    expect: {
      count: "0",
      marks: "neutral neutral neutral neutral neutral neutral open+today",
      sentence: "0 day streak. Last 7 days: today not finished yet.",
      message: MESSAGE,
      button: ["Daily challenge", "1 word"],
      name: "Daily challenge, 1 word",
      panel: null,
      status: "1 due · 1 word",
      choices: false,
      caption: CAPTION,
    },
  },
  {
    name: "daily_goal set to 3",
    sheet: () => createSheet({ words: vocabulary(), settings: settings(["daily_goal", "3"]), activity: activity(...WEEK) }),
    expect: { count: "4", button: ["Daily challenge", "3 words"], name: "Daily challenge, 3 words", status: "12 due · 12 words" },
  },
  {
    name: "daily_goal set to abc",
    sheet: () => createSheet({ words: vocabulary(), settings: settings(["daily_goal", "abc"]), activity: activity(...WEEK) }),
    expect: { count: "4", button: ["Daily challenge", "10 words"], name: "Daily challenge, 10 words" },
  },
  {
    name: "daily_goal removed (no such row)",
    sheet: () => createSheet({ words: vocabulary(), settings: settings(), activity: activity(...WEEK) }),
    expect: { count: "4", button: ["Daily challenge", "10 words"], name: "Daily challenge, 10 words" },
  },
  {
    name: "daily_goal 3, but today's row was started with a goal of 10",
    sheet: () => createSheet({ words: vocabulary(), settings: settings(["daily_goal", "3"]), activity: activity(...WEEK, started(TODAY, 4)) }),
    expect: { count: "4", button: ["Daily challenge", "Continue · 4 / 10"], name: "Daily challenge, continue, 4 of 10 done" },
  },
];

for (const state of STATES) {
  await run(`Home — ${state.name}`, async (open) => {
    const sheet = state.sheet();
    const { page, errors } = await open({ sheet });
    check("the app reaches Home", (await screen(page)) === "home", await screen(page));

    const shown = await home(page);
    const expected = { streak: true, label: "DAY STREAK", letters: "T F S S M T W", caption: null, solid: state.expect.panel ? [] : ["btn-challenge"], banner: false, ...state.expect };
    for (const [key, value] of Object.entries(expected)) {
      check(`${key}: ${JSON.stringify(value)}`, same(shown[key], value), JSON.stringify(shown[key]));
    }
    check("starting wrote nothing to the sheet", sheet.writes.length === 0, JSON.stringify(sheet.writes));

    for (const [label, viewport, frame] of [
      ["375x667", PHONE, state.mock && `${state.mock}-m`],
      ["375x550", SHORT, null],
      ["web 1024x768", WEB, state.mock && `${state.mock}-w`],
    ]) {
      const web = viewport === WEB;
      await page.setViewportSize(viewport);
      const faults = await layoutFaults(page, { web });
      check(`${label}: the layout rules of home-screen.md hold`, faults.length === 0, faults.join("; "));
      const drawn = frame && (await mockup.$(`#${frame}`)) ? frame : null;
      if (drawn) {
        const diff = differences(await measureApp(page), await measureMockup(drawn), { web });
        check(`${label}: same places, sizes, marks and type as the mockup's #${drawn}`, diff.length === 0, diff.join("; "));
      }
    }
    await quiet(errors);
  });
}

await run("Home — the empty sheet", async (open) => {
  // A finished day in the history must not bring a streak block either.
  const sheet = createSheet({ words: [WORDS_HEADER], activity: activity(...WEEK, finished(TODAY)) });
  const { page, errors } = await open({ sheet });
  check("the existing empty state is shown", (await screen(page)) === "empty", await screen(page));
  const text = await page.innerText("#state-empty");
  check("unchanged: No words yet, Import words, Open sheet", ["No words yet", "Import words", "Open sheet"].every((part) => text.includes(part)), text);
  const shown = await home(page);
  check("no streak block, no challenge", shown.streak === false && shown.button === null && shown.panel === null, JSON.stringify(shown));
  await quiet(errors);
});

// ============================================================ the first paint

await run("First paint — Home never shows a streak that then changes", async (open) => {
  const sheet = createSheet({ words: vocabulary(), activity: activity(...WEEK, finished(TODAY)) });
  const { page, context, errors } = await open({ sheet });

  // From the next start on: note what Home shows every time it changes
  // while it is the visible screen, and hold one read until it is released.
  await context.addInitScript(() => {
    window.__frames = [];
    const note = () => {
      const homeEl = document.getElementById("state-home");
      if (!homeEl || homeEl.hidden) return;
      const frame = homeEl.innerText.replace(/\s+/g, " ").trim() + " | " + [...homeEl.querySelectorAll(".day")].map((day) => [...day.classList].sort().join(" ")).join(",");
      if (window.__frames.at(-1) !== frame) window.__frames.push(frame);
    };
    new MutationObserver(note).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  });
  let held = null; // the range whose read is held
  let release = () => {};
  await context.route(
    (url) => url.hostname === "sheets.googleapis.com",
    async (route) => {
      const range = decodeURIComponent(new URL(route.request().url()).pathname.split("/values/")[1] ?? "");
      if (route.request().method() === "GET" && range === held) {
        await new Promise((resolve) => {
          release = resolve;
        });
      }
      await route.fallback();
    },
  );

  for (const [range, other] of [["Activity!A2:D", "Words!A2:P"], ["Words!A2:P", "Activity!A2:D"]]) {
    held = range;
    const from = sheet.requests.length;
    await page.reload();
    await until(() => requestsTo(sheet, other, from) >= 1, { what: `the read of ${other}` });
    await sleep(400);
    const waiting = { screen: await screen(page), frames: await page.evaluate(() => window.__frames.length) };
    check(`while the read of ${range} is held (${other} is answered) the loading screen stays and Home has shown nothing`, waiting.screen === "loading" && waiting.frames === 0, JSON.stringify(waiting));
    held = null;
    release();
    await onHome(page);
    await sleep(400);
    const frames = await page.evaluate(() => window.__frames);
    check("then Home is painted once, and nothing on it changes afterwards", frames.length === 1, `${frames.length} different frames: ${frames.join(" || ")}`);
    check("with the streak of 5 and the day done", (frames[0] ?? "").includes("5 DAY STREAK") && (frames[0] ?? "").includes("Done for today") && (frames[0] ?? "").endsWith("day done today"), frames[0]);
  }
  await quiet(errors);
});

// ====================================================== coming to the front

await run("Coming to the front — a challenge finished on another device, a new goal", async (open) => {
  const sheet = createSheet({ words: vocabulary(), activity: activity(...WEEK) });
  const { page, errors } = await open({ sheet });
  note("Chrome under the driver never hides a tab: the check dispatches visibilitychange / pageshow itself");
  await page.evaluate(() => {
    window.__sameLoad = true;
  });
  let shown = await home(page);
  check("Home starts as not started: streak 4, \"10 words\"", shown.count === "4" && same(shown.button, ["Daily challenge", "10 words"]), JSON.stringify(shown));

  // Another device answers four words.
  let from = sheet.requests.length;
  sheet.tabs.Activity.push([TODAY, "10", "4", ""]);
  await toFront(page);
  await page.waitForFunction(() => document.querySelector("#btn-challenge .challenge-sub").textContent.startsWith("Continue"));
  shown = await home(page);
  check("visibilitychange: Home reads \"Continue · 4 / 10\"", same(shown.button, ["Daily challenge", "Continue · 4 / 10"]) && shown.name === "Daily challenge, continue, 4 of 10 done", JSON.stringify(shown.button));
  check("by one read of Activity and one of Settings", requestsTo(sheet, "Activity!A2:D", from) === 1 && requestsTo(sheet, "Settings!A2:B", from) === 1, JSON.stringify(sheet.requests.slice(from)));
  check("the words are not read again", requestsTo(sheet, "Words!A2:P", from) === 0);

  // The other device finishes the day.
  sheet.tabs.Activity.at(-1)[2] = "10";
  sheet.tabs.Activity.at(-1)[3] = "1";
  await pageShow(page);
  await page.waitForSelector("#challenge-done:not([hidden])");
  shown = await home(page);
  check("pageshow: Home shows \"done today\" — the panel, streak 5, today's mark filled", same(shown.panel, ["✓ Daily challenge", "Done for today"]) && shown.button === null && shown.count === "5" && shown.marks.endsWith("done+today"), JSON.stringify(shown));
  check("with no reload", (await page.evaluate(() => window.__sameLoad)) === true);
  check("and nothing was written", sheet.writes.length === 0, JSON.stringify(sheet.writes));
  await quiet(errors);
});

await run("Coming to the front — daily_goal changed in the sheet", async (open) => {
  const sheet = createSheet({ words: vocabulary(), activity: activity(...WEEK) });
  const { page, errors } = await open({ sheet });
  sheet.tabs.Settings.push(["daily_goal", "3"]);
  await toFront(page);
  await page.waitForFunction(() => document.querySelector("#btn-challenge .challenge-sub").textContent === "3 words");
  check("the button shows the new size on return: \"3 words\"", (await home(page)).name === "Daily challenge, 3 words");
  sheet.tabs.Settings.at(-1)[1] = "7";
  await toFront(page);
  await page.waitForFunction(() => document.querySelector("#btn-challenge .challenge-sub").textContent === "7 words");
  check("and again: \"7 words\"", (await home(page)).name === "Daily challenge, 7 words");
  sheet.tabs.Settings.pop();
  await toFront(page);
  await page.waitForFunction(() => document.querySelector("#btn-challenge .challenge-sub").textContent === "10 words");
  check("the row removed: back to \"10 words\"", (await home(page)).name === "Daily challenge, 10 words");
  await quiet(errors);
});

await run("Coming to the front — the clock moved past midnight, with no network", async (open) => {
  const sheet = createSheet({ words: vocabulary(), activity: activity(...WEEK, finished(TODAY)) });
  const { page, context, errors } = await open({ sheet, now: `${TODAY}T23:59:50` });
  let shown = await home(page);
  check("before midnight: done today, streak 5", shown.count === "5" && shown.panel !== null, JSON.stringify(shown));

  await context.setOffline(true); // what follows cannot come from the sheet
  await context.clock.fastForward(20_000);
  const from = sheet.requests.length;
  // Read in the same task as the event: before any answer could arrive.
  const at = await page.evaluate(() => {
    document.dispatchEvent(new Event("visibilitychange"));
    const classes = (selector) => [...document.querySelector(selector).classList].sort().join(" ");
    return {
      count: document.querySelector("#home-streak .streak-count").textContent,
      letters: [...document.querySelectorAll("#home-streak .wd")].map((el) => el.textContent).join(" "),
      last: classes("#home-streak .day:last-child"),
      before: classes("#home-streak .day:nth-child(6)"),
      button: document.getElementById("btn-challenge").hidden ? null : document.querySelector("#btn-challenge .challenge-sub").textContent,
      panel: !document.getElementById("challenge-done").hidden,
    };
  });
  check(
    "Home shows the new day at once: streak still 5, yesterday done, today open, \"10 words\"",
    at.count === "5" && at.letters === "F S S M T W T" && at.last === "day open today" && at.before === "day done" && at.button === "10 words" && at.panel === false,
    JSON.stringify(at),
  );
  await until(() => sheet.requests.length > from, { what: "the read that follows" });
  await sleep(300);
  check("the read that follows fails (offline)", sheet.requests.slice(from).every((r) => r.status === "offline"), JSON.stringify(sheet.requests.slice(from)));
  shown = await home(page);
  check("silently: Home stays, with what it showed", (await screen(page)) === "home" && shown.count === "5" && same(shown.button, ["Daily challenge", "10 words"]) && shown.banner === false, JSON.stringify(shown));

  await context.setOffline(false);
  const again = sheet.requests.length;
  await toFront(page);
  await until(() => requestsTo(sheet, "Activity!A2:D", again) === 1 && requestsTo(sheet, "Settings!A2:B", again) === 1, { what: "the next coming to the front to read again" });
  check("the next coming to the front reads again", true);
  await quiet(errors);
});

await run("Coming to the front — one read at a time, and only while Home is the visible screen", async (open) => {
  const sheet = createSheet({ words: vocabulary(), activity: activity(...WEEK) });
  const { page, errors } = await open({ sheet });
  let from = sheet.requests.length;
  await page.evaluate(() => {
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await sleep(500);
  check("three events at once: Activity and Settings are read once each", requestsTo(sheet, "Activity!A2:D", from) === 1 && requestsTo(sheet, "Settings!A2:B", from) === 1, JSON.stringify(sheet.requests.slice(from)));

  await page.click("#btn-cards");
  await page.waitForSelector("#card:not([hidden])");
  from = sheet.requests.length;
  sheet.tabs.Activity.push(finished(TODAY));
  await toFront(page);
  await pageShow(page);
  await sleep(400);
  check("in a session: nothing is read and the card stays", requestsTo(sheet, "Activity!A2:D", from) === 0 && requestsTo(sheet, "Settings!A2:B", from) === 0 && (await screen(page)).startsWith("card["), `${await screen(page)} ${JSON.stringify(sheet.requests.slice(from))}`);
  await page.click("#btn-close");
  await sleep(300);
  const shown = await home(page);
  check("✕ returns Home from memory: no read, still not started", (await screen(page)) === "home" && requestsTo(sheet, "Activity!A2:D", from) === 0 && same(shown.button, ["Daily challenge", "10 words"]), JSON.stringify(shown.button));
  await quiet(errors);
});

await run("Coming to the front — a session started while the read is on its way", async (open) => {
  const sheet = createSheet({ words: vocabulary(), activity: activity(...WEEK) });
  const { page, context, errors } = await open({ sheet });
  let hold = true;
  let release = () => {};
  await context.route(
    (url) => url.hostname === "sheets.googleapis.com" && decodeURIComponent(url.pathname).endsWith("/values/Activity!A2:D"),
    async (route) => {
      if (hold) {
        await new Promise((resolve) => {
          release = resolve;
        });
      }
      await route.fallback();
    },
  );
  sheet.tabs.Activity.push(finished(TODAY));
  const from = sheet.requests.length;
  await toFront(page);
  await until(() => requestsTo(sheet, "Settings!A2:B", from) === 1, { what: "the read of Settings" });
  await page.keyboard.press("f");
  await page.waitForSelector("#card:not([hidden])");
  const card = await screen(page);
  hold = false;
  release();
  await until(() => requestsTo(sheet, "Activity!A2:D", from) === 1, { what: "the held read of Activity" });
  await sleep(400);
  check("the answer arrives during a Cards session: the card stays", (await screen(page)) === card && card.startsWith("card["), `${card} → ${await screen(page)}`);
  await page.click("#btn-close");
  await onHome(page);
  const shown = await home(page);
  check("✕ returns Home with what was read: done today, streak 5, and no further read", shown.panel !== null && shown.count === "5" && requestsTo(sheet, "Activity!A2:D", from) === 1, JSON.stringify(shown));
  await quiet(errors);
});

await run("Coming to the front — the read of Activity fails, Settings is answered", async (open) => {
  const sheet = createSheet({ words: vocabulary(), activity: activity(...WEEK) });
  const { page, context, errors } = await open({ sheet });
  let fail = true;
  await context.route(
    (url) => url.hostname === "sheets.googleapis.com" && decodeURIComponent(url.pathname).endsWith("/values/Activity!A2:D"),
    (route) =>
      fail
        ? route.fulfill({
            status: 503,
            headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" },
            contentType: "application/json",
            body: JSON.stringify({ error: { code: 503, message: "check: this read fails" } }),
          })
        : route.fallback(),
  );
  sheet.tabs.Settings.push(["daily_goal", "3"]);
  let from = sheet.requests.length;
  await toFront(page);
  await until(() => requestsTo(sheet, "Settings!A2:B", from) === 1, { what: "the read of Settings" });
  await sleep(500);
  let shown = await home(page);
  check("a failure changes nothing: still \"10 words\", streak 4, no banner, Home stays", (await screen(page)) === "home" && same(shown.button, ["Daily challenge", "10 words"]) && shown.count === "4" && shown.banner === false, JSON.stringify(shown));

  fail = false;
  from = sheet.requests.length;
  await toFront(page);
  await page.waitForFunction(() => document.querySelector("#btn-challenge .challenge-sub").textContent === "3 words");
  shown = await home(page);
  check("the next coming to the front reads again and takes the goal: \"3 words\"", same(shown.button, ["Daily challenge", "3 words"]), JSON.stringify(shown.button));
  await quiet(errors);
});

// ======================================= the day data belongs to one sheet

const TODAY_ENTRY = { date: TODAY, goal: 10, correct: 4, done: false };

/** Put a mirror and a pending entry for today under the keys of `id`. */
const putDayData = (page, id) =>
  page.evaluate(
    ({ mirror, pending, entry }) => {
      localStorage.setItem(mirror, JSON.stringify(entry));
      localStorage.setItem(pending, JSON.stringify([entry]));
    },
    { mirror: mirrorKey(id), pending: pendingKey(id), entry: TODAY_ENTRY },
  );
const dayData = (page, id) =>
  page.evaluate(({ mirror, pending }) => [localStorage.getItem(mirror), localStorage.getItem(pending)], { mirror: mirrorKey(id), pending: pendingKey(id) });

await run("Per spreadsheet — a mirror and a pending entry under this sheet's keys", async (open) => {
  const sheet = createSheet({ words: vocabulary(), activity: activity(...WEEK) });
  const { page, errors } = await open({ sheet });
  check("before: not started", same((await home(page)).button, ["Daily challenge", "10 words"]));
  await putDayData(page, sheet.id);
  await restart(page);
  const shown = await home(page);
  check("Home reads \"Continue · 4 / 10\"", same(shown.button, ["Daily challenge", "Continue · 4 / 10"]), JSON.stringify(shown.button));
  await until(() => activityWrites(sheet).length >= 1, { what: "the day to be written" }).catch(() => {});
  await sleep(300);
  check("the row reaches the sheet: one append of today, 10, 4", same(sheet.writes.map((w) => [w.method, w.range, w.values]), [["POST", "Activity!A2:D", [[TODAY, 10, 4, ""]]]]), JSON.stringify(sheet.writes));
  check("the Activity tab ends with that row", same(sheet.tabs.Activity.at(-1), [TODAY, "10", "4", ""]) && sheet.tabs.Activity.length === WEEK.length + 2, JSON.stringify(sheet.tabs.Activity));
  const [, pending] = await dayData(page, sheet.id);
  check("no pending entry is left and the banner is hidden", pending === null && (await home(page)).banner === false, pending);
  await quiet(errors);
});

await run("Per spreadsheet — the same two entries under another spreadsheet's keys", async (open) => {
  const sheet = createSheet({ words: vocabulary(), activity: activity(...WEEK) });
  const { page, errors } = await open({ sheet });
  await putDayData(page, "another-sheet");
  const before = await dayData(page, "another-sheet");
  await restart(page);
  await sleep(600); // anything a start might send
  const shown = await home(page);
  check("Home shows the challenge as not started", same(shown.button, ["Daily challenge", "10 words"]) && shown.count === "4", JSON.stringify(shown.button));
  check("nothing is written to Activity, and no write was refused", sheet.writes.length === 0 && sheet.refused.length === 0 && sheet.tabs.Activity.length === WEEK.length + 1, JSON.stringify([...sheet.writes, ...sheet.refused]));
  check("the banner is hidden", shown.banner === false);
  check("both entries are still in localStorage, untouched", same(await dayData(page, "another-sheet"), before) && before.every((value) => value !== null), JSON.stringify(await dayData(page, "another-sheet")));
  const own = await dayData(page, sheet.id);
  check("and nothing was put under this sheet's keys", same(own, [null, null]), JSON.stringify(own));
  await quiet(errors);
});

// ============================================================ writes failing

await run("Writes failing — the banner shows and Home still renders", async (open) => {
  const sheet = createSheet({ words: vocabulary(), activity: activity(...WEEK) });
  const { page, context, errors } = await open({ sheet });
  // A day this device has and the sheet does not: the start writes it.
  await page.evaluate(({ key, entry }) => localStorage.setItem(key, JSON.stringify(entry)), { key: mirrorKey(sheet.id), entry: TODAY_ENTRY });
  sheet.failWrites(503);
  await restart(page);
  const banner = await page.waitForSelector("#banner:not([hidden])", { timeout: 5000 }).then(() => true, () => false);
  check("the sync banner shows", banner);
  let shown = await home(page);
  check("Home renders, with the progress as the learner earned it: \"Continue · 4 / 10\", streak 4", (await screen(page)) === "home" && same(shown.button, ["Daily challenge", "Continue · 4 / 10"]) && shown.count === "4", JSON.stringify(shown));
  check("the write of the day was sent and refused", sheet.refused.length >= 1 && sheet.refused.every((w) => w.range === "Activity!A2:D") && sheet.writes.length === 0, JSON.stringify(sheet.refused));
  const faults = await layoutFaults(page, { web: false });
  check("the layout rules hold under the banner", faults.length === 0, faults.join("; "));
  check("the Practice end screen would count no unsaved review", (await page.evaluate(() => localStorage.getItem("iv-flash-cards.pending-writes"))) === null);

  sheet.failWrites(false);
  await context.clock.runFor(RETRY_MS); // the queue's retry timer comes due
  await until(() => sheet.writes.length >= 1, { what: "the pending day to be sent again" }).catch(() => {});
  check("when writes work again the day is written", same(sheet.tabs.Activity.at(-1), [TODAY, "10", "4", ""]), JSON.stringify(sheet.tabs.Activity.at(-1)));
  const hidden = await page.waitForSelector("#banner", { state: "hidden", timeout: 5000 }).then(() => true, () => false);
  check("and the banner disappears", hidden);
  shown = await home(page);
  check("Home is unchanged", same(shown.button, ["Daily challenge", "Continue · 4 / 10"]), JSON.stringify(shown.button));
  await quiet(errors);
});

await run("Writes failing — a review and a day pending together", async (open) => {
  const sheet = createSheet({ words: vocabulary(), activity: activity(...WEEK) });
  const { page, context, errors } = await open({ sheet });
  await page.evaluate(({ key, entry }) => localStorage.setItem(key, JSON.stringify(entry)), { key: mirrorKey(sheet.id), entry: TODAY_ENTRY });
  sheet.failWrites(503);
  await restart(page);
  await page.waitForSelector("#banner:not([hidden])");
  // One grade on top: now both queues hold a write.
  await page.click("#btn-cards");
  await page.waitForSelector("#card:not([hidden])");
  const word = await page.textContent("#word-front");
  await page.keyboard.press("Space");
  await page.waitForSelector("#grades:not([hidden])");
  await page.keyboard.press("2");
  await until(() => sheet.refused.some((w) => (w.range ?? "").startsWith("Words!")), { what: "the grade to be refused" });
  await page.click("#btn-close");
  await onHome(page);

  // Only the day goes through: the banner must stay for the review.
  sheet.failWrites(false);
  const row = wordRow(sheet, word);
  await context.route(
    (url) => url.hostname === "sheets.googleapis.com" && decodeURIComponent(url.pathname).includes(`/values/Words!G${row}:L${row}`),
    (route) =>
      route.fulfill({
        status: 503,
        headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" },
        contentType: "application/json",
        body: JSON.stringify({ error: { code: 503, message: "check: this one write still fails" } }),
      }),
  );
  await context.clock.runFor(RETRY_MS);
  await until(() => same(sheet.tabs.Activity.at(-1), [TODAY, "10", "4", ""]), { what: "the day to be written" });
  await sleep(300);
  check("with the day saved and the review still pending, the banner stays", (await home(page)).banner === true);
  check("the review is the one pending write", same((await page.evaluate(() => JSON.parse(localStorage.getItem("iv-flash-cards.pending-writes") ?? "[]"))).map((entry) => entry.rowIndex), [row]) && (await dayData(page, sheet.id))[1] === null);
  await quiet(errors);
});

// ============================================= a token that has run out (#119)

await run("A token that has run out — \"Done\" after two hours", async (open) => {
  const sheet = createSheet({ words: vocabulary(1), activity: activity(...WEEK) });
  const { page, context, errors } = await open({ sheet });
  await page.click("#btn-cards");
  await page.waitForSelector("#card:not([hidden])");
  await page.keyboard.press("Space");
  await page.waitForSelector("#grades:not([hidden])");
  await page.keyboard.press("2");
  await page.waitForFunction(() => window.__screen() === "done");
  await until(() => sheet.writes.length === 1, { what: "the grade to be written" });

  await context.clock.fastForward(TWO_HOURS);
  const from = sheet.requests.length;
  await page.click("#btn-done");
  await page.waitForFunction(() => !["done", "loading"].includes(window.__screen()));
  check("\"Done\" leads Home, not to the sign-in screen", (await screen(page)) === "home", await screen(page));
  const after = sheet.requests.slice(from);
  check("the words and the days were read again", requestsTo(sheet, "Words!A2:P", from) === 1 && requestsTo(sheet, "Activity!A2:D", from) === 1, JSON.stringify(after));
  check("and no request was answered with 401", after.length > 0 && after.every((r) => r.status !== 401), JSON.stringify(after.filter((r) => r.status === 401)));
  check("Home shows the word as reviewed: \"Nothing due · next 1 tomorrow\"", (await home(page)).status === "Nothing due · next 1 tomorrow", (await home(page)).status);
  await quiet(errors);
});

await run("A token that has run out — Home comes to the front after two hours", async (open) => {
  const sheet = createSheet({ words: vocabulary(), activity: activity(...WEEK) });
  const { page, context, errors } = await open({ sheet });
  await context.clock.fastForward(TWO_HOURS);
  const from = sheet.requests.length;
  sheet.tabs.Activity.push(finished(TODAY));
  await toFront(page);
  const shownDone = await page.waitForSelector("#challenge-done:not([hidden])", { timeout: 5000 }).then(() => true, () => false);
  const shown = await home(page);
  check("Home shows \"done today\"", shownDone && shown.count === "5" && same(shown.panel, ["✓ Daily challenge", "Done for today"]), JSON.stringify(shown));
  const after = sheet.requests.slice(from);
  check("no request was answered with 401", after.length > 0 && after.every((r) => r.status !== 401), JSON.stringify(after));
  await quiet(errors);
});

await run("A token that has run out — one silent token request at a time", async (open) => {
  const sheet = createSheet({ words: vocabulary(), activity: activity(...WEEK) });
  const { page, context, errors } = await open({ sheet });
  // From the next start on, count the token requests. Observation only.
  await context.addInitScript(() => {
    let real;
    window.__tokenRequests = 0;
    Object.defineProperty(window, "google", {
      configurable: true,
      get: () => real,
      set(value) {
        const make = value.accounts.oauth2.initTokenClient;
        value.accounts.oauth2.initTokenClient = (config) => {
          const client = make(config);
          const request = client.requestAccessToken;
          client.requestAccessToken = function (...args) {
            window.__tokenRequests += 1;
            return request.apply(this, args);
          };
          return client;
        };
        real = value;
      },
    });
  });
  await restart(page);
  const tokenRequests = () => page.evaluate(() => window.__tokenRequests);
  check("the start asked for one token", (await tokenRequests()) === 1, String(await tokenRequests()));

  // A grade that could not be saved: the review queue holds it and retries.
  sheet.failWrites(503);
  await page.click("#btn-cards");
  await page.waitForSelector("#card:not([hidden])");
  const word = await page.textContent("#word-front");
  await page.keyboard.press("Space");
  await page.waitForSelector("#grades:not([hidden])");
  await page.keyboard.press("2");
  await page.waitForSelector("#banner:not([hidden])");
  await page.click("#btn-close");
  await onHome(page);
  sheet.failWrites(false);
  sheet.tabs.Activity.push(finished(TODAY)); // and another device finishes the day

  // Two hours later, with the clock stopped: the retry timer comes due, the
  // write finds no token and asks for one — whose answer cannot arrive yet.
  const start = await tokenRequests();
  const from = sheet.requests.length;
  await context.clock.pauseAt(new Date(new Date(NOW).getTime() + TWO_HOURS));
  await until(async () => (await tokenRequests()) === start + 1, { what: "the queue's token request" });
  // While it runs, Home comes to the front and needs a token too.
  await toFront(page);
  await sleep(200);
  check("the retry and Home coming to the front share one token request", (await tokenRequests()) === start + 1, `${(await tokenRequests()) - start} requests`);

  await context.clock.resume();
  const row = wordRow(sheet, word);
  const saved = await until(() => sheet.writes.some((w) => w.range === `Words!G${row}:L${row}`), { what: "the pending grade" }).then(() => true, () => false);
  check("with its answer the pending grade is saved", saved, JSON.stringify(sheet.writes));
  const shownDone = await page.waitForSelector("#challenge-done:not([hidden])", { timeout: 5000 }).then(() => true, () => false);
  check("and Home shows \"done today\"", shownDone, JSON.stringify((await home(page)).button));
  const hidden = await page.waitForSelector("#banner", { state: "hidden", timeout: 5000 }).then(() => true, () => false);
  check("the banner disappears", hidden);
  check("still one token request, and no request was answered with 401", (await tokenRequests()) === start + 1 && sheet.requests.slice(from).every((r) => r.status !== 401), `${(await tokenRequests()) - start} requests; ${JSON.stringify(sheet.requests.slice(from).filter((r) => r.status === 401))}`);
  await quiet(errors);
});

// ============================================== keyboard, focus and names

await run("Keyboard — F, C, L, I start what their buttons start", async (open) => {
  const sheet = createSheet({ words: vocabulary(), activity: activity(...WEEK) });
  const { page, errors } = await open({ sheet, viewport: WEB });

  await page.keyboard.press("f");
  await page.waitForSelector("#card:not([hidden])").catch(() => {});
  check("F starts Cards: a card's front, with no options", (await screen(page)).endsWith(":front") && (await page.isHidden("#options")) && (await page.isVisible("#hint")), await screen(page));
  await page.click("#btn-close");
  check("✕ returns Home", (await screen(page)) === "home", await screen(page));

  await page.keyboard.press("c");
  await page.waitForSelector("#options:not([hidden])").catch(() => {});
  check("C starts Choices: a question with four options", (await screen(page)).startsWith("card[") && (await page.isVisible("#options")), await screen(page));
  await page.click("#btn-close");

  await page.keyboard.press("l");
  check("L opens Listen", (await screen(page)) === "listen", await screen(page));
  await page.click("#listen-close");
  check("and its ✕ returns Home", (await screen(page)) === "home", await screen(page));

  await page.keyboard.press("i");
  check("I opens Import", (await screen(page)) === "import", await screen(page));
  await page.click("#imp-close");
  check("and its ✕ returns Home", (await screen(page)) === "home", await screen(page));

  await page.keyboard.press("Shift+F");
  await page.waitForSelector("#card:not([hidden])").catch(() => {});
  check("a capital F starts Cards too", (await screen(page)).endsWith(":front"), await screen(page));
  await page.click("#btn-close");
  await quiet(errors);
});

await run("Keyboard — Enter and Space are the Daily challenge", async (open) => {
  const sheet = createSheet({ words: vocabulary(1) });
  const { page, errors } = await open({ sheet, viewport: SHORT }); // the tallest Home: it scrolls
  const scrolled = () => page.evaluate(() => document.querySelector(".stage").scrollTop);
  // The challenge of a one-word vocabulary: that word on a card, at 0 / 1.
  const session = async () => `${await screen(page)} ${await page.textContent("#progress-count")}`;
  check("this Home is taller than the screen", await page.evaluate(() => document.querySelector(".stage").scrollHeight > document.querySelector(".stage").clientHeight));
  for (const key of ["Enter", "Space"]) {
    await page.keyboard.press(key);
    await page.waitForSelector("#card:not([hidden])").catch(() => {});
    await sleep(200);
    check(`${key} on Home (not started) starts the challenge: its word at 0 / 1, and the card is not revealed by the same key`, (await session()) === "card[la casa]:front 0 / 1", await session());
    await page.click("#btn-close");
    check("✕ returns Home, which did not scroll", (await screen(page)) === "home" && (await scrolled()) === 0, `${await screen(page)}, scrolled ${await scrolled()}px`);
    // The clicked ✕ is hidden now and still has the focus, until Chrome
    // takes it away with the next frame. Home leaves Enter and Space to a
    // focused button, so a key sent before that would start nothing.
    await page.waitForFunction(() => document.activeElement === document.body);
  }
  await page.click("#btn-challenge");
  await page.waitForSelector("#card:not([hidden])").catch(() => {});
  check("a click on the challenge button starts it too", (await session()) === "card[la casa]:front 0 / 1", await session());
  await page.click("#btn-close");
  await quiet(errors);

  const doneSheet = createSheet({ words: vocabulary(), activity: activity(...WEEK, finished(TODAY)) });
  const second = await open({ sheet: doneSheet, viewport: WEB });
  for (const key of ["Enter", "Space"]) {
    await second.page.keyboard.press(key);
    await sleep(200);
    check(`${key} when the challenge is done: nothing`, (await screen(second.page)) === "home", await screen(second.page));
  }
  await quiet(second.errors);
});

await run("Keyboard — tab order and a focused button", async (open) => {
  const sheet = createSheet({ words: vocabulary(), activity: activity(...WEEK) });
  const { page, errors } = await open({ sheet, viewport: WEB });
  const focus = () => page.evaluate(() => document.activeElement?.id || document.activeElement?.tagName);
  const order = [];
  for (let i = 0; i < 5; i += 1) {
    await page.keyboard.press("Tab");
    order.push(await focus());
  }
  check("Tab goes: challenge, Cards, Choices, Listen, Import", same(order, ["btn-challenge", "btn-cards", "btn-choices", "btn-listen", "btn-import"]), order.join(", "));

  // A focused button activates natively, once.
  await page.focus("#btn-listen");
  await page.keyboard.press("Enter");
  check("Enter on the focused Listen button opens Listen (not the challenge, not Cards)", (await screen(page)) === "listen", await screen(page));
  await page.click("#listen-close");
  await page.focus("#btn-cards");
  await page.keyboard.press("Space");
  await page.waitForSelector("#card:not([hidden])").catch(() => {});
  check("Space on the focused Cards button starts Cards, and the card is not revealed by the same key", (await screen(page)).endsWith(":front"), await screen(page));
  await page.click("#btn-close");
  await quiet(errors);

  const doneSheet = createSheet({ words: vocabulary(3), activity: activity(...WEEK, finished(TODAY)) });
  const second = await open({ sheet: doneSheet, viewport: WEB });
  const doneOrder = [];
  for (let i = 0; i < 3; i += 1) {
    await second.page.keyboard.press("Tab");
    doneOrder.push(await second.page.evaluate(() => document.activeElement?.id));
  }
  check("done today, Choices unavailable: Tab goes Cards, Listen, Import — the panel and the disabled button are skipped", same(doneOrder, ["btn-cards", "btn-listen", "btn-import"]), doneOrder.join(", "));
  await quiet(second.errors);
});

await run("Accessible names", async (open) => {
  const sheet = createSheet({ words: vocabulary(), activity: activity(...WEEK) });
  const { page, errors } = await open({ sheet });
  const sentence = `4 day streak. ${SENTENCE_OPEN}`;
  check(`the streak block is one image named "${sentence}"`, (await page.getByRole("img", { name: sentence, exact: true }).count()) === 1);
  check("its parts are not announced one by one", (await page.locator("#home-streak").ariaSnapshot()).trim().split("\n").length === 1, await page.locator("#home-streak").ariaSnapshot());
  check("not started: a button named \"Daily challenge, 10 words\"", (await page.getByRole("button", { name: "Daily challenge, 10 words", exact: true }).count()) === 1);
  const names = await page.getByRole("button").evaluateAll((buttons) => buttons.filter((b) => b.getClientRects().length > 0).map((b) => b.getAttribute("aria-label") ?? b.innerText.trim()));
  check("the buttons of Home, in order: challenge, Cards, Choices, Listen, Import words", same(names, ["Daily challenge, 10 words", "Cards", "Choices", "Listen", "Import words"]), JSON.stringify(names));
  const phoneTree = await page.locator("#state-home").ariaSnapshot();

  sheet.tabs.Activity.push(started(TODAY, 4));
  await toFront(page);
  await page.waitForFunction(() => document.querySelector("#btn-challenge .challenge-sub").textContent.startsWith("Continue"));
  check("in progress: a button named \"Daily challenge, continue, 4 of 10 done\"", (await page.getByRole("button", { name: "Daily challenge, continue, 4 of 10 done", exact: true }).count()) === 1);

  sheet.tabs.Activity.at(-1)[2] = "10";
  sheet.tabs.Activity.at(-1)[3] = "1";
  await toFront(page);
  await page.waitForSelector("#challenge-done:not([hidden])");
  check("done: no button is named after the challenge", (await page.getByRole("button", { name: /challenge/i }).count()) === 0);
  check("the panel is text: \"✓ Daily challenge\", \"Done for today\"", (await page.getByText("✓ Daily challenge", { exact: true }).count()) === 1 && (await page.getByText("Done for today", { exact: true }).count()) === 1);
  check("and cannot be focused", (await page.evaluate(() => { const el = document.getElementById("challenge-done"); el.focus(); return document.activeElement === el; })) === false);
  check("the streak block's name follows: 5 day streak, today done", (await page.getByRole("img", { name: `5 day streak. ${WEEK_SENTENCE}, today done.`, exact: true }).count()) === 1);
  await quiet(errors);

  // Web prints the shortcuts; they are for the eye only.
  const web = await open({ sheet: createSheet({ words: vocabulary(), activity: activity(...WEEK) }), viewport: WEB });
  const printed = await web.page.evaluate(() =>
    [...document.querySelectorAll("#state-home .key, #state-home .keys3 span")].filter((el) => el.getClientRects().length > 0).map((el) => el.textContent.trim().toLowerCase()),
  );
  check("on web the shortcuts are printed: enter, F, C, L, I", same(printed, ["enter", "f", "c", "l", "i"]), JSON.stringify(printed));
  const webTree = await web.page.locator("#state-home").ariaSnapshot();
  check("and are not read aloud: Home's accessibility tree is the one of the phone, where none is printed", webTree === phoneTree && phoneTree.includes("Import words"), `web:\n${webTree}\nphone:\n${phoneTree}`);
  await quiet(web.errors);
});

// ============================================== Practice from the new Home

await run("Practice from the new Home — Cards, Choices, Listen, Import", async (open) => {
  const sheet = createSheet({ words: vocabulary(4), activity: activity(...WEEK) });
  const { page, errors } = await open({ sheet });
  await until(() => sheet.clips.fetched.length >= 2, { what: "Home to warm the first card" }).catch(() => {});
  await sleep(300);
  // Since #109 Home also warms the first word of the challenge it drew,
  // which is any of the four.
  const warmed = [...sheet.clips.fetched];
  check(
    "Home still warms the clips of the first card — and those of the challenge's first word, each once",
    warmed.includes("w1") && warmed.includes("p1") && warmed.every((id) => /^[wp][1-4]$/.test(id)) && new Set(warmed).size === warmed.length && warmed.length <= 6,
    warmed.join(","),
  );

  // Cards: the whole due queue, to the end screen and back.
  await page.click("#btn-cards");
  await page.waitForSelector("#card:not([hidden])");
  check("Cards opens the first due word's front with the counter 1 / 4", (await screen(page)) === "card[la casa]:front" && (await page.textContent("#progress-count")) === "1 / 4", `${await screen(page)} ${await page.textContent("#progress-count")}`);
  for (let i = 0; i < 4; i += 1) {
    await page.keyboard.press("Space");
    await page.waitForSelector("#grades:not([hidden])");
    await page.click(i === 0 ? "#btn-wrong" : "#btn-right");
    await sleep(250);
  }
  check("a missed word comes back: after four grades the session goes on", (await screen(page)).startsWith("card[la casa]"), await screen(page));
  await page.keyboard.press("Space");
  await page.waitForSelector("#grades:not([hidden])");
  await page.keyboard.press("2");
  await page.waitForFunction(() => window.__screen() === "done");
  check("the end screen: 5 reviewed · 4 knew · 1 didn't", (await page.textContent("#done-stats")) === "5 reviewed · 4 knew · 1 didn't", await page.textContent("#done-stats"));
  await until(() => sheet.writes.length === 5, { what: "the five grades to be written" }).catch(() => {});
  check("five grades were written, each to its own Words!G:L range", sheet.writes.length === 5 && sheet.writes.every((w) => /^Words!G\d+:L\d+$/.test(w.range)), JSON.stringify(sheet.writes.map((w) => w.range)));
  check("and nothing to Activity: Practice does not count", activityWrites(sheet).length === 0);
  await page.click("#btn-done");
  await onHome(page);
  let shown = await home(page);
  check("Done returns Home: nothing due now, the challenge still not started, streak 4", shown.status === "Nothing due · next 4 tomorrow" && same(shown.button, ["Daily challenge", "4 words"]) && shown.count === "4", JSON.stringify(shown));
  check("no Practice button turned solid (Listen did before)", same(shown.solid, ["btn-challenge"]), JSON.stringify(shown.solid));

  // Choices, reviewing ahead.
  await page.click("#btn-choices");
  await page.waitForSelector("#options:not([hidden])");
  check("Choices opens a question with four options", (await page.locator("#options .opt").count()) === 4 && (await screen(page)).startsWith("card["), await screen(page));
  await page.keyboard.press("1");
  await page.waitForSelector("#btn-next:not([hidden])");
  check("a pick shows Next", await page.isVisible("#btn-next"));
  await page.click("#btn-close");
  check("✕ returns Home", (await screen(page)) === "home", await screen(page));

  await page.click("#btn-listen");
  check("Listen opens", (await screen(page)) === "listen", await screen(page));
  await page.click("#listen-close");
  check("and returns Home", (await screen(page)) === "home", await screen(page));

  await page.click("#btn-import");
  check("Import opens", (await screen(page)) === "import", await screen(page));
  await page.click("#imp-close");
  check("and returns Home", (await screen(page)) === "home", await screen(page));
  shown = await home(page);
  check("Home is as it was", shown.count === "4" && shown.streak === true, JSON.stringify(shown));
  await quiet(errors);
});

await mockupContext.close();
await browser.close();
await server.close();
done();
