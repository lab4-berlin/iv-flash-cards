// The daily challenge session (issue #109): Card or Choices per word, the
// counter, leaving and continuing, finishing, the 300 ms rule, the fade as
// one unit, grading and saving, sound — and Practice, which must be as it
// was.
//
//   node checks/challenge.mjs                 HEADED=1 for a real Chrome window
//   ONLY="Practice as before" node checks/challenge.mjs    scenarios by name
//
// The scenarios run at 375x667 and at 1024x768.
//
// The last answer of a challenge leads to the finish screen (#110), and Done
// on it leads to Home. Here that screen is only what follows the session:
// a scenario sees that it is on show, presses Done, and reads on Home what
// the day has become. The screen itself is checked by checks/finish.mjs.
//
// Which words are drawn and in which order is random. A scenario that
// needs a Card or a question first starts the challenge, looks, and
// leaves with ✕ until the draw fits.
//
// The scenarios named "Practice as before" use nothing of the challenge, so
// they also run against a checkout from before #109: that is how "as
// before" was established (see the pull request of #109).
//
// Exits non-zero when a check fails.

import { createHash } from "node:crypto";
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
  take,
  sounds,
  audioState,
  clipLength,
  checklist,
  SETTINGS_HEADER,
  ACTIVITY_HEADER,
} from "../harness.mjs";

// A Wednesday, as in checks/home.mjs.
const TODAY = "2026-12-09";
const NOW = `${TODAY}T10:00:00`;
const RETRY_MS = 30_000; // site/js/queue.js: retry timer while writes are pending
const DELAY_MS = 300; // a challenge word takes no answer for this long
const FADE_MS = 150;

const PHONE = { width: 375, height: 667 };
const WEB = { width: 1024, height: 768 };
const SIZES = [
  ["375", PHONE],
  ["web", WEB],
];

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const { scenario, check, note, done } = checklist();

const server = await serve();
const browser = await launch();
console.log(`Chrome ${browser.version()}${process.env.HEADED === "1" ? "" : " (headless)"}, site/ served on ${server.origin}`);

// ================================================================== fixtures

const EN = {
  "la casa": "house",
  "el perro": "dog",
  "el sol": "sun",
  "la mesa": "table",
  "la luna": "moon",
  "el gato": "cat",
  "el libro": "book",
  "la flor": "flower",
  "el mar": "sea",
  "la calle": "street",
};
const NEW5 = ["la casa", "el perro", "el sol", "la mesa", "la luna"];
const OLD5 = ["el gato", "el libro", "la flor", "el mar", "la calle"];

/** A never-reviewed word. */
const fresh = (word, extra = {}) => ({ word, translation: EN[word], ...extra });
/** A word reviewed before, due since four days. */
const reviewed = (word, extra = {}) => ({ word, translation: EN[word], due: "2026-12-05", interval: 3, ...extra });
/** A word reviewed before that is not due. */
const later = (word, extra = {}) => ({ word, translation: EN[word], due: "2026-12-20", interval: 14, shown: 4, right: 4, ...extra });

/** Five new and five reviewed words: with the goal of 10, the whole set. */
const mixed10 = () => words([...NEW5.map((w) => fresh(w)), ...OLD5.map((w) => reviewed(w))]);
/** With `daily_goal` 2 the set is exactly "la casa" (new: a Card) and
 *  "el gato" (reviewed: a question); the other three are not due and only
 *  fill the options. */
const pair = () => words([fresh("la casa"), reviewed("el gato"), later("el libro"), later("la flor"), later("el mar")]);
/** Three new words: fewer than 4 translations, so Choices is unavailable. */
const three = () => words(NEW5.slice(0, 3).map((w) => fresh(w)));

const settings = (...rows) => [SETTINGS_HEADER, ["learning_language", "es"], ...rows];
const goal = (n) => settings(["daily_goal", String(n)]);
const activity = (...rows) => [ACTIVITY_HEADER, ...rows];
const finished = (date, size = 10) => [date, size, size, 1];
// Thursday done, Friday missed, Saturday to Tuesday done: a streak of 4.
const WEEK = ["2026-12-03", "2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08"].map((date) => finished(date));

/** word -> translation, as the sheet has it. */
const translations = (sheet) => Object.fromEntries(sheet.tabs.Words.slice(1).map((row) => [row[0], row[1]]));
/** The cells G:L of a word: shown, right, wrong, last reviewed, interval, due. */
const stats = (sheet, word) => sheet.tabs.Words[wordRow(sheet, word) - 1].slice(6, 12);
const isActivity = (write) => (write.range ?? "").startsWith("Activity!");
const isWords = (write) => (write.range ?? "").startsWith("Words!");
const line = (write) => `${write.method} ${write.range}`;
/** Today's row of the Activity tab: [date, goal, correct, done]. */
const dayRow = (sheet, date = TODAY) => {
  const row = sheet.tabs.Activity.find((cells) => cells[0] === date);
  return row ? [row[0], row[1], row[2], row[3] ?? ""] : null;
};

// ================================================================== the page

const ONLY = process.env.ONLY ?? "";

/** One scenario: its own devices, closed at the end; a thrown error is a
 *  failed check, and the next scenario still runs. */
async function run(name, body) {
  if (!name.includes(ONLY)) return;
  scenario(name);
  const contexts = [];
  const open = async (options) => {
    const app = await openApp(browser, { origin: server.origin, now: NOW, viewport: PHONE, ...options });
    contexts.push(app.context);
    await watch(app.page);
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

/**
 * Note in the page, with the page's own clock, when a word appeared, when
 * the counter changed and when a key or a click arrived. It only observes.
 */
function watch(page) {
  return page.evaluate(() => {
    if (window.__w) return;
    const w = (window.__w = { shownAt: 0, appeared: [], counter: [], input: [] });
    const front = document.getElementById("word-front");
    const count = document.getElementById("progress-count");
    // Every render sets the word's text, also when it is the same word.
    new MutationObserver(() => {
      w.shownAt = performance.now();
      w.appeared.push({ t: w.shownAt, word: front.textContent });
    }).observe(front, { childList: true });
    new MutationObserver(() => w.counter.push({ t: performance.now(), text: count.textContent })).observe(count, { childList: true });
    document.addEventListener("keydown", (e) => w.input.push({ t: performance.now(), key: e.key === " " ? "Space" : e.key, repeat: e.repeat }), true);
    document.addEventListener(
      "click",
      (e) => {
        const on = e.target.closest?.(".opt") ? "option" : e.target.closest?.("button, #card")?.id || e.target.tagName;
        w.input.push({ t: performance.now(), click: on });
      },
      true,
    );
  });
}

/** What the watcher noted (see {@link watch}). */
const watched = (page) => page.evaluate(() => window.__w);

/** What a session screen shows, read from the page. */
function view(page) {
  return page.evaluate(() => {
    const $ = (id) => document.getElementById(id);
    const shown = (el) => Boolean(el) && el.getClientRects().length > 0;
    const text = (el) => (shown(el) ? el.innerText.replace(/\s+/g, " ").trim() : null);
    const fill = $("progress-fill");
    const bar = fill.parentElement;
    const options = [...document.querySelectorAll("#options .opt")];
    const inSession = shown($("card"));
    return {
      screen: window.__screen(),
      word: inSession ? $("word-front").textContent : null,
      format: !inSession ? null : shown($("options")) ? "choices" : "cards",
      back: shown($("card-back")),
      answered: inSession && $("card").classList.contains("answered"),
      tag: text($("new-tag")),
      hint: shown($("hint")),
      counter: text($("progress-count")),
      bar: shown(bar) ? Math.round((fill.getBoundingClientRect().width / bar.getBoundingClientRect().width) * 1000) / 1000 : null,
      options: shown($("options")) ? options.map((o) => o.querySelector(".label").textContent) : null,
      next: shown($("btn-next")),
      grades: shown($("grades")),
      fading: [...document.querySelectorAll(".fading")].map((el) => el.id),
      banner: shown($("banner")),
    };
  });
}

/** What Home says, read from the page. */
function home(page) {
  return page.evaluate(() => {
    const $ = (id) => document.getElementById(id);
    const shown = (el) => Boolean(el) && el.getClientRects().length > 0;
    const text = (el) => (shown(el) ? el.innerText.replace(/\s+/g, " ").trim() : null);
    const lines = (el) => (shown(el) ? [text(el.querySelector(".challenge-name")), text(el.querySelector(".challenge-sub"))] : null);
    return {
      screen: window.__screen(),
      count: text(document.querySelector("#home-streak .streak-count")),
      today: document.querySelector("#home-streak .day.today")?.className ?? null,
      button: lines($("btn-challenge")),
      panel: lines($("challenge-done")),
      status: text($("home-status")),
      choices: !$("btn-choices").disabled,
      banner: shown($("banner")),
      // Nothing of a session may be left on Home.
      session: ["progress", "card", "options", "btn-next", "grades", "keys"].filter((id) => shown($(id))),
    };
  });
}

/** What the finish screen shows of what this check looks at, read from the
 *  page. */
function finish(page) {
  return page.evaluate(() => {
    const $ = (id) => document.getElementById(id);
    const shown = (el) => Boolean(el) && el.getClientRects().length > 0;
    return {
      screen: window.__screen(),
      banner: shown($("banner")),
      // Nothing of a session may be left on the finish screen.
      session: ["progress", "card", "options", "btn-next", "grades", "keys"].filter((id) => shown($(id))),
    };
  });
}

const onHome = (page) => page.waitForFunction(() => window.__screen() === "home");
const onFinish = (page) => page.waitForFunction(() => window.__screen() === "finish");
/**
 * The last answer of a challenge was given: the finish screen follows, and
 * Done on it leads to Home. Waits for the finish screen, reads it, presses
 * Done — `by`: "click" or a key — and waits for Home. Returns what the
 * finish screen showed.
 */
async function doneToHome(page, { by = "click" } = {}) {
  await onFinish(page);
  const end = await finish(page);
  if (by === "click") await page.click("#finish-done");
  else await page.keyboard.press(by);
  await onHome(page);
  return end;
}
const onCard = (page) => page.waitForSelector("#card:not([hidden])");
/** Runs in the page: no fade is running — no part is marked as fading and
 *  every part is opaque again. */
const AT_REST = `(!document.querySelector(".fading") && ["card", "options", "btn-next", "grades", "keys"].every((id) => getComputedStyle(document.getElementById(id)).opacity === "1"))`;
/** No fade is running. */
const settled = (page) => page.waitForFunction(AT_REST);
/** The card is revealed: its back and the grading row are there. */
const revealed = (page) => page.waitForFunction(`${AT_REST} && !document.getElementById("grades").hidden`);
/** Do `act`, then wait until a word was rendered after it: it has appeared
 *  and is fading in. Also right when two fades overlap, or when the same
 *  word returns. */
async function nextWord(page, act) {
  const before = await page.evaluate(() => window.__w.appeared.length);
  await act();
  await page.waitForFunction((n) => window.__w.appeared.length > n && !document.querySelector(".fading"), before);
}
// A tap on the card, away from its speaker buttons.
const tapCard = (page) => page.click("#card", { position: { x: 12, y: 12 } });
/** The word on screen is there, and has been for longer than the 300 ms in
 *  which a challenge word takes no answer. */
const ready = (page) =>
  page.waitForFunction((hold) => !document.querySelector(".fading") && performance.now() - window.__w.shownAt >= hold, DELAY_MS + 30);

/** Start (or continue) the challenge from Home. `by`: "click" or a key. */
async function start(page, by = "click") {
  if (by === "click") await page.click("#btn-challenge");
  else await page.keyboard.press(by);
  await onCard(page);
}

/** Start the challenge until its first word is a Card ("cards") or a
 *  question ("choices"): the draw is random. */
async function startWith(page, format) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    await start(page);
    if ((await view(page)).format === format) return;
    await page.click("#btn-close");
    await onHome(page);
  }
  throw new Error(`40 draws in a row did not start with ${format}`);
}

/**
 * Answer the word on screen, right (`knew`) or wrong, by keys or by taps,
 * after the 300 ms have passed. A question: pick, then Next. A card: reveal,
 * then grade. Returns what was on screen before, on the back or with the
 * feedback, and how the word was shown.
 */
async function answer(page, T, knew, { how = "keys" } = {}) {
  await ready(page);
  const before = await view(page);
  const keys = how === "keys";
  if (before.format === "choices") {
    const right = before.options.indexOf(T[before.word]);
    const pick = knew ? right : (right + 1) % 4;
    if (keys) await page.keyboard.press(String(pick + 1));
    else await page.locator("#options .opt").nth(pick).click();
    await page.waitForSelector("#btn-next:not([hidden])");
    const feedback = await view(page);
    if (keys) await page.keyboard.press("Space");
    else await page.click("#btn-next");
    await settled(page);
    return { ...before, knew, right, feedback };
  }
  if (keys) await page.keyboard.press("Space");
  else await tapCard(page);
  await revealed(page);
  const back = await view(page);
  if (keys) await page.keyboard.press(knew ? "2" : "1");
  else await page.click(knew ? "#btn-right" : "#btn-wrong");
  await settled(page);
  return { ...before, knew, backView: back };
}

/**
 * Answer every word until the session is over. `miss(shown, seen)` says
 * whether the word on screen is answered wrong. Returns the answers, in
 * order.
 */
async function play(page, T, { how = "keys", miss = () => false, limit = 60 } = {}) {
  const seen = [];
  while ((await screen(page)).startsWith("card[")) {
    await ready(page);
    const shown = await view(page);
    seen.push(await answer(page, T, !miss(shown, seen), { how }));
    if (seen.length > limit) throw new Error("the session does not end");
  }
  return seen;
}

/** Miss each of these words the first time it is shown. */
const missOnce = (...list) => (shown, seen) => list.includes(shown.word) && !seen.some((s) => s.word === shown.word);

// =========================================================== the mixed set

for (const [size, viewport] of SIZES) {
  await run(`A set of new and reviewed words (${size})`, async (open) => {
    const sheet = createSheet({ words: mixed10(), activity: activity(...WEEK) });
    const T = translations(sheet);
    const { page, errors } = await open({ sheet, viewport });
    const before = await home(page);
    check("Home offers the challenge: Daily challenge · 10 words", same(before.button, ["Daily challenge", "10 words"]), JSON.stringify(before.button));

    await start(page, size === "web" ? "Enter" : "click");
    const first = await view(page);
    check(`${size === "web" ? "Enter" : "a tap on the button"} starts it: a word, the counter 0 / 10, an empty bar`, first.screen.startsWith("card[") && first.counter === "0 / 10" && first.bar === 0, JSON.stringify(first));

    // The first new word and the first reviewed word are missed once.
    let missedNew = null;
    let missedOld = null;
    const seen = await play(page, T, {
      how: size === "web" ? "keys" : "taps",
      miss: (shown) => {
        if (missedNew === null && NEW5.includes(shown.word)) return Boolean((missedNew = shown.word));
        if (missedOld === null && OLD5.includes(shown.word)) return Boolean((missedOld = shown.word));
        return false;
      },
    });
    const firstTime = (word) => seen.find((s) => s.word === word);
    const again = (word) => seen.filter((s) => s.word === word)[1];
    const order = seen.map((s) => `${s.word}:${s.format === "cards" ? "C" : "Q"}${s.tag ? "+tag" : ""}${s.knew ? "" : " ✗"}`).join(", ");
    note(`shown: ${order}`);

    check("twelve answers: ten words, two of them twice", seen.length === 12 && new Set(seen.map((s) => s.word)).size === 10, String(seen.length));
    check("every never-reviewed word is a Card", NEW5.every((w) => firstTime(w)?.format === "cards"), order);
    check('with the tag "NEW WORD" on its front, and the reveal hint', NEW5.every((w) => firstTime(w).tag === "NEW WORD" && firstTime(w).hint), order);
    check("the tag is gone on the back", NEW5.every((w) => firstTime(w).backView.back && firstTime(w).backView.tag === null), JSON.stringify(NEW5.map((w) => firstTime(w).backView.tag)));
    check("every reviewed word is a question with four options, the right one among them", OLD5.every((w) => firstTime(w)?.format === "choices" && firstTime(w).options.length === 4 && firstTime(w).right >= 0), order);
    check("a question has no tag and no reveal hint", OLD5.every((w) => firstTime(w).tag === null && !firstTime(w).hint), order);
    const formats = seen.slice(0, 10).map((s) => s.format);
    check("the set mixes Cards and questions", formats.includes("cards") && formats.includes("choices"), order);
    check(`the new word graded "Didn't know" (${missedNew}) comes back later as a question, without the tag`, again(missedNew)?.format === "choices" && again(missedNew).tag === null, order);
    check(`the wrong pick (${missedOld}) comes back later as a question`, again(missedOld)?.format === "choices" && again(missedOld).tag === null, order);
    check("both come back after the other words", seen.slice(10).every((s) => [missedNew, missedOld].includes(s.word)), order);

    const end = await doneToHome(page, { by: size === "web" ? "Enter" : "click" });
    const after = await home(page);
    check(
      "the last answer ends the session: the finish screen — and after Done Home, done for today, streak 5",
      end.screen === "finish" && same(after.panel, ["✓ Daily challenge", "Done for today"]) && after.button === null && after.count === "5",
      JSON.stringify({ end, after }),
    );
    check("nothing of the session is left on the finish screen, or on Home", end.session.length === 0 && after.session.length === 0, [...end.session, ...after.session].join(", "));
    await quiet(errors);
  });
}

// ===================================================== the tag and the screens

// The mockup, opened in the same Chrome and measured with the same code.
const mockupUrl = pathToFileURL(fileURLToPath(new URL("../../../design/mockups/daily-challenge.html", import.meta.url))).href;

/** Runs in the page (the app or the mockup): the tag and the hint of a card
 *  front, relative to the card, and how the tag is drawn. */
function measureTag({ card, tag, hint, word }) {
  const el = (selector) => [...document.querySelectorAll(selector)].find((node) => node.getClientRects().length > 0);
  const round = (n) => Math.round(n * 100) / 100;
  const box = el(card).getBoundingClientRect();
  const t = el(tag);
  if (!t) return null;
  const tr = t.getBoundingClientRect();
  const hr = el(hint).getBoundingClientRect();
  const wr = el(word).getBoundingClientRect();
  const style = getComputedStyle(t);
  const cs = getComputedStyle(el(card));
  return {
    text: t.innerText.trim(),
    top: round(tr.top - box.top),
    height: round(tr.height),
    centre: round(tr.left + tr.width / 2 - (box.left + box.width / 2)),
    inside: tr.left >= box.left && tr.right <= box.right && tr.top >= box.top,
    hintBottom: round(box.bottom - hr.bottom),
    hintHeight: round(hr.height),
    padding: parseFloat(cs.paddingTop) + parseFloat(cs.borderTopWidth),
    // The word sits in the middle between the tag and the hint.
    wordOff: round(wr.top + wr.height / 2 - (tr.bottom + hr.top) / 2),
    style: Object.fromEntries(["fontSize", "fontWeight", "fontStyle", "lineHeight", "letterSpacing", "textTransform", "color", "textAlign"].map((p) => [p, style[p]])),
  };
}
const APP_TAG = { card: "#card", tag: "#new-tag", hint: "#hint", word: "#card-front .word" };
const mockTag = (frame) => ({ card: `#${frame} .card`, tag: `#${frame} .tag`, hint: `#${frame} .hint`, word: `#${frame} .word` });

/** Runs in the page: where the parts of a session screen are and which of
 *  them are on show. The counter's text and the bar's fill are left out:
 *  they are what differs between Practice and the challenge. */
function measureSession() {
  const round = (n) => Math.round(n * 100) / 100;
  const out = {};
  const add = (name, el) => {
    if (!el || el.getClientRects().length === 0) return;
    const r = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    out[name] = [round(r.left), round(r.top), round(r.width), round(r.height), style.fontSize, style.fontWeight, style.color, style.backgroundColor, style.borderTopColor, style.opacity].join(" ");
  };
  for (const id of ["banner", "progress", "btn-close", "progress-count", "btn-mute", "card", "card-front", "word-front", "speak-word-front", "hint", "card-back", "word-back", "speak-word-back", "translation", "phrase-row", "phrase", "choice-back", "phrase-choice", "options", "btn-next", "grades", "btn-wrong", "btn-right", "keys", "voice-caption"]) {
    add(id, document.getElementById(id));
  }
  add("bar", document.querySelector("#progress .bar"));
  add("mute-key", document.querySelector(".mute-key"));
  document.querySelectorAll("#options .opt").forEach((opt, i) => {
    add(`opt${i + 1}`, opt);
    add(`opt${i + 1}-key`, opt.querySelector(".key"));
  });
  document.querySelectorAll("#keys span").forEach((span, i) => add(`keys${i + 1}`, span));
  return out;
}
const measure = (page) => page.evaluate(measureSession);
/** A measurement with the place of each option apart from how it is drawn:
 *  which of the four is the right one is random on each device. */
function placeless(m) {
  const out = {};
  const drawn = [];
  for (const [name, value] of Object.entries(m)) {
    if (!/^opt\d/.test(name)) {
      out[name] = value;
      continue;
    }
    const cells = value.split(" ");
    out[name] = cells.slice(0, 4).join(" ");
    drawn.push(`${name.replace(/^opt\d/, "opt")} ${cells.slice(4).join(" ")}`);
  }
  out["options drawn"] = drawn.sort().join("; ");
  return out;
}
/** The differences between two measurements, as lines of text. */
function unlike(a, b, { skip = [] } = {}) {
  const out = [];
  for (const name of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (skip.includes(name)) continue;
    if (a[name] !== b[name]) out.push(`${name}: ${a[name] ?? "not shown"} / ${b[name] ?? "not shown"}`);
  }
  return out;
}
const fingerprint = (value) => createHash("sha1").update(JSON.stringify(value)).digest("hex").slice(0, 10);

if ("The NEW WORD tag".includes(ONLY) || ONLY === "") {
  const mockupContext = await browser.newContext({ viewport: { width: 1400, height: 900 } });
  const mockup = await mockupContext.newPage();
  await mockup.goto(mockupUrl);
  for (const [size, viewport] of SIZES) {
    await run(`The NEW WORD tag (${size})`, async (open) => {
      const web = size === "web";
      const sheet = createSheet({ words: pair(), settings: goal(2) });
      const { page, errors } = await open({ sheet, viewport });
      await startWith(page, "cards");
      const app = await page.evaluate(measureTag, APP_TAG);
      const mock = await mockup.evaluate(measureTag, mockTag(web ? "s-new-front-w" : "s-new-front-m"));
      check('the card of a new word says "NEW WORD"', app?.text === "NEW WORD", JSON.stringify(app?.text));
      check("in the Caption style, muted, as the mockup draws it", same(app.style, mock.style), `app ${JSON.stringify(app.style)}, mockup ${JSON.stringify(mock.style)}`);
      check("at the top of the card, inside the border, by the card's padding — as in the mockup", app.inside && app.top === app.padding && app.top === mock.top, `app ${app.top}px from the card's top (padding ${app.padding}), mockup ${mock.top}`);
      check("centred", Math.abs(app.centre) <= 0.5, `${app.centre}px off`);
      check("it mirrors the reveal hint: same height, same distance from the card's edge", app.height === app.hintHeight && app.hintBottom === app.top && app.hintBottom === mock.hintBottom, `tag ${app.height}px at ${app.top}, hint ${app.hintHeight}px at ${app.hintBottom}; mockup hint at ${mock.hintBottom}`);
      check("the word sits in the middle between the two, as in the mockup", Math.abs(app.wordOff) <= 0.5 && Math.abs(mock.wordOff) <= 0.5, `app ${app.wordOff}px off, mockup ${mock.wordOff}px off`);

      await page.keyboard.press("Space");
      await revealed(page);
      check("on the back the tag is gone", (await view(page)).tag === null && (await page.evaluate(measureTag, APP_TAG)) === null);
      await quiet(errors);
    });
  }
  await mockupContext.close();
}

for (const [size, viewport] of SIZES) {
  await run(`The two screens are the ones of Practice (${size})`, async (open) => {
    // One sheet for each device, the same words.
    const fixture = () => createSheet({ words: pair(), settings: goal(2) });
    const practice = await open({ sheet: fixture(), viewport });
    const choices = await open({ sheet: fixture(), viewport });
    const challenge = await open({ sheet: fixture(), viewport });
    const T = translations(practice.sheet);

    // Practice, Cards: "el gato" is due longest, then the new "la casa".
    await practice.page.click("#btn-cards");
    await onCard(practice.page);
    const pFrontOld = await measure(practice.page);
    await answer(practice.page, T, true);
    const pFrontNew = await measure(practice.page);
    check("Practice: a card has no tag, also for a new word", (await view(practice.page)).tag === null && (await view(practice.page)).word === "la casa");
    await practice.page.keyboard.press("Space");
    await revealed(practice.page);
    const pBack = await measure(practice.page);
    await practice.page.click("#btn-close");

    // The challenge: the Card of "la casa".
    await startWith(challenge.page, "cards");
    const cFront = await measure(challenge.page);
    await challenge.page.keyboard.press("Space");
    await revealed(challenge.page);
    const cBack = await measure(challenge.page);
    check("the back of a Card in the challenge is the back of Cards: every part in the same place, drawn the same", unlike(pBack, cBack).length === 0, unlike(pBack, cBack).join("; "));
    const frontDiff = unlike(pFrontNew, cFront, { skip: ["card-front", "word-front", "speak-word-front"] });
    check("the front: the same card, hint and progress row; only the word moves down by half the tag", frontDiff.length === 0, frontDiff.join("; "));
    await challenge.page.click("#btn-close");

    // Practice, Choices, on a device of its own: the first question is
    // "el gato" — and so is the question of the challenge.
    await choices.page.click("#btn-choices");
    await choices.page.waitForSelector("#options:not([hidden])");
    const pQuestion = await measure(choices.page);
    const pShown = await view(choices.page);
    await choices.page.keyboard.press(String(pShown.options.indexOf(T[pShown.word]) + 1));
    await choices.page.waitForSelector("#btn-next:not([hidden])");
    const pAnswered = await measure(choices.page);

    await startWith(challenge.page, "choices");
    const cQuestion = await measure(challenge.page);
    await ready(challenge.page);
    const cShown = await view(challenge.page);
    await challenge.page.keyboard.press(String(cShown.options.indexOf(T[cShown.word]) + 1));
    await challenge.page.waitForSelector("#btn-next:not([hidden])");
    const cAnswered = await measure(challenge.page);
    check("the same word is asked on both devices", pShown.word === "el gato" && cShown.word === "el gato", `${pShown.word} / ${cShown.word}`);
    check("a question in the challenge is the question of Choices", unlike(pQuestion, cQuestion).length === 0, unlike(pQuestion, cQuestion).join("; "));
    const feedbackDiff = unlike(placeless(pAnswered), placeless(cAnswered));
    check("and so is the feedback with the phrase and Next (the right option is in a random place on each device)", feedbackDiff.length === 0, feedbackDiff.join("; "));

    // The progress row is in one place in both formats.
    const row = (m) => ["progress", "btn-close", "progress-count", "bar", "btn-mute", "mute-key"].map((name) => `${name}: ${m[name]}`).join("; ");
    check("the progress row is in the same place on a Card, on its back, on a question and on the feedback", new Set([cFront, cBack, cQuestion, cAnswered].map(row)).size === 1, [cFront, cBack, cQuestion, cAnswered].map(row).join("\n"));
    check("and where Practice has it", row(pFrontOld) === row(cFront), `${row(pFrontOld)}\n${row(cFront)}`);
    await quiet(practice.errors);
    await quiet(choices.errors);
    await quiet(challenge.errors);
  });
}

// =================================================== Choices is unavailable

await run("Fewer than 4 translations: the whole challenge is Cards", async (open) => {
  // Five words, three translations: two new words, three reviewed ones.
  const sheet = createSheet({
    words: words([
      fresh("la casa"),
      fresh("el perro", { translation: "house" }),
      reviewed("el gato"),
      reviewed("el libro", { translation: "cat" }),
      reviewed("la flor"),
    ]),
  });
  const T = translations(sheet);
  const { page, errors } = await open({ sheet });
  const before = await home(page);
  check("Home: Choices is disabled, the challenge is 5 words", before.choices === false && same(before.button, ["Daily challenge", "5 words"]), JSON.stringify(before));
  await start(page);
  const seen = await play(page, T, { miss: missOnce("la casa", "el gato") });
  const order = seen.map((s) => `${s.word}:${s.format === "cards" ? "C" : "Q"}${s.tag ? "+tag" : ""}${s.knew ? "" : " ✗"}`).join(", ");
  note(`shown: ${order}`);
  check("seven answers, every one on a Card", seen.length === 7 && seen.every((s) => s.format === "cards"), order);
  const firstOf = (word) => seen.find((s) => s.word === word);
  const againOf = (word) => seen.filter((s) => s.word === word)[1];
  check("the never-reviewed words carry the tag", firstOf("la casa").tag === "NEW WORD" && firstOf("el perro").tag === "NEW WORD", order);
  check("the reviewed words do not", ["el gato", "el libro", "la flor"].every((w) => firstOf(w).tag === null), order);
  check("a returning word has no tag, also the one that was new", againOf("la casa")?.tag === null && againOf("el gato")?.tag === null, order);
  const end = await doneToHome(page);
  check("it ends on the finish screen — and after Done Home, done for today", end.screen === "finish" && same((await home(page)).panel, ["✓ Daily challenge", "Done for today"]));
  await quiet(errors);
});

// =============================================================== the counter

for (const [size, viewport] of SIZES) {
  await run(`The counter (${size})`, async (open) => {
    const sheet = createSheet({ words: mixed10() });
    const T = translations(sheet);
    const { page, errors } = await open({ sheet, viewport });
    await start(page);
    const first = await view(page);
    check("it starts at 0 / 10 with an empty bar", first.counter === "0 / 10" && first.bar === 0, `${first.counter}, bar ${first.bar}`);

    // The first two words are missed, the others answered right.
    const seen = [];
    const texts = [first.counter];
    for (let i = 0; i < 12; i += 1) {
      const result = await answer(page, T, i >= 2);
      seen.push(result);
      const now = await view(page);
      if (now.counter) texts.push(now.counter);
    }
    const w = await watched(page);
    const after = (i) => (seen[i].format === "choices" ? seen[i].feedback : null);

    check('a miss keeps the count and adds "· 1 TO REPEAT"', texts[1] === "0 / 10 · 1 TO REPEAT", texts[1]);
    check('a second miss: "· 2 TO REPEAT"', texts[2] === "0 / 10 · 2 TO REPEAT", texts[2]);
    const rising = texts.slice(3, 11);
    check(
      "each right answer adds one, and the two words stay to repeat: 1 / 10 · 2 TO REPEAT … 8 / 10 · 2 TO REPEAT",
      same(rising, [1, 2, 3, 4, 5, 6, 7, 8].map((n) => `${n} / 10 · 2 TO REPEAT`)),
      rising.join(" | "),
    );
    check("the two missed words come back as questions", seen[10].format === "choices" && seen[11].format === "choices" && seen[10].word === seen[0].word && seen[11].word === seen[1].word, `${seen[10].word}, ${seen[11].word}`);
    check('the first of them answered right: the suffix goes down, "9 / 10 · 1 TO REPEAT"', after(10)?.counter === "9 / 10 · 1 TO REPEAT", after(10)?.counter);
    check('the last answer reads "10 / 10": the suffix is gone, the bar is full', after(11)?.counter === "10 / 10" && after(11)?.bar === 1, `${after(11)?.counter}, bar ${after(11)?.bar}`);
    check("its feedback stays until Next: the question is still on screen, answered, with Next", after(11)?.screen.startsWith("card[") && after(11).answered && after(11).next, JSON.stringify(after(11)));
    const fractions = seen.map((s, i) => (s.format === "choices" ? [s.feedback.counter, s.feedback.bar] : null)).filter(Boolean);
    check("the bar is the same fraction as the count", fractions.every(([text, bar]) => Math.abs(bar - Number(text.split(" / ")[0]) / 10) < 0.002), JSON.stringify(fractions));

    // When the counter changed: at the pick for a question, with the next
    // word for a card.
    const atAnswer = seen.map((s, i) => {
      // The i-th answer: the change of the counter that follows its key.
      const key = s.format === "choices" ? w.input.filter((e) => ["1", "2", "3", "4"].includes(e.key) && e.t > w.appeared[i].t)[0] : w.input.filter((e) => ["1", "2"].includes(e.key) && e.t > w.appeared[i].t)[0];
      const change = w.counter.find((c) => c.t >= key.t);
      const next = w.appeared[i + 1];
      return { format: s.format, ms: change ? change.t - key.t : null, withNext: change && next ? Math.abs(change.t - next.t) < 5 : null };
    });
    const questions = atAnswer.filter((a) => a.format === "choices");
    const cards = atAnswer.filter((a) => a.format === "cards");
    check("on a question the counter changes at the pick, while the feedback is on screen", questions.length > 0 && questions.every((a) => a.ms !== null && a.ms < 50), JSON.stringify(questions));
    check(`on a card it changes together with the next word (${FADE_MS} ms later)`, cards.length > 0 && cards.every((a) => a.withNext === true && a.ms >= FADE_MS - 20), JSON.stringify(cards));

    await doneToHome(page);
    await quiet(errors);
  });
}

await run("The counter fits one line of the phone's progress row", async (open) => {
  const sheet = createSheet({ words: mixed10() });
  const T = translations(sheet);
  const { page, errors } = await open({ sheet });
  await start(page);
  const plain = await page.evaluate(() => document.getElementById("progress-count").getBoundingClientRect().height);
  await answer(page, T, false);
  await answer(page, T, false);
  const withSuffix = await page.evaluate(() => {
    const el = document.getElementById("progress-count");
    const range = document.createRange();
    range.selectNodeContents(el);
    return { height: el.getBoundingClientRect().height, lines: range.getClientRects().length, text: el.innerText };
  });
  check('"0 / 10 · 2 TO REPEAT" is one line, as high as "0 / 10"', withSuffix.text === "0 / 10 · 2 TO REPEAT" && withSuffix.lines === 1 && withSuffix.height === plain, JSON.stringify({ plain, ...withSuffix }));
  await quiet(errors);
});

// ============================================================ the last word

for (const [how, act] of [
  ["Enter", (page) => page.keyboard.press("Enter")],
  ["Space", (page) => page.keyboard.press("Space")],
  ["the Next button", (page) => page.click("#btn-next")],
  ["a tap on the card", (page) => tapCard(page)],
]) {
  await run(`The last word is a question: ${how} leads on`, async (open) => {
    // Nothing new, goal 1: the one word is a question.
    const sheet = createSheet({ words: words(OLD5.map((w) => reviewed(w))), settings: goal(1), activity: activity(...WEEK) });
    const T = translations(sheet);
    const { page, errors } = await open({ sheet });
    check('Home: "1 word"', same((await home(page)).button, ["Daily challenge", "1 word"]), JSON.stringify((await home(page)).button));
    await start(page);
    await ready(page);
    const shown = await view(page);
    check("the word is a question, the counter reads 0 / 1", shown.format === "choices" && shown.counter === "0 / 1", JSON.stringify(shown));
    await page.keyboard.press(String(shown.options.indexOf(T[shown.word]) + 1));
    await page.waitForSelector("#btn-next:not([hidden])");
    await sleep(400);
    const feedback = await view(page);
    check("the right pick finishes the day, and the feedback stays: 1 / 1, a full bar, Next", feedback.screen.startsWith("card[") && feedback.answered && feedback.counter === "1 / 1" && feedback.bar === 1 && feedback.next, JSON.stringify(feedback));
    await until(() => dayRow(sheet)?.[3] === "1", { what: "the finished day to be written" }).catch(() => {});
    check("the day is written as done at the pick, not at Next", same(dayRow(sheet), [TODAY, "1", "1", "1"]), JSON.stringify(dayRow(sheet)));
    await act(page);
    const end = await doneToHome(page).catch(() => null);
    const after = await home(page);
    check(
      `${how}: the finish screen — and after Done Home, done for today, streak 5`,
      end?.screen === "finish" && after.screen === "home" && same(after.panel, ["✓ Daily challenge", "Done for today"]) && after.count === "5",
      JSON.stringify({ end, after }),
    );
    await quiet(errors);
  });
}

// ================================================== leaving and continuing

await run("✕ at 4 correct, and Continue", async (open) => {
  const sheet = createSheet({ words: mixed10(), activity: activity(...WEEK) });
  const T = translations(sheet);
  const { page, errors } = await open({ sheet });
  await start(page);
  // One miss, then four right answers.
  const seen = [];
  seen.push(await answer(page, T, false));
  for (let i = 0; i < 4; i += 1) seen.push(await answer(page, T, true));
  await ready(page);
  const shown = await view(page);
  check("after one miss and four right answers the counter reads 4 / 10 · 1 TO REPEAT", shown.counter === "4 / 10 · 1 TO REPEAT" && shown.bar === 0.4, `${shown.counter}, bar ${shown.bar}`);
  await until(() => dayRow(sheet)?.[2] === "4", { what: "the fourth right answer to be written" }).catch(() => {});
  const dayWrites = sheet.writes.filter(isActivity);
  check("the sheet's row for today reads: goal 10, correct 4, not done", same(dayRow(sheet), [TODAY, "10", "4", ""]), JSON.stringify(dayRow(sheet)));
  check(
    "written by one append and three updates of A:C — column D is not touched",
    dayWrites.length === 4 && dayWrites[0].method === "POST" && dayWrites.slice(1).every((w) => w.method === "PUT" && /^Activity!A\d+:C\d+$/.test(w.range)),
    dayWrites.map(line).join(", "),
  );
  check("the miss wrote nothing to Activity: four writes for four right answers", same(dayWrites.map((w) => w.values[0][2]), [1, 2, 3, 4]), JSON.stringify(dayWrites.map((w) => w.values)));

  await until(() => sheet.writes.filter(isWords).length === 5, { what: "the five grades to be written" }).catch(() => {});
  const reads = sheet.requests.length;
  const untouched = OLD5.includes(shown.word) ? ["1", "1", "0", "2026-12-02", "3", "2026-12-05"] : ["", "", "", "", "", ""];
  await page.click("#btn-close");
  const back = await home(page);
  check("✕ returns Home at once", back.screen === "home" && back.session.length === 0, JSON.stringify(back));
  check('Home reads "Continue · 4 / 10"', same(back.button, ["Daily challenge", "Continue · 4 / 10"]), JSON.stringify(back.button));
  await sleep(400);
  // Home warms the clips of the next first word; it reads nothing else.
  const sent = sheet.requests.slice(reads).filter((request) => !request.target.startsWith("Drive clip"));
  check("from memory: the sheet is not read again", sent.length === 0, JSON.stringify(sent));
  check(`the word on screen (${shown.word}) was dropped ungraded: five grades were written, not six, and its row is as it was`, sheet.writes.filter(isWords).length === 5 && same(stats(sheet, shown.word), untouched), `${sheet.writes.filter(isWords).length} grades; ${JSON.stringify(stats(sheet, shown.word))}`);

  await start(page);
  const again = await view(page);
  check("Continue starts at 4 / 10 with nothing to repeat", again.counter === "4 / 10" && again.bar === 0.4, `${again.counter}, bar ${again.bar}`);
  await page.click("#btn-close");

  // The same after starting the app again: the count comes from the sheet.
  await page.reload();
  await onHome(page);
  await watch(page);
  check('after a reload Home still reads "Continue · 4 / 10"', same((await home(page)).button, ["Daily challenge", "Continue · 4 / 10"]), JSON.stringify((await home(page)).button));
  await start(page, "Enter");
  check("and Enter continues at 4 / 10", (await view(page)).counter === "4 / 10", (await view(page)).counter);
  const rest = await play(page, T);
  check("six more right answers finish it", rest.length === 6, String(rest.length));
  await doneToHome(page);
  await until(() => dayRow(sheet)?.[3] === "1", { what: "the finished day to be written" }).catch(() => {});
  check("the row for today now reads: goal 10, correct 10, done 1", same(dayRow(sheet), [TODAY, "10", "10", "1"]), JSON.stringify(dayRow(sheet)));
  check("there is one row for today", sheet.tabs.Activity.filter((row) => row[0] === TODAY).length === 1);
  await quiet(errors);
});

await run("Finishing the day", async (open) => {
  const sheet = createSheet({ words: mixed10(), activity: activity(...WEEK) });
  const T = translations(sheet);
  const { page, errors } = await open({ sheet, viewport: WEB });
  check("before: streak 4, today open", (await home(page)).count === "4" && (await home(page)).today.includes("open"), JSON.stringify(await home(page)));
  await start(page, "Space");
  await play(page, T);
  // Done by its key: no button has the focus when Enter and Space are
  // pressed on Home below.
  const end = await doneToHome(page, { by: "Enter" });
  const after = await home(page);
  check(
    "after the tenth right answer: the finish screen — and after Done Home shows done today: the panel, no button",
    end.screen === "finish" && same(after.panel, ["✓ Daily challenge", "Done for today"]) && after.button === null,
    JSON.stringify({ end, after }),
  );
  check("the streak went up to 5 and today's mark is done, before anything is read again", after.count === "5" && after.today.includes("done"), JSON.stringify(after));
  await until(() => dayRow(sheet)?.[3] === "1", { what: "the finished day to be written" }).catch(() => {});
  const dayWrites = sheet.writes.filter(isActivity);
  check("today's row: goal 10, correct 10, done 1", same(dayRow(sheet), [TODAY, "10", "10", "1"]), JSON.stringify(dayRow(sheet)));
  check(
    "ten writes: an append, eight updates of A:C, and the finishing one of A:D with done = 1",
    dayWrites.length === 10 &&
      dayWrites[0].method === "POST" &&
      dayWrites.slice(1, 9).every((w) => /^Activity!A\d+:C\d+$/.test(w.range)) &&
      /^Activity!A\d+:D\d+$/.test(dayWrites[9].range) &&
      same(dayWrites[9].values, [[TODAY, 10, 10, 1]]),
    dayWrites.map(line).join(", "),
  );
  for (const key of ["Enter", "Space"]) {
    await page.keyboard.press(key);
    await sleep(250);
    check(`${key} on Home does nothing now`, (await screen(page)) === "home", await screen(page));
  }
  check("ten grades were written to Words", sheet.writes.filter(isWords).length === 10, String(sheet.writes.filter(isWords).length));
  await quiet(errors);
});

// ================================================ small vocabulary, goal of 1

await run("A vocabulary of 3 words", async (open) => {
  const sheet = createSheet({ words: three() });
  const T = translations(sheet);
  const { page, errors } = await open({ sheet });
  check('Home: "3 words"', same((await home(page)).button, ["Daily challenge", "3 words"]), JSON.stringify((await home(page)).button));
  await start(page);
  check("the counter starts at 0 / 3", (await view(page)).counter === "0 / 3", (await view(page)).counter);
  const one = await answer(page, T, true, { how: "taps" });
  const two = await answer(page, T, true, { how: "taps" });
  const before = await view(page);
  check("two right answers: 2 / 3, still in the session", before.counter === "2 / 3" && before.screen.startsWith("card["), JSON.stringify(before));
  // The last word is a card: "Knew it" leads on directly.
  await ready(page);
  await tapCard(page);
  await revealed(page);
  await page.click("#btn-right");
  const end = await finish(page); // read at once, with no wait
  if (end.screen === "finish") await doneToHome(page);
  const at = await home(page);
  check(
    'the third "Knew it" finishes the day: the finish screen follows directly — and after Done Home, done for today',
    end.screen === "finish" && end.session.length === 0 && at.screen === "home" && same(at.panel, ["✓ Daily challenge", "Done for today"]) && at.session.length === 0,
    JSON.stringify({ end, at }),
  );
  check("all three were Cards (Choices is unavailable)", [one, two, before].every((s) => s.format === "cards"));
  await until(() => dayRow(sheet)?.[3] === "1", { what: "the finished day to be written" }).catch(() => {});
  check("today's row: goal 3, correct 3, done 1", same(dayRow(sheet), [TODAY, "3", "3", "1"]), JSON.stringify(dayRow(sheet)));
  await sleep(300);
  check("no part of the session comes back after the fade time", (await home(page)).session.length === 0 && (await view(page)).fading.length === 0);
  await quiet(errors);
});

await run("A goal of 1", async (open) => {
  const sheet = createSheet({ words: mixed10(), settings: goal(1) });
  const T = translations(sheet);
  const { page, errors } = await open({ sheet });
  check('Home: "1 word"', same((await home(page)).button, ["Daily challenge", "1 word"]), JSON.stringify((await home(page)).button));
  await start(page);
  check("the counter starts at 0 / 1", (await view(page)).counter === "0 / 1", (await view(page)).counter);
  const missed = await answer(page, T, false);
  const shown = await view(page);
  check('a miss: 0 / 1 · 1 TO REPEAT, and the same word comes back as a question', shown.counter === "0 / 1 · 1 TO REPEAT" && shown.word === missed.word && shown.format === "choices" && shown.tag === null, JSON.stringify(shown));
  await play(page, T);
  await doneToHome(page);
  check("the first right answer finishes the day", same((await home(page)).panel, ["✓ Daily challenge", "Done for today"]), JSON.stringify(await home(page)));
  await until(() => dayRow(sheet)?.[3] === "1", { what: "the finished day to be written" }).catch(() => {});
  check("today's row: goal 1, correct 1, done 1 — one write, an append", same(dayRow(sheet), [TODAY, "1", "1", "1"]) && sheet.writes.filter(isActivity).length === 1, JSON.stringify(dayRow(sheet)));
  await quiet(errors);
});

// ================================================================ nothing due

await run("Nothing due", async (open) => {
  const names = [...OLD5, "la casa"];
  const sheet = createSheet({ words: words(names.map((w) => later(w))) });
  const T = translations(sheet);
  const { page, errors } = await open({ sheet });
  const before = await home(page);
  check('Home: "Nothing due", and still the challenge with 6 words', before.status.startsWith("Nothing due") && same(before.button, ["Daily challenge", "6 words"]), JSON.stringify(before));
  await start(page);
  const first = await view(page);
  check("the challenge starts and shows a word, 0 / 6", first.screen.startsWith("card[") && first.counter === "0 / 6", JSON.stringify(first));
  const seen = await play(page, T);
  check("it serves all six words, as questions (they were reviewed before)", seen.length === 6 && new Set(seen.map((s) => s.word)).size === 6 && seen.every((s) => s.format === "choices"), seen.map((s) => s.word).join(", "));
  await doneToHome(page);
  check("and can be finished", same((await home(page)).panel, ["✓ Daily challenge", "Done for today"]));
  await until(() => sheet.writes.filter(isWords).length === 6, { what: "the six grades" }).catch(() => {});
  check("reviewing ahead is graded by the normal rules: interval 14 → 30, due 30 days from today", names.every((w) => same(stats(sheet, w), ["5", "5", "0", TODAY, "30", "2027-01-08"])), JSON.stringify(stats(sheet, names[0])));
  await quiet(errors);
});

// ============================================== no answer for the first 300 ms

/** Run `steps` and return the page's times around it: what the watcher
 *  noted from now on. */
async function during(page, steps) {
  const from = await page.evaluate(() => performance.now());
  await steps();
  const w = await watched(page);
  return {
    appeared: w.appeared.filter((e) => e.t >= from),
    input: w.input.filter((e) => e.t >= from),
    counter: w.counter.filter((e) => e.t >= from),
  };
}
const centre = async (page, selector) => {
  const box = await page.locator(selector).boundingBox();
  return [box.x + box.width / 2, box.y + box.height / 2];
};

for (const [size, viewport] of SIZES) {
  await run(`A double tap on "Knew it" does not answer the next question (${size})`, async (open) => {
    const sheet = createSheet({ words: pair(), settings: goal(2) });
    const { page, errors } = await open({ sheet, viewport });
    await startWith(page, "cards"); // "la casa" on a card; the question "el gato" is next
    await tapCard(page);
    await revealed(page);
    await ready(page);
    const [x, y] = await centre(page, "#btn-right");
    const log = await during(page, async () => {
      await page.mouse.dblclick(x, y); // two taps in one place
      await page.waitForFunction(() => document.getElementById("word-front").textContent === "el gato");
      // A third tap, on an option, as soon as the question is there.
      const [ox, oy] = await centre(page, "#options .opt:nth-child(2)");
      await page.mouse.click(ox, oy);
    });
    const appearedAt = log.appeared[0]?.t;
    const taps = log.input.filter((e) => e.click);
    const early = taps.filter((e) => e.t > appearedAt).map((e) => Math.round(e.t - appearedAt));
    await sleep(500);
    const shown = await view(page);
    check("the first tap grades the card: the question follows, 1 / 2", shown.word === "el gato" && shown.format === "choices" && shown.counter === "1 / 2", JSON.stringify(shown));
    check("the second tap, during the fade, answered nothing", taps.length === 3 && taps[1].t < appearedAt, JSON.stringify(taps.map((e) => Math.round(e.t - appearedAt))));
    check(`a tap on an option ${early[0]} ms after the question appeared (inside the first ${DELAY_MS} ms) answered nothing`, early.length === 1 && early[0] < DELAY_MS && !shown.answered && !shown.next, JSON.stringify({ early, answered: shown.answered }));
    check("one grade was written: the card's", sheet.writes.filter(isWords).length === 1 && sheet.writes.filter(isWords)[0].range === `Words!G${wordRow(sheet, "la casa")}:L${wordRow(sheet, "la casa")}`, sheet.writes.filter(isWords).map(line).join(", "));
    // The same tap, later, is an answer.
    await ready(page);
    const [ox, oy] = await centre(page, "#options .opt:nth-child(2)");
    await page.mouse.click(ox, oy);
    await page.waitForSelector("#btn-next:not([hidden])").catch(() => {});
    check(`after ${DELAY_MS} ms the same tap picks the option`, (await view(page)).answered);
    await quiet(errors);
  });
}

await run("A held 2 does not answer the next question", async (open) => {
  const sheet = createSheet({ words: pair(), settings: goal(2) });
  const { page, errors } = await open({ sheet, viewport: WEB });
  await startWith(page, "cards");
  await page.keyboard.press("Space");
  await revealed(page);
  await ready(page);
  const log = await during(page, async () => {
    await page.keyboard.down("2"); // "Knew it" …
    for (let i = 0; i < 16; i += 1) {
      await sleep(50);
      await page.keyboard.down("2"); // … and the key stays down: it repeats
    }
  });
  const appearedAt = log.appeared[0]?.t;
  const repeats = log.input.filter((e) => e.key === "2" && e.repeat && e.t > appearedAt).map((e) => Math.round(e.t - appearedAt));
  const shown = await view(page);
  check("the first press grades the card: the question follows, 1 / 2", shown.word === "el gato" && shown.format === "choices" && shown.counter === "1 / 2", JSON.stringify(shown));
  check(
    `the key repeated ${repeats.length} times on the question, up to ${repeats.at(-1)} ms after it appeared — past the ${DELAY_MS} ms — and never picked option 2`,
    repeats.length >= 5 && repeats.at(-1) > DELAY_MS + 50 && !shown.answered && !shown.next,
    JSON.stringify({ repeats, answered: shown.answered }),
  );
  await page.keyboard.up("2");
  await page.keyboard.press("2");
  await page.waitForSelector("#btn-next:not([hidden])").catch(() => {});
  const picked = await page.evaluate(() => [...document.querySelectorAll("#options .opt")].map((o) => o.classList.contains("correct") || o.classList.contains("wrong")));
  check("released and pressed again, 2 picks option 2", (await view(page)).answered && picked[1] === true, JSON.stringify(picked));
  await quiet(errors);
});

// ------------------------------------------------ a held key does not reveal

/** Hold a key: a key-down, the repeat delay, then a repeat every `every`
 *  ms until `total` ms have passed. The key stays down. These are key
 *  events with the repeat flag, not a finger on a keyboard. */
async function hold(page, key, { delay = 500, every = 33, total = 2000 } = {}) {
  const from = Date.now();
  await page.keyboard.down(key);
  await sleep(delay);
  while (Date.now() - from < total) {
    await page.keyboard.down(key); // the key is down already: a repeat
    await sleep(every);
  }
}

/** Note every Space the page gets, after the app has handled it: whether
 *  its default action (scrolling) was prevented, and where the page is. */
const watchSpace = (page) =>
  page.evaluate(() => {
    window.__space = [];
    // On window: the app's handler, on document, has run by then.
    window.addEventListener("keydown", (e) => {
      if (e.key !== " ") return;
      window.__space.push({ t: performance.now(), repeat: e.repeat, prevented: e.defaultPrevented, scrolled: document.querySelector(".stage").scrollTop + window.scrollY });
    });
  });

/**
 * Space is pressed and held where it leads on to a Card — on Home, or on
 * Next of a question. The checks both places share: the Card stays on its
 * front, its word plays to the end, nothing is graded, the page does not
 * scroll, and a new press reveals the Card.
 */
async function heldSpace(page, sheet, { where, counter, word = null }) {
  await watchSpace(page);
  await take(page);
  const ears = listener(page);
  const writes = sheet.writes.length;
  const appearances = (await watched(page)).appeared.length;

  await hold(page, "Space");
  const shown = await view(page);
  const w = await watched(page);
  const spaces = await page.evaluate(() => window.__space);
  const card = w.appeared.at(-1);
  const repeats = spaces.filter((e) => e.repeat && e.t > card.t).map((e) => Math.round(e.t - card.t));
  check(
    `${where}: the press leads on to a Card — on its front, at ${counter}`,
    w.appeared.length === appearances + 1 && !spaces[0].repeat && shown.format === "cards" && shown.screen === `card[${shown.word}]:front` && shown.counter === counter && (word === null || shown.word === word),
    JSON.stringify(shown),
  );
  check(
    `the key stays down and repeats ${repeats.length} times on the Card, up to ${repeats.at(-1)} ms after it appeared: the Card stays on its front`,
    repeats.length >= 20 && repeats.at(-1) > 1200 && !shown.back && !shown.grades && shown.hint && shown.fading.length === 0,
    JSON.stringify({ repeats: repeats.length, last: repeats.at(-1), back: shown.back, grades: shown.grades, fading: shown.fading }),
  );
  check(
    "the page does not scroll: the default action of every Space was prevented",
    spaces.every((e) => e.prevented && e.scrolled === 0),
    JSON.stringify(spaces.filter((e) => !e.prevented || e.scrolled !== 0).slice(0, 3)),
  );

  // The word's clip: started when the Card appeared, and not cut off.
  const [clip, phraseClip] = sheet.tabs.Words[wordRow(sheet, shown.word) - 1].slice(12, 14);
  const ended = (e) => e.k === "audio" && e.n === 1 && e.ev === "ended" && e.clip === clip;
  await until(async () => (await ears.pull()).some(ended), { timeout: 4000, what: "the word's clip to end" }).catch(() => {});
  const log = await ears.pull();
  const end = log.find(ended);
  const cuts = log.filter((e) => e.k === "audio" && e.n === 1 && e.ev === "pause() cuts" && e.clip === clip);
  check(
    `its word plays to the end (${clip}, ${clipLength(sheet, clip)} ms), and nothing else is heard`,
    same(sounds(log), [clip]) && Boolean(end) && cuts.length === 0 && Math.abs(end.at * 1000 - clipLength(sheet, clip)) < 100,
    `${sounds(log).join(", ")}; ended at ${end?.at} s; ${cuts.length} cuts`,
  );
  const still = await view(page);
  check(
    "nothing was graded: the same Card on its front, the counter as it was, no write to the sheet",
    still.screen === shown.screen && !still.back && still.counter === counter && sheet.writes.length === writes && (await watched(page)).appeared.length === appearances + 1,
    `${still.screen} ${still.counter}; ${sheet.writes.slice(writes).map(line).join(", ")}`,
  );

  // The key is released: a new press is a reveal.
  await page.keyboard.up("Space");
  await page.keyboard.press("Space");
  const press = (await page.evaluate(() => window.__space)).at(-1);
  await page.waitForFunction(() => !document.getElementById("card-back").hidden).catch(() => {});
  const after = Math.round((await page.evaluate(() => performance.now())) - press.t);
  await revealed(page).catch(() => {});
  const back = await view(page);
  check(
    `released and pressed again, Space reveals the Card: its back is there ${after} ms after the press`,
    !press.repeat && press.prevented && back.screen === `card[${shown.word}]:back` && back.grades && after < 400,
    `${back.screen}, ${after} ms`,
  );
  await until(async () => sounds(await ears.pull()).length >= 2, { what: "the phrase" }).catch(() => {});
  check(`and its phrase plays (${phraseClip})`, same(sounds(await ears.pull()), [clip, phraseClip]), sounds(await ears.pull()).join(", "));
}

for (const [size, viewport] of SIZES) {
  await run(`A held Space does not reveal the Card that follows (${size})`, async (open) => {
    // On Home. Every word is new, so the first word is a Card.
    const fromHome = createSheet({ words: words(NEW5.map((w) => fresh(w))) });
    const first = await open({ sheet: fromHome, viewport });
    await heldSpace(first.page, fromHome, { where: "Space held on Home", counter: "0 / 5" });
    await quiet(first.errors);

    // On Next of a question: "el gato" is asked, the Card "la casa" follows.
    const fromNext = createSheet({ words: pair(), settings: goal(2) });
    const T = translations(fromNext);
    const second = await open({ sheet: fromNext, viewport });
    await startWith(second.page, "choices");
    await ready(second.page);
    const question = await view(second.page);
    await second.page.keyboard.press(String(question.options.indexOf(T[question.word]) + 1));
    await second.page.waitForSelector("#btn-next:not([hidden])");
    await until(() => fromNext.writes.filter(isWords).length === 1 && fromNext.writes.filter(isActivity).length === 1, { what: "the pick to be written" }).catch(() => {});
    await heldSpace(second.page, fromNext, { where: "Space held on Next of a question", counter: "1 / 2", word: "la casa" });
    await quiet(second.errors);
  });
}

await run("A held Space: the challenge beside Practice", async (open) => {
  // The same keys on two devices, Cards only: Space reveals a card and
  // stays down, 2 grades it, and Space repeats on the card that follows.
  const fixture = () => createSheet({ words: three() });
  const practice = await open({ sheet: fixture(), viewport: WEB });
  const challenge = await open({ sheet: fixture(), viewport: WEB });
  await practice.page.click("#btn-cards");
  await onCard(practice.page);
  await start(challenge.page);
  const after = {};
  for (const [name, { page }] of [
    ["Practice", practice],
    ["the challenge", challenge],
  ]) {
    await ready(page);
    await page.keyboard.down("Space"); // reveals the first card, and stays down
    await revealed(page);
    await ready(page);
    await nextWord(page, () => page.keyboard.press("2"));
    await settled(page);
    const front = await view(page);
    for (let i = 0; i < 10; i += 1) {
      await page.keyboard.down("Space"); // a repeat
      await sleep(33);
    }
    await sleep(2 * FADE_MS + 100);
    after[name] = { front, now: await view(page), repeats: (await watched(page)).input.filter((e) => e.key === "Space" && e.repeat).length };
    await page.keyboard.up("Space");
  }
  const { front, now, repeats } = after["the challenge"];
  check(`the challenge: ${repeats} repeats on the second card leave it on its front`, repeats === 10 && !front.back && !now.back && !now.grades && now.word === front.word && now.counter === "1 / 3", JSON.stringify(now));
  const was = after.Practice;
  check(`Practice is as it was: there the repeat reveals the second card`, was.repeats === 10 && !was.front.back && was.now.back && was.now.grades && was.now.word === was.front.word, JSON.stringify(was.now));
  await challenge.page.keyboard.press("Space");
  await revealed(challenge.page).catch(() => {});
  check("the challenge: a new press reveals it", (await view(challenge.page)).back && (await view(challenge.page)).grades);
  await quiet(practice.errors);
  await quiet(challenge.errors);
});

await run("Reveal is immediate; a grade inside the 300 ms is not taken", async (open) => {
  const sheet = createSheet({ words: three() }); // Cards only
  const { page, errors } = await open({ sheet, viewport: WEB });
  await start(page);
  await page.keyboard.press("Space");
  await revealed(page);
  await ready(page);
  const firstWord = (await view(page)).word;
  const log = await during(page, async () => {
    await page.keyboard.press("2"); // grade the first card
    await page.waitForFunction((word) => document.getElementById("word-front").textContent !== word, firstWord);
    await page.keyboard.press("Space"); // the next card: reveal at once …
    await page.keyboard.press("2"); // … and grade at once
    await page.keyboard.press("ArrowRight");
  });
  const appearedAt = log.appeared[0].t;
  const since = (key) => log.input.filter((e) => e.key === key && e.t > appearedAt).map((e) => Math.round(e.t - appearedAt));
  await sleep(450);
  const shown = await view(page);
  check(`Space ${since("Space")[0]} ms after the card appeared reveals it`, since("Space")[0] < DELAY_MS && shown.back && shown.grades, JSON.stringify(shown));
  check(
    `2 after ${since("2")[0]} ms and → after ${since("ArrowRight")[0]} ms (inside the first ${DELAY_MS} ms) grade nothing: the same card, 1 / 3`,
    since("2")[0] < DELAY_MS && since("ArrowRight")[0] < DELAY_MS && shown.word === log.appeared[0].word && shown.counter === "1 / 3" && log.appeared.length === 1,
    JSON.stringify({ shown: shown.word, counter: shown.counter, appeared: log.appeared.length }),
  );
  check("one grade was written", sheet.writes.filter(isWords).length === 1, String(sheet.writes.filter(isWords).length));
  await page.keyboard.press("2");
  await settled(page);
  check("later the same key grades the card: 2 / 3", (await view(page)).counter === "2 / 3", (await view(page)).counter);

  // ✕ and the mute switch are not held either.
  const third = (await view(page)).word;
  await ready(page);
  await page.keyboard.press("Space");
  await revealed(page);
  const [cx, cy] = await centre(page, "#btn-close");
  const appearances = (await watched(page)).appeared.length;
  await page.keyboard.press("1"); // a miss: the last word comes back at once
  const fast = await during(page, async () => {
    await page.waitForFunction((n) => window.__w.appeared.length > n, appearances);
    await page.keyboard.press("m");
    await page.mouse.click(cx, cy);
  });
  const cameBack = (await watched(page)).appeared.at(-1);
  const ms = (e) => Math.round(e.t - cameBack.t);
  const m = fast.input.find((e) => e.key === "m");
  const x = fast.input.find((e) => e.click === "btn-close");
  check(`the missed word (${third}) came back; M ${ms(m)} ms later mutes`, cameBack.word === third && ms(m) < DELAY_MS && (await audioState(page)).pressed === "true", JSON.stringify(await audioState(page)));
  check(`✕ ${ms(x)} ms later leaves`, ms(x) < DELAY_MS && (await screen(page)) === "home", await screen(page));
  await quiet(errors);
});

await run("Two presses within the fade: no word is answered twice or skipped", async (open) => {
  const sheet = createSheet({ words: three() }); // Cards only
  const { page, errors } = await open({ sheet, viewport: WEB });
  await start(page);
  await page.keyboard.press("Space");
  await revealed(page);
  await ready(page);
  const cardLog = await during(page, async () => {
    await page.keyboard.press("2");
    await page.keyboard.press("2"); // a second press, within the fade
    await page.keyboard.press("ArrowLeft");
    await settled(page);
  });
  const keys = cardLog.input.filter((e) => e.key);
  const shown = await view(page);
  check(
    `a card: the second grade key ${Math.round(keys[1].t - keys[0].t)} ms after the first (within the ${FADE_MS} ms fade) grades nothing — the next card is on its front, 1 / 3`,
    keys[1].t - keys[0].t < FADE_MS && keys[2].t - keys[0].t < FADE_MS && shown.counter === "1 / 3" && !shown.back && cardLog.appeared.length === 1,
    JSON.stringify({ counter: shown.counter, back: shown.back, appeared: cardLog.appeared.length }),
  );
  await sleep(300);
  check("one grade was written", sheet.writes.filter(isWords).length === 1, String(sheet.writes.filter(isWords).length));
  await quiet(errors);

  // A question: Next twice.
  const second = createSheet({ words: words(OLD5.map((w) => reviewed(w))), settings: goal(3) });
  const T = translations(second);
  const other = await open({ sheet: second, viewport: WEB });
  await start(other.page);
  await ready(other.page);
  const question = await view(other.page);
  await other.page.keyboard.press(String(question.options.indexOf(T[question.word]) + 1));
  await other.page.waitForSelector("#btn-next:not([hidden])");
  const nextLog = await during(other.page, async () => {
    await other.page.keyboard.press("Space");
    await other.page.keyboard.press("Enter"); // Next again, within the fade
    await other.page.keyboard.press("Space");
    await settled(other.page);
    await sleep(300);
  });
  const presses = nextLog.input.filter((e) => e.key);
  const now = await view(other.page);
  check(
    `a question: Next three times within ${Math.round(presses[2].t - presses[0].t)} ms shows the next question once — its options are not drawn again`,
    presses[2].t - presses[0].t < FADE_MS && nextLog.appeared.length === 1 && now.counter === "1 / 3" && !now.answered,
    JSON.stringify({ appeared: nextLog.appeared.length, counter: now.counter }),
  );
  // The last word: Next pressed three times must lead on once.
  await answer(other.page, T, true);
  await ready(other.page);
  const last = await view(other.page);
  await other.page.keyboard.press(String(last.options.indexOf(T[last.word]) + 1));
  await other.page.waitForSelector("#btn-next:not([hidden])");
  check("the third right pick: 3 / 3, with the feedback", (await view(other.page)).counter === "3 / 3" && (await view(other.page)).answered, (await view(other.page)).counter);
  await take(other.page); // the page's log from here on: the three presses
  await other.page.keyboard.press("Enter");
  await other.page.keyboard.press("Enter");
  await other.page.keyboard.press("Space");
  await onHome(other.page).catch(() => {});
  await sleep(300);
  // The screen each press arrived on, before the app handled it.
  const arrivedOn = (await take(other.page)).filter((e) => e.k === "input" && e.ev.startsWith("key ")).map((e) => e.screen);
  note("the finish screen takes a new press as Done at any moment: the second press is Done there and the third arrives on Home. The writes below say that the day was finished once");
  check(
    "the last Next, pressed three times: the first leads on to the finish screen, the second is Done there, the third does nothing — Home, done for today, and nothing else started",
    same(arrivedOn, [`card[${last.word}]:back`, "finish", "home"]) && same((await home(other.page)).panel, ["✓ Daily challenge", "Done for today"]) && (await screen(other.page)) === "home",
    JSON.stringify({ arrivedOn, home: await home(other.page) }),
  );
  await until(() => second.writes.filter(isActivity).length === 3, { what: "the day's writes" }).catch(() => {});
  await sleep(200);
  check("three grades and three writes of the day reached the sheet, no more", second.writes.filter(isWords).length === 3 && second.writes.filter(isActivity).length === 3, second.writes.map(line).join(", "));
  await quiet(other.errors);
});

// ====================================================== the fade as one unit

/** Start noting, every few ms, what is on show below the progress row and
 *  how opaque it is, and where the progress row is. */
function startSampling(page) {
  return page.evaluate(() => {
    const $ = (id) => document.getElementById(id);
    const parts = { card: $("card"), options: $("options"), next: $("btn-next"), grades: $("grades"), keys: $("keys") };
    const row = [$("progress"), $("btn-close"), document.querySelector("#progress .bar"), $("btn-mute")];
    const rect = (el) => {
      const r = el.getBoundingClientRect();
      return [r.left, r.top, r.width, r.height].map((n) => Math.round(n * 100) / 100).join(",");
    };
    const samples = (window.__samples = []);
    const tick = () => {
      const shown = {};
      for (const [name, el] of Object.entries(parts)) {
        if (el.getClientRects().length > 0) shown[name] = Number(getComputedStyle(el).opacity);
      }
      samples.push({
        t: performance.now(),
        // What is on screen: the word, its face, and the parts on show.
        state: `${$("word-front").textContent} ${$("card-back").hidden ? "front" : "back"}${$("card").classList.contains("answered") ? " answered" : ""}: ${Object.keys(shown).join("+")}`,
        shown,
        row: row.map(rect).join(" | "),
      });
    };
    tick();
    window.__sampler = setInterval(tick, 4);
  });
}
const stopSampling = (page) =>
  page.evaluate(() => {
    clearInterval(window.__sampler);
    return window.__samples;
  });

/** Sample one switch: start, do `act`, wait until it is over. */
async function sampled(page, act) {
  await startSampling(page);
  await sleep(40);
  await act();
  await sleep(2.5 * FADE_MS + 120);
  return stopSampling(page);
}

/** What the samples of one switch say, as text for each fault. */
function unitFaults(samples) {
  const faults = [];
  const states = [];
  for (const s of samples) if (states.at(-1) !== s.state) states.push(s.state);
  if (states.length !== 2) faults.push(`expected one switch, saw: ${states.join(" → ")}`);
  const swap = samples.findIndex((s) => s.state !== samples[0].state);
  const spread = (s) => Math.max(...Object.values(s.shown)) - Math.min(...Object.values(s.shown));
  const level = (s) => Math.max(...Object.values(s.shown));
  const uneven = samples.filter((s) => spread(s) > 0.02);
  if (uneven.length > 0) faults.push(`parts at different opacity in ${uneven.length} samples, e.g. ${JSON.stringify(uneven[0].shown)}`);
  if (level(samples[0]) !== 1) faults.push(`not opaque at the start: ${JSON.stringify(samples[0].shown)}`);
  if (level(samples.at(-1)) !== 1 || spread(samples.at(-1)) !== 0) faults.push(`not opaque at the end: ${JSON.stringify(samples.at(-1).shown)}`);
  if (swap > 0) {
    const before = samples[swap - 1];
    const after = samples[swap];
    if (level(before) > 0.25) faults.push(`the old word was still visible when it was replaced: ${JSON.stringify(before.shown)}`);
    if (level(after) > 0.25) faults.push(`a part of the new word appeared at once: ${JSON.stringify(after.shown)}`);
  }
  const fadingOut = samples.slice(0, Math.max(swap, 0)).filter((s) => level(s) < 0.9).length;
  const fadingIn = samples.slice(Math.max(swap, 0)).filter((s) => level(s) < 0.9).length;
  if (fadingOut < 3 || fadingIn < 3) faults.push(`too few samples to tell: ${fadingOut} while fading out, ${fadingIn} while fading in`);
  if (new Set(samples.map((s) => s.row)).size !== 1) faults.push(`the progress row moved: ${[...new Set(samples.map((s) => s.row))].join("  →  ")}`);
  return { faults, states, swap, samples: samples.length };
}

for (const [size, viewport] of SIZES) {
  await run(`The switch fades as one unit (${size})`, async (open) => {
    const fixture = () => createSheet({ words: pair(), settings: goal(2) });
    const { page, sheet, errors } = await open({ sheet: fixture(), viewport });
    const other = await open({ sheet: fixture(), viewport });
    const T = translations(sheet);
    const web = size === "web";

    // One device: the question first, then the Card.
    await startWith(page, "choices");
    await ready(page);
    const question = await view(page);
    await page.keyboard.press(String(question.options.indexOf(T[question.word]) + 1));
    await page.waitForSelector("#btn-next:not([hidden])");
    const toCard = unitFaults(await sampled(page, () => page.keyboard.press("Space")));
    note(`question → Card: ${toCard.states.join("  →  ")} (${toCard.samples} samples)`);
    check("question → Card: the card, the options and Next fade out together, and the Card fades in", toCard.faults.length === 0 && toCard.states[0].endsWith("card+options+next") && toCard.states[1].endsWith("front: card"), toCard.faults.join("; ") || toCard.states.join(" → "));

    // The Card is revealed: its back and the grading row come together.
    const reveal = unitFaults(await sampled(page, () => page.keyboard.press("Space")));
    note(`reveal: ${reveal.states.join("  →  ")} (${reveal.samples} samples)`);
    check(`reveal: the front fades out, the back and the grading row${web ? " with its key captions" : ""} fade in together`, reveal.faults.length === 0 && reveal.states[1].endsWith(web ? "back: card+grades+keys" : "back: card+grades"), reveal.faults.join("; ") || reveal.states.join(" → "));

    // The other device: the Card first, then the question.
    await startWith(other.page, "cards");
    await other.page.keyboard.press("Space");
    await revealed(other.page);
    await ready(other.page);
    const toQuestion = unitFaults(await sampled(other.page, () => other.page.keyboard.press("2")));
    note(`Card → question: ${toQuestion.states.join("  →  ")} (${toQuestion.samples} samples)`);
    check(
      `Card → question: the card and the grading row${web ? " with its key captions" : ""} fade out together, the question and its options fade in together`,
      toQuestion.faults.length === 0 && toQuestion.states[0].endsWith(web ? "back: card+grades+keys" : "back: card+grades") && toQuestion.states[1].endsWith("front: card+options"),
      toQuestion.faults.join("; ") || toQuestion.states.join(" → "),
    );
    check("no part of the old word is on screen beside the new one, and the progress row does not move", [toCard, reveal, toQuestion].every((r) => r.states.length === 2 && !r.faults.some((f) => f.includes("progress row"))));
    await quiet(errors);
    await quiet(other.errors);
  });
}

// ============================================== graded exactly as in Practice

await run("Stats and due dates are written as in Practice", async (open) => {
  const fixture = () => createSheet({ words: words([fresh("la casa"), fresh("el perro"), reviewed("el gato"), reviewed("el libro", { interval: 7, shown: 5, right: 3, wrong: 2 })]) });
  const practice = await open({ sheet: fixture() });
  const challenge = await open({ sheet: fixture() });
  const T = translations(practice.sheet);
  const plan = missOnce("el perro", "el libro"); // each missed once, then known

  await practice.page.click("#btn-cards");
  await onCard(practice.page);
  const inPractice = await play(practice.page, T, { miss: plan });
  await start(challenge.page);
  const inChallenge = await play(challenge.page, T, { miss: plan });
  check("six answers on each device; the challenge asked the reviewed words as questions", inPractice.length === 6 && inChallenge.length === 6 && inChallenge.some((s) => s.format === "choices") && inPractice.every((s) => s.format === "cards"), `${inPractice.length} / ${inChallenge.length}`);
  await until(() => practice.sheet.writes.filter(isWords).length === 6 && challenge.sheet.writes.filter(isWords).length === 6, { what: "six grades on each sheet" }).catch(() => {});

  /** The values written to each word's range, in order. */
  const perWord = (sheet) => Object.fromEntries(Object.keys(T).map((word) => [word, sheet.writes.filter((w) => w.range === `Words!G${wordRow(sheet, word)}:L${wordRow(sheet, word)}`).map((w) => w.values)]));
  check("every grade went to the word's own range, Words!G:L, on both", practice.sheet.writes.filter(isWords).every((w) => /^Words!G\d+:L\d+$/.test(w.range)) && challenge.sheet.writes.filter(isWords).every((w) => /^Words!G\d+:L\d+$/.test(w.range)));
  check("word by word, the challenge wrote the values Practice wrote", same(perWord(practice.sheet), perWord(challenge.sheet)), `Practice ${JSON.stringify(perWord(practice.sheet))}\nchallenge ${JSON.stringify(perWord(challenge.sheet))}`);
  check("the Words tab is the same on both sheets", same(practice.sheet.tabs.Words, challenge.sheet.tabs.Words));
  check('"el libro" (missed, then known; interval 7): shown 7, right 4, wrong 3, reviewed today, interval 1, due tomorrow', same(stats(challenge.sheet, "el libro"), ["7", "4", "3", TODAY, "1", "2026-12-10"]), JSON.stringify(stats(challenge.sheet, "el libro")));
  check('"la casa" (new, known): shown 1, right 1, wrong 0, reviewed today, interval 1, due tomorrow', same(stats(challenge.sheet, "la casa"), ["1", "1", "0", TODAY, "1", "2026-12-10"]), JSON.stringify(stats(challenge.sheet, "la casa")));
  check("Practice wrote nothing to Activity; the challenge wrote the day", practice.sheet.writes.filter(isActivity).length === 0 && same(dayRow(challenge.sheet), [TODAY, "4", "4", "1"]), JSON.stringify(dayRow(challenge.sheet)));
  await quiet(practice.errors);
  await quiet(challenge.errors);
});

// ===================================================== a sitting past midnight

await run("A sitting across midnight counts for the day it started", async (open) => {
  const sheet = createSheet({ words: words([fresh("la casa"), fresh("el perro"), reviewed("el gato"), reviewed("el libro"), reviewed("la flor")]), settings: goal(3) });
  const T = translations(sheet);
  const { page, context, errors } = await open({ sheet, now: `${TODAY}T23:58:00` });
  await start(page);
  await answer(page, T, true);
  await context.clock.setSystemTime("2026-12-10T00:03:00"); // the next day
  const rest = await play(page, T);
  await doneToHome(page);
  await until(() => dayRow(sheet)?.[3] === "1", { what: "the finished day to be written" }).catch(() => {});
  check("the answers after midnight went to the row of the day the sitting started", rest.length === 2 && same(dayRow(sheet), [TODAY, "3", "3", "1"]) && dayRow(sheet, "2026-12-10") === null, JSON.stringify(sheet.tabs.Activity));
  await until(() => sheet.writes.filter(isWords).length === 3, { what: "three grades" }).catch(() => {});
  const graded = sheet.tabs.Words.slice(1).filter((row) => row[9] !== "" && row[9] !== "2026-12-02");
  check("and were graded for that day: reviewed on it, due from it", graded.length === 3 && graded.every((row) => row[9] === TODAY), JSON.stringify(graded.map((row) => row.slice(6, 12))));
  const after = await home(page);
  check("Home shows the real today: yesterday done, a streak of 1, today's challenge not started", after.count === "1" && after.today.includes("open") && same(after.button, ["Daily challenge", "3 words"]), JSON.stringify(after));
  await quiet(errors);
});

// ====================================================================== sound

/** The page's audio log from one point on: `pull()` adds what is new and
 *  returns everything since the mark. */
function listener(page) {
  const log = [];
  return {
    async pull() {
      log.push(...(await take(page)));
      return log;
    },
    /** Forget everything before the last entry that matches. */
    async from(match) {
      await this.pull();
      const at = log.findLastIndex(match);
      if (at > 0) log.splice(0, at);
    },
  };
}
const CLIPS = { "la casa": ["w1", "p1"], "el gato": ["w2", "p2"] };

for (const firstFormat of ["cards", "choices"]) {
  await run(`Sound on: the word when it appears, the phrase on ${firstFormat === "cards" ? "reveal" : "the pick"} — a ${firstFormat === "cards" ? "Card" : "question"} first`, async (open) => {
    const sheet = createSheet({ words: pair(), settings: goal(2) });
    const T = translations(sheet);
    const { page, errors } = await open({ sheet });
    check("Chrome's autoplay policy is active (a play() without a gesture is refused)", (await page.evaluate(() => window.__control)) === "NotAllowedError", await page.evaluate(() => window.__control));
    const ears = listener(page);
    await startWith(page, firstFormat);
    await ears.from((e) => e.k === "input" && e.ev === "click btn-challenge");
    const heard = async () => sounds(await ears.pull());
    const order = firstFormat === "cards" ? ["la casa", "el gato"] : ["el gato", "la casa"];
    const expected = [];

    for (const word of order) {
      const [wordClip, phraseClip] = CLIPS[word];
      expected.push(wordClip);
      await until(async () => same(await heard(), expected), { what: `the word clip of ${word}` }).catch(() => {});
      check(`"${word}" appears: its word plays (${wordClip}), with no further gesture`, same(await heard(), expected) && (await view(page)).word === word, (await heard()).join(", "));
      await ready(page);
      const shown = await view(page);
      if (shown.format === "cards") {
        await page.keyboard.press("Space");
        expected.push(phraseClip);
        await until(async () => same(await heard(), expected), { what: `the phrase clip of ${word}` }).catch(() => {});
        check(`revealed: its phrase plays (${phraseClip})`, same(await heard(), expected), (await heard()).join(", "));
        await revealed(page);
        await page.keyboard.press("2");
      } else {
        await page.keyboard.press(String(shown.options.indexOf(T[word]) + 1));
        expected.push(phraseClip);
        await until(async () => same(await heard(), expected), { what: `the phrase clip of ${word}` }).catch(() => {});
        check(`picked: its phrase plays (${phraseClip}), with the feedback`, same(await heard(), expected), (await heard()).join(", "));
        await page.keyboard.press("Space");
      }
    }
    await onFinish(page);
    await sleep(500);
    const atFinish = await audioState(page);
    await doneToHome(page);
    await sleep(500);
    const state = await audioState(page);
    const silent = (s) => !s.playing && !s.speaking;
    check(
      "the day is finished: the finish screen is silent, Home after Done is silent, and nothing else was heard",
      atFinish.screen === "finish" && silent(atFinish) && state.screen === "home" && silent(state) && same(await heard(), expected),
      `${JSON.stringify(atFinish)} ${JSON.stringify(state)} ${(await heard()).join(", ")}`,
    );
    const startClick = (await ears.pull()).find((e) => e.k === "input" && e.ev === "click btn-challenge");
    const firstPlaying = (await ears.pull()).find((e) => e.k === "audio" && e.n === 1 && e.ev === "playing" && e.clip === CLIPS[order[0]][0]);
    check(`the first word started ${firstPlaying.t - startClick.t} ms after the tap on Home: Home had warmed its clip`, firstPlaying.t - startClick.t < 400 && sheet.clips.fetched.includes(CLIPS[order[0]][0]));
    await quiet(errors);
  });
}

await run("Muted: the challenge is silent, speaker buttons still play", async (open) => {
  const sheet = createSheet({ words: pair(), settings: goal(2) });
  const T = translations(sheet);
  const { page, errors } = await open({ sheet });
  await page.evaluate(() => localStorage.setItem("iv-flash-cards.autoplay-muted", "1"));
  await page.reload();
  await onHome(page);
  await watch(page);
  await take(page);
  await startWith(page, "cards");
  check("the switch shows muted", (await audioState(page)).pressed === "true");
  await sleep(600);
  const quietStart = (await take(page)).filter((e) => e.k !== "input");
  check("a muted challenge makes no audio or speech call when it starts", quietStart.length === 0, JSON.stringify(quietStart));
  await page.click("#speak-word-front");
  const ears = listener(page);
  await until(async () => sounds(await ears.pull()).length > 0, { what: "the speaker tap" }).catch(() => {});
  check("a tap on the word's speaker plays it, and does not reveal the card", same(sounds(await ears.pull()), ["w1"]) && !(await view(page)).back, sounds(await ears.pull()).join(", "));
  await page.keyboard.press("m"); // sound on, then off again: the switch works in a challenge
  check("M switches sound on", (await audioState(page)).pressed === "false");
  await page.keyboard.press("m"); // muted again: this stops the tapped clip
  await sleep(300);
  await take(page);
  await play(page, T);
  await doneToHome(page);
  await sleep(500);
  const rest = sounds(await take(page));
  check("both words answered while muted: nothing was heard", rest.length === 0, rest.join(", "));
  await quiet(errors);
});

for (const [name, format] of [
  ["a grade", "cards"],
  ["Next", "choices"],
]) {
  await run(`✕ during the fade after ${name} leaves Home silent`, async (open) => {
    const sheet = createSheet({ words: pair(), settings: goal(2) });
    const T = translations(sheet);
    const { page, errors } = await open({ sheet });
    const ears = listener(page);
    await startWith(page, format);
    await ready(page);
    const shown = await view(page);
    if (format === "cards") {
      await page.keyboard.press("Space");
      await revealed(page);
    } else {
      await page.keyboard.press(String(shown.options.indexOf(T[shown.word]) + 1));
      await page.waitForSelector("#btn-next:not([hidden])");
    }
    await sleep(350);
    const [x, y] = await centre(page, "#btn-close");
    await ears.pull();
    const log = await during(page, async () => {
      await page.keyboard.press(format === "cards" ? "2" : "Space"); // the word leaves: the fade starts
      await page.mouse.click(x, y); // ✕
    });
    await ears.from((e) => e.k === "input" && e.ev === "click btn-close");
    const key = log.input.find((e) => e.key);
    const close = log.input.find((e) => e.click === "btn-close");
    check(`✕ came ${Math.round(close.t - key.t)} ms after ${name}, inside the ${FADE_MS} ms fade`, close.t - key.t < FADE_MS, `${close.t - key.t}`);
    const at = await home(page);
    check('Home is on show at once, with "Continue · 1 / 2"', at.screen === "home" && same(at.button, ["Daily challenge", "Continue · 1 / 2"]), JSON.stringify(at));
    await sleep(700);
    const after = await home(page);
    const state = await audioState(page);
    const w = await watched(page);
    check("when the fade's time is up nothing renders: no word appeared, no part of the session on Home", after.session.length === 0 && w.appeared.every((e) => e.t < key.t), JSON.stringify(after.session));
    check("and nothing plays", sounds(await ears.pull()).length === 0 && !state.playing && !state.speaking, `${sounds(await ears.pull()).join(", ")} ${JSON.stringify(state)}`);
    check("no part is left faded", (await view(page)).fading.length === 0, (await view(page)).fading.join(", "));
    // The next session opens as usual.
    await start(page);
    await sleep(300);
    const again = await view(page);
    const opacity = await page.evaluate(() => getComputedStyle(document.getElementById("card")).opacity);
    check("Continue opens the remaining word, visible, at 1 / 2", again.counter === "1 / 2" && opacity === "1" && again.word !== shown.word, `${again.word} ${again.counter} opacity ${opacity}`);
    await quiet(errors);
  });
}

// ============================================================ writes failing

await run("Writes failing, then working again", async (open) => {
  const fixture = () => createSheet({ words: words([fresh("la casa"), fresh("el perro"), reviewed("el gato"), reviewed("el libro")]), activity: activity(...WEEK) });
  const sheet = fixture();
  const T = translations(sheet);
  const { page, context, errors } = await open({ sheet });
  const stored = (key) => page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? "[]"), key);
  const before = sheet.tabs.Words.map((row) => [...row]);
  const plan = missOnce("el perro");

  sheet.failWrites(503);
  await start(page);
  const first = await answer(page, T, !plan(await view(page), []));
  const shown = await page.waitForSelector("#banner:not([hidden])", { timeout: 5000 }).then(() => true, () => false);
  check("the first answer cannot be saved: the banner shows, above the progress row", shown && (await view(page)).screen.startsWith("card["), JSON.stringify(await view(page)));
  const seen = [first, ...(await play(page, T, { miss: (v, s) => plan(v, [first, ...s]) }))];
  const end = await doneToHome(page);
  const after = await home(page);
  check(
    "answers keep working: five answers, the finish screen — and after Done the day is finished on Home",
    seen.length === 5 && end.screen === "finish" && same(after.panel, ["✓ Daily challenge", "Done for today"]) && after.count === "5",
    JSON.stringify({ end, after }),
  );
  check("the banner is still there on the finish screen, and on Home", end.banner && after.banner);
  check("nothing reached the sheet", sheet.writes.length === 0 && same(sheet.tabs.Words, before) && dayRow(sheet) === null, sheet.writes.map(line).join(", "));
  await until(async () => (await stored("iv-flash-cards.pending-activity.stub-sheet"))[0]?.correct === 4, { what: "the last write of the day to fail" }).catch(() => {});
  const pendingWords = await stored("iv-flash-cards.pending-writes.stub-sheet");
  const pendingDay = await stored("iv-flash-cards.pending-activity.stub-sheet");
  check("the four words are kept as pending writes", same(pendingWords.map((e) => e.rowIndex).sort(), [2, 3, 4, 5]), JSON.stringify(pendingWords));
  check("and the finished day: goal 4, correct 4, done", pendingDay.length === 1 && pendingDay[0].date === TODAY && pendingDay[0].goal === 4 && pendingDay[0].correct === 4 && pendingDay[0].done === true, JSON.stringify(pendingDay));

  sheet.failWrites(false);
  await context.clock.runFor(RETRY_MS); // the retry timers come due
  await until(() => sheet.writes.filter(isWords).length === 4 && dayRow(sheet)?.[3] === "1", { what: "the pending writes to be sent again" }).catch(() => {});
  check("when writes work again the day is saved: goal 4, correct 4, done 1", same(dayRow(sheet), [TODAY, "4", "4", "1"]), JSON.stringify(dayRow(sheet)));

  // The same answers on a device whose writes never failed.
  const control = await open({ sheet: fixture() });
  await start(control.page);
  await play(control.page, T, { miss: plan });
  await until(() => control.sheet.writes.filter(isWords).length === 5 && dayRow(control.sheet)?.[3] === "1", { what: "the control's writes" }).catch(() => {});
  check("and every word: the Words tab is what it is when no write fails", same(sheet.tabs.Words, control.sheet.tabs.Words), JSON.stringify(sheet.tabs.Words.map((row) => row.slice(6, 12))));
  const hidden = await page.waitForSelector("#banner", { state: "hidden", timeout: 5000 }).then(() => true, () => false);
  check("the banner disappears", hidden);
  check("nothing is left pending", same(await stored("iv-flash-cards.pending-writes.stub-sheet"), []) && same(await stored("iv-flash-cards.pending-activity.stub-sheet"), []));
  await quiet(errors);
  await quiet(control.errors);
});

// ==================================================== Home's draw is the one used

await run("The word Home warmed is the first word of the challenge", async (open) => {
  let matches = 0;
  for (let round = 0; round < 3; round += 1) {
    const sheet = createSheet({ words: mixed10() });
    const { page } = await open({ sheet });
    await sleep(400);
    // Home warms the first card of Practice ("el gato": due longest) and
    // the first word of the set it drew.
    // Home is rendered more than once while the app opens, and draws each
    // time: the last draw is the one kept.
    const warmed = new Set(sheet.clips.fetched.map((id) => sheet.tabs.Words.findIndex((row) => row.slice(12, 16).includes(id))).map((row) => sheet.tabs.Words[row][0]));
    const fetched = sheet.clips.fetched.length;
    await start(page);
    const first = (await view(page)).word;
    await sleep(200);
    // Home may be rendered more than once while the app opens, and each
    // render draws a set and warms its first word (architecture.md, Flow).
    // What must hold is that the challenge starts with a word Home warmed,
    // and that no clip was downloaded twice (issue #131).
    const twice = sheet.clips.fetched.filter((id, i) => sheet.clips.fetched.indexOf(id) !== i);
    const ok = warmed.has(first) && twice.length === 0;
    if (ok) matches += 1;
    note(`round ${round + 1}: Home warmed ${[...warmed].join(", ")}; the challenge started with ${first}${twice.length ? `; fetched twice: ${[...new Set(twice)].join(", ")}` : ""}${sheet.clips.fetched.slice(fetched).some((id) => sheet.tabs.Words[wordRow(sheet, first) - 1].includes(id)) ? " — and fetched its clips again" : ""}`);
  }
  check("three starts on three devices of a 10-word set: each began with a word whose clips Home had fetched, and no clip was fetched twice", matches === 3, `${matches} of 3`);
});

// ========================================================= Practice as before

/** A fingerprint of what a session screen looks like (see measureSession). */
const look = async (page) => fingerprint(placeless(await measure(page)));

for (const [size, viewport] of SIZES) {
  await run(`Practice as before — Cards (${size})`, async (open) => {
    const four = NEW5.slice(0, 4);
    const sheet = createSheet({ words: words(four.map((w) => fresh(w))) });
    const { page, errors } = await open({ sheet, viewport });
    const looks = [];
    const at = async () => {
      const v = await view(page);
      return `${v.screen} ${v.counter}`;
    };
    await page.click("#btn-cards");
    await onCard(page);
    let shown = await view(page);
    check("Cards opens the first due word: its front, the reveal hint, the counter 1 / 4, an empty bar", shown.screen === "card[la casa]:front" && shown.hint && !shown.grades && shown.options === null && shown.counter === "1 / 4" && shown.bar === 0, JSON.stringify(shown));
    check("no tag on the card of a new word", shown.tag === null);
    looks.push(await look(page));

    await page.keyboard.press("Space");
    await revealed(page);
    shown = await view(page);
    check("Space reveals: the back with the grading row", shown.screen === "card[la casa]:back" && shown.grades && !shown.hint, JSON.stringify(shown));
    looks.push(await look(page));
    await nextWord(page, () => page.keyboard.press("1"));
    shown = await view(page);
    check("1 grades \"Didn't know\": the next card, 2 / 5, the bar at one fifth", shown.screen === "card[el perro]:front" && shown.counter === "2 / 5" && shown.bar === 0.2, `${shown.screen} ${shown.counter} bar ${shown.bar}`);

    // Space, then 2 at once, on a card that has just appeared: Practice
    // takes the grade with no hold.
    const quick = await during(page, () =>
      nextWord(page, async () => {
        await page.keyboard.press("Space");
        await page.keyboard.press("2");
      }),
    );
    const cardAt = (await watched(page)).appeared.filter((e) => e.word === "el perro").at(-1).t;
    const gradeAfter = Math.round(quick.input.find((e) => e.key === "2").t - cardAt);
    check(`Space and 2 at once — 2 came ${gradeAfter} ms after the card appeared — grade "Knew it": the next card, 3 / 5`, gradeAfter < DELAY_MS && (await at()) === "card[el sol]:front 3 / 5", `${await at()}, ${gradeAfter} ms`);

    // The fade of Practice covers the card only.
    await page.keyboard.press("Space");
    await revealed(page);
    const samples = await sampled(page, () => page.keyboard.press("ArrowRight"));
    const cardOnly = samples.filter((s) => s.shown.card < 0.6 && s.shown.grades === 1);
    const others = samples.filter((s) => Object.entries(s.shown).some(([name, opacity]) => name !== "card" && opacity !== 1));
    check("→ grades \"Knew it\": 4 / 5", (await at()) === "card[la mesa]:front 4 / 5", await at());
    check("the fade covers the card and nothing else: the grading row stays opaque until it is gone", cardOnly.length >= 2 && others.length === 0, `${cardOnly.length} samples with the card faded beside an opaque grading row; ${others.length} with another part faded (${samples.length} samples)`);
    check("the progress row does not move", new Set(samples.map((s) => s.row)).size === 1);

    await page.keyboard.press("Space");
    await revealed(page);
    await nextWord(page, () => page.keyboard.press("ArrowLeft"));
    check("← grades \"Didn't know\": the first missed word comes back, 5 / 6", (await at()) === "card[la casa]:front 5 / 6", await at());

    await tapCard(page);
    await revealed(page);
    await nextWord(page, () => page.click("#btn-right"));
    check("a tap on the card reveals, a tap on \"Knew it\" grades: 6 / 6", (await at()) === "card[la mesa]:front 6 / 6", await at());
    await tapCard(page);
    await revealed(page);
    await nextWord(page, () => page.click("#btn-wrong"));
    check("a tap on \"Didn't know\" on the last card: it comes back at once, 7 / 7", (await at()) === "card[la mesa]:front 7 / 7", await at());
    await page.keyboard.press("Space");
    await revealed(page);
    await page.keyboard.press("2");
    await page.waitForFunction(() => window.__screen() === "done");
    check("the end screen: 7 reviewed · 4 knew · 3 didn't", (await page.textContent("#done-stats")) === "7 reviewed · 4 knew · 3 didn't", await page.textContent("#done-stats"));
    looks.push(fingerprint(await page.evaluate(() => { const r = document.getElementById("state-done").getBoundingClientRect(); return [r.left, r.top, r.width, r.height, document.getElementById("state-done").innerText]; })));
    await until(() => sheet.writes.length === 7, { what: "seven grades" }).catch(() => {});
    check("seven grades were written to Words, nothing to Activity", sheet.writes.length === 7 && sheet.writes.every(isWords), sheet.writes.map(line).join(", "));
    check(
      "the rows: la casa missed once, la mesa twice, then known; the others known",
      same(four.map((w) => stats(sheet, w).join(" ")), ["2 1 1 2026-12-09 1 2026-12-10", "1 1 0 2026-12-09 1 2026-12-10", "1 1 0 2026-12-09 1 2026-12-10", "3 1 2 2026-12-09 1 2026-12-10"]),
      JSON.stringify(four.map((w) => stats(sheet, w))),
    );
    await page.click("#btn-done");
    await onHome(page);
    check("Done returns Home; the challenge is untouched: 4 words", same((await home(page)).button, ["Daily challenge", "4 words"]), JSON.stringify((await home(page)).button));
    note(`look of the front, the back and the end screen: ${looks.join(" ")}`);
    await quiet(errors);
  });

  await run(`Practice as before — Choices (${size})`, async (open) => {
    const sheet = createSheet({ words: words(OLD5.map((w) => reviewed(w))) });
    const T = translations(sheet);
    const { page, errors } = await open({ sheet, viewport });
    const looks = [];
    const at = async () => {
      const v = await view(page);
      return `${v.screen} ${v.counter}${v.answered ? " answered" : ""}`;
    };
    /** Pick the right option (or the one after it) of the question on screen. */
    const pick = async ({ wrong = false, tap = false } = {}) => {
      const v = await view(page);
      const right = v.options.indexOf(T[v.word]);
      const index = wrong ? (right + 1) % 4 : right;
      if (tap) await page.locator("#options .opt").nth(index).click();
      else await page.keyboard.press(String(index + 1));
      await page.waitForSelector("#btn-next:not([hidden])");
      return { right, index };
    };
    await page.click("#btn-choices");
    await page.waitForSelector("#options:not([hidden])");
    let shown = await view(page);
    check("Choices opens a question: the word, four options, no hint, no grading row, the counter 1 / 5", shown.screen === "card[el gato]:front" && shown.options.length === 4 && shown.options.includes("cat") && !shown.hint && !shown.grades && shown.counter === "1 / 5", JSON.stringify(shown));
    looks.push(await look(page));

    await pick();
    shown = await view(page);
    check("a digit picks: the feedback and Next; the counter still reads 1 / 5", shown.answered && shown.next && shown.counter === "1 / 5", JSON.stringify(shown));
    looks.push(await look(page));

    // Enter is Next — and a digit at once, on the question that has just
    // appeared: Practice takes the pick with no hold.
    await nextWord(page, () => page.keyboard.press("Enter"));
    const quick = await during(page, () => pick());
    const questionAt = (await watched(page)).appeared.at(-1).t;
    const pickAfter = Math.round(quick.input.find((e) => e.key).t - questionAt);
    check(`Enter is Next: the second question, 2 / 5 — and a digit ${pickAfter} ms after it appeared is taken`, pickAfter < DELAY_MS && (await at()) === "card[el libro]:back 2 / 5 answered", `${await at()}, ${pickAfter} ms`);

    await nextWord(page, () => page.keyboard.press("Space"));
    check("Space is Next: 3 / 5", (await at()) === "card[la flor]:front 3 / 5", await at());
    // A wrong pick, by a tap.
    const { right, index } = await pick({ wrong: true, tap: true });
    const marks = await page.evaluate(() => [...document.querySelectorAll("#options .opt")].map((o) => ["correct", "wrong", "faded"].find((c) => o.classList.contains(c))));
    check("a wrong tap: the right option solid, the picked one struck, the others faded", marks[right] === "correct" && marks[index] === "wrong" && marks.filter((m) => m === "faded").length === 2, marks.join(" "));

    // The fade of Practice covers the card only.
    const samples = await sampled(page, () => page.click("#btn-next"));
    const cardOnly = samples.filter((s) => s.shown.card < 0.6 && s.shown.options === 1);
    const others = samples.filter((s) => Object.entries(s.shown).some(([name, opacity]) => name !== "card" && opacity !== 1));
    check("the Next button leads on: 4 / 6 — the missed word will come back", (await at()) === "card[el mar]:front 4 / 6", await at());
    check("the fade covers the card and nothing else: the options stay opaque", cardOnly.length >= 2 && others.length === 0, `${cardOnly.length} samples with the card faded beside opaque options; ${others.length} with another part faded (${samples.length} samples)`);

    await pick({ tap: true });
    await nextWord(page, () => tapCard(page));
    check("a tap on the answered card leads on: 5 / 6", (await at()) === "card[la calle]:front 5 / 6", await at());
    await pick();
    await nextWord(page, () => page.keyboard.press("Space"));
    check("the missed word comes back as the last question: 6 / 6", (await at()) === "card[la flor]:front 6 / 6", await at());
    await pick();
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => window.__screen() === "done");
    check("the end screen: 6 reviewed · 5 knew · 1 didn't", (await page.textContent("#done-stats")) === "6 reviewed · 5 knew · 1 didn't", await page.textContent("#done-stats"));
    await until(() => sheet.writes.length === 6, { what: "six grades" }).catch(() => {});
    check("six grades were written to Words, nothing to Activity", sheet.writes.length === 6 && sheet.writes.every(isWords), sheet.writes.map(line).join(", "));
    check('"la flor" (missed, then known): shown 3, right 2, wrong 1, interval 1', same(stats(sheet, "la flor"), ["3", "2", "1", TODAY, "1", "2026-12-10"]), JSON.stringify(stats(sheet, "la flor")));
    check('"el gato" (known): shown 2, right 2, interval 3 → 7', same(stats(sheet, "el gato"), ["2", "2", "0", TODAY, "7", "2026-12-16"]), JSON.stringify(stats(sheet, "el gato")));
    note(`look of the question and the feedback: ${looks.join(" ")}`);
    await quiet(errors);
  });
}

await run("After a challenge, Practice is still Practice", async (open) => {
  // The challenge leaves nothing behind in the page: no tag, no hold, no
  // faded part.
  const sheet = createSheet({ words: pair(), settings: goal(2) });
  const T = translations(sheet);
  const { page, errors } = await open({ sheet });
  await startWith(page, "cards"); // "la casa" with its tag
  check("the challenge shows the tag", (await view(page)).tag === "NEW WORD");
  await page.keyboard.press("Space");
  await revealed(page);
  await ready(page);
  const [x, y] = await centre(page, "#btn-close");
  await page.keyboard.press("2");
  await page.mouse.click(x, y); // ✕ within the fade
  await onHome(page);

  await page.click("#btn-cards");
  await onCard(page);
  const first = await view(page);
  const drawn = () => page.evaluate(() => ["card", "grades", "options", "btn-next", "keys"].map((id) => getComputedStyle(document.getElementById(id)).opacity).join(" "));
  check("Cards right after ✕ in the fade: a card, with no tag", first.screen === "card[el gato]:front" && first.tag === null && first.hint, JSON.stringify(first));
  await sleep(450);
  check("when the fade's time is up it is still there, and no part is faded", (await view(page)).screen === "card[el gato]:front" && (await view(page)).fading.length === 0 && (await drawn()) === "1 1 1 1 1", `${(await view(page)).screen} ${await drawn()}`);

  // A second Practice session, opened and graded at once.
  await page.click("#btn-close");
  await onHome(page);
  await page.click("#btn-cards");
  await onCard(page);
  const quick = await during(page, async () => {
    await page.keyboard.press("Space");
    await page.keyboard.press("2");
  });
  const keys = quick.input.filter((e) => e.key);
  await until(() => sheet.writes.filter(isWords).length === 2, { what: "the grade of Practice" }).catch(() => {});
  await sleep(400);
  const gato = `Words!G${wordRow(sheet, "el gato")}:L${wordRow(sheet, "el gato")}`;
  check(
    `Space and 2 at once (${Math.round(keys[1].t - keys[0].t)} ms apart) grade the card: Practice has no hold`,
    sheet.writes.filter(isWords).length === 2 && sheet.writes.filter(isWords)[1].range === gato && (await screen(page)) !== "card[el gato]:front",
    `${sheet.writes.filter(isWords).map(line).join(", ")}; ${await screen(page)}`,
  );
  check("every part is opaque, none is left faded", (await drawn()) === "1 1 1 1 1" && (await view(page)).fading.length === 0, await drawn());
  await page.click((await screen(page)) === "done" ? "#btn-done" : "#btn-close");
  await onHome(page);
  await page.click("#btn-choices");
  await page.waitForSelector("#options:not([hidden])");
  const question = await view(page);
  await page.keyboard.press(String(question.options.indexOf(T[question.word]) + 1));
  await page.waitForSelector("#btn-next:not([hidden])").catch(() => {});
  check("Choices: a pick at once is taken", (await view(page)).answered);
  await quiet(errors);
});

// ============================== the button that was clicked gives up the focus

/**
 * Click a control and say what the page looked like when the click had been
 * handled: the screen on show and the element with the keyboard focus. Both
 * are read in the page, inside the same click and after the app's own
 * handler — with no wait, and before Chrome has had a frame in which to
 * take the focus away from a hidden element itself.
 */
async function afterClick(page, selector) {
  await page.evaluate(() => {
    document.addEventListener(
      "click",
      () => {
        const el = document.activeElement;
        window.__afterClick = { screen: window.__screen(), focus: el === document.body ? "body" : el?.id || el?.tagName || null };
      },
      { once: true },
    );
  });
  await page.click(selector);
  return page.evaluate(() => window.__afterClick);
}

await run("A click that starts or leaves a session does not leave the focus on its hidden button", async (open) => {
  // A click leaves the focus on the button, and the button is hidden with
  // its screen. While it kept the focus, Enter in the session also pressed
  // it, and the session started again (issue #132).
  const sheet = createSheet({ words: mixed10() });
  const { page, errors } = await open({ sheet, viewport: WEB });
  const say = (at) => JSON.stringify(at);

  let at = await afterClick(page, "#btn-choices");
  check("a click on Choices: the question is on show and the focus is on body, with no wait", at.screen.startsWith("card[") && at.focus === "body", say(at));
  at = await afterClick(page, "#btn-close");
  check("✕ back to Home: Home is on show and the focus is on body, with no wait", at.screen === "home" && at.focus === "body", say(at));
  at = await afterClick(page, "#btn-challenge");
  check("a click on the Daily challenge button: its first word is on show and the focus is on body, with no wait", at.screen.startsWith("card[") && at.focus === "body", say(at));
  at = await afterClick(page, "#btn-close");
  check("✕ back to Home from the challenge: the focus is on body, with no wait", at.screen === "home" && at.focus === "body", say(at));
  await quiet(errors);
});

await browser.close();
await server.close();
done();
