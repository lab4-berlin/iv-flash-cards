// Challenge finish screen controller — issue #110 (design/daily-challenge.md
// "The finish screen" and "Saving and warnings", ADR-0010 §6 and §8).
//
// Owns the #state-finish section: Home's column with Home's components —
// the streak block (streakblock.js) and the Practice row, here labelled
// "Keep practicing". app.js shows the section and calls `open(view)` with
// everything the screen shows; this module never reads the vocabulary, the
// days or the clock. Leaving always goes through the injected actions
// (`onDone`, `onCards`, `onChoices`, `onListen`) — this module never touches
// other screens.
//
// The streak moment — the one piece of motion of #101: the block opens in
// the "before" state, and 400 ms later the count and today's mark change to
// the "after" state in one step, with the standard 150 ms fade (out, swap,
// in — as a card does). With reduced motion, or without a before state, the
// block opens in the after state and nothing is scheduled.

import { renderStreakBlock } from "./streakblock.js";

/** How long the block stays in the before state. */
export const STEP_DELAY_MS = 400;

/** The standard fade (design-system.md); the CSS transition has the same
 *  length. */
const FADE_MS = 150;

const $ = (id) => document.getElementById(id);

function prefersReducedMotion() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Wire up the finish screen once.
 *
 * @param {object} deps
 * @param {() => void} deps.onDone leave to Home
 * @param {() => void} deps.onCards start a Cards session — the function
 *   Home's row uses, called inside the tap or key press (audio priming)
 * @param {() => void} deps.onChoices start a Choices session; a no-op
 *   while Choices is unavailable, as on Home
 * @param {() => void} deps.onListen open Listen
 * @param {(day: string) => boolean} deps.isPending true while the save of
 *   that day is waiting to be retried (activitystore.js)
 * @param {(callback: () => void) => () => void} deps.onStatusChange
 *   subscribe to changes of that; calls back at once and returns the
 *   unsubscribe function (activitystore.js)
 * @param {() => boolean} [deps.reducedMotion] whether motion is off;
 *   default: the `prefers-reduced-motion` media query
 * @returns {{open: (view: object) => void}}
 */
export function initFinishScreen({
  onDone,
  onCards,
  onChoices,
  onListen,
  isPending,
  onStatusChange,
  reducedMotion = prefersReducedMotion,
}) {
  const els = {
    screen: $("state-finish"),
    streak: $("finish-streak"),
    warn: $("finish-warn"),
    done: $("finish-done"),
    status: $("finish-status"),
    cards: $("finish-cards"),
    choices: $("finish-choices"),
    choicesCaption: $("finish-choices-caption"),
    listen: $("finish-listen"),
  };

  let isOpen = false;
  let stepTimer = null; // the pending part of the streak moment
  let unsubscribe = null; // from the save status

  /** The screen was left: nothing of it may run or listen any more. */
  function close() {
    if (!isOpen) return;
    isOpen = false;
    clearTimeout(stepTimer);
    stepTimer = null;
    els.streak.classList.remove("fading");
    unsubscribe?.();
    unsubscribe = null;
    document.removeEventListener("keydown", onKey);
  }

  /**
   * Run one of the screen's actions. The screen is left when the action
   * showed another one; an action that did nothing (Choices while it is
   * unavailable) leaves it open.
   */
  function act(action) {
    action();
    if (els.screen.hidden) close();
  }

  /**
   * The streak moment: both parts fade out together, the block is rendered
   * in its after state, both fade back in. Leaving cancels whatever part
   * has not run yet (`close`).
   */
  function scheduleStep(after) {
    stepTimer = setTimeout(() => {
      els.streak.classList.add("fading");
      stepTimer = setTimeout(() => {
        stepTimer = null;
        renderStreakBlock(els.streak, after);
        els.streak.classList.remove("fading");
      }, FADE_MS);
    }, STEP_DELAY_MS);
  }

  // Keyboard (web, per the design): Enter / Space = Done; F / C / L = Cards
  // / Choices / Listen, the letters of Home. Bound only while the screen is
  // open.
  function onKey(event) {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "Enter" || event.key === " ") {
      // A focused button activates natively — don't double-fire. The
      // button that gave the last answer with a click keeps the focus until
      // the browser's next frame although it is hidden: that one does not
      // count.
      const focused = document.activeElement?.closest("button, a");
      if (focused && focused.getClientRects().length > 0) return;
      event.preventDefault(); // don't scroll
      // The key that gave the last answer may still be held (Next is Enter
      // or Space too): only a new press leaves the screen.
      if (!event.repeat) act(onDone);
      return;
    }
    if (event.repeat) return;
    const key = event.key.toLowerCase();
    if (key === "f") act(onCards);
    else if (key === "c") act(onChoices);
    else if (key === "l") act(onListen);
  }

  els.done.addEventListener("click", () => act(onDone));
  els.cards.addEventListener("click", () => act(onCards));
  els.choices.addEventListener("click", () => act(onChoices));
  els.listen.addEventListener("click", () => act(onListen));

  return {
    /**
     * Fill the screen and start it; app.js has just shown the section.
     *
     * @param {object} view
     * @param {string} view.day the day the challenge counted for
     * @param {{count: number, strip: object[]} | null} view.before the
     *   streak block before this challenge, or null to open in the after
     *   state (homeflow.js `finishStreak`)
     * @param {{count: number, strip: object[]}} view.after the streak
     *   block now
     * @param {string} view.status the status line of the Practice row
     * @param {boolean} view.choicesAvailable false disables Choices and
     *   shows its caption
     */
    open({ day, before, after, status, choicesAvailable }) {
      close(); // a second open starts over
      isOpen = true;

      const first = before && !reducedMotion() ? before : after;
      renderStreakBlock(els.streak, first);

      // The Practice row, as Home renders it.
      els.status.textContent = status;
      els.choices.classList.toggle("outline", choicesAvailable);
      els.choices.classList.toggle("disabled", !choicesAvailable);
      els.choices.disabled = !choicesAvailable;
      els.choicesCaption.hidden = choicesAvailable;

      // "Today is not saved yet": shown while the save of the finished day
      // is being retried. The subscription calls back at once.
      unsubscribe = onStatusChange(() => {
        els.warn.hidden = !isPending(day);
      });

      document.addEventListener("keydown", onKey);
      if (first !== after) scheduleStep(after);
    },
  };
}
