// Streak block (issue #108, design-system.md "Streak block and day strip"):
// the streak count, its "DAY STREAK" label and the strip of day marks.
// DOM glue only — the texts come from homeflow.js, the numbers from
// activity.js. Used by Home and by the challenge finish screen.

import { weekdayLetter, streakSentence } from "./homeflow.js";

// One class per state of a day (activity.js `strip`); the CSS draws the mark.
const STATES = ["done", "missed", "neutral", "open"];

function element(tag, className, text) {
  const el = document.createElement(tag);
  el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
}

/** Put the block's elements into `root`: count, label, `length` day marks. */
function build(root, length) {
  const stripEl = element("div", "strip");
  for (let i = 0; i < length; i += 1) {
    const day = element("div", "day");
    day.append(element("span", "mark"), element("span", "wd"));
    stripEl.append(day);
  }
  root.replaceChildren(
    element("div", "streak-count"),
    element("div", "streak-label", "day streak"),
    stripEl,
  );
  // One image with one name: the block reads as a single sentence and its
  // parts are not announced one by one.
  root.setAttribute("role", "img");
}

/**
 * Show a streak in `root` (an empty element with the class `streak`; the
 * first call fills it, later calls update it in place).
 *
 * Sets the count, the day marks — one class per state (`done`, `missed`,
 * `neutral`, `open`) and `today` on the last one — with their weekday
 * letters, and the block's accessible name. Keeps no state of its own:
 * what is shown is exactly what was passed in, so a caller can render a
 * "before" and then an "after".
 *
 * @param {HTMLElement} root
 * @param {object} streak
 * @param {number} streak.count activity.js `streak`
 * @param {{weekday: number, state: string}[]} streak.strip activity.js
 *   `strip`: oldest day first, today last
 */
export function renderStreakBlock(root, { count, strip }) {
  if (root.querySelectorAll(".day").length !== strip.length) {
    build(root, strip.length);
  }
  root.querySelector(".streak-count").textContent = String(count);
  root.querySelectorAll(".day").forEach((day, index) => {
    const { weekday, state } = strip[index];
    for (const name of STATES) day.classList.toggle(name, name === state);
    day.classList.toggle("today", index === strip.length - 1);
    day.querySelector(".wd").textContent = weekdayLetter(weekday);
  });
  root.setAttribute("aria-label", streakSentence(count, strip));
}
