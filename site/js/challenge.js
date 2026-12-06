// One sitting of the daily challenge (issue #106, ADR-0010 §5): the queue,
// the count, and the words waiting to be repeated.
// Pure module: no DOM, no network, no clock access. It knows nothing about
// formats, grading, dates or the sheet — the caller supplies the words
// through `draw` and reads the state back.
//
// The queue and "to repeat" live only in memory: a sitting ends with ✕, the
// finish screen, or a reload.

/**
 * Start a sitting.
 *
 * @param {object} options
 * @param {number} options.goal - today's goal.
 * @param {number} [options.correct=0] - words already answered correctly
 *   today (continuing a challenge).
 * @param {(n: number) => Array} options.draw - returns up to `n` words.
 *   Called once at creation with `goal - correct`, and again with what is
 *   left whenever the queue runs out before the goal is reached.
 * @returns {{
 *   current: () => {word: object, returning: boolean} | null,
 *   peek: () => object | null,
 *   answer: (knewIt: boolean) => void,
 *   counter: () => {correct: number, goal: number, toRepeat: number},
 *   finished: () => boolean,
 * }}
 */
export function createChallenge({ goal, correct = 0, draw }) {
  let count = correct;
  let queue = [];
  // Words missed in this sitting and not yet answered correctly. Every one
  // of them is still in the queue.
  const toRepeat = new Set();

  function finished() {
    return count >= goal;
  }

  /** Draw for the places that are left when the queue has run out. */
  function refill() {
    if (queue.length === 0 && !finished()) {
      queue = [...draw(goal - count)];
    }
  }

  /**
   * The word at the head of the queue and whether it is coming back after
   * a miss; null once finished, or when `draw` returned nothing.
   */
  function current() {
    if (finished() || queue.length === 0) return null;
    const word = queue[0];
    return { word, returning: toRepeat.has(word) };
  }

  /** The word after the current one (for warming its audio), or null. */
  function peek() {
    if (finished() || queue.length < 2) return null;
    return queue[1];
  }

  /**
   * Apply an answer to the current word. Correct: the count goes up, the
   * word leaves the queue and "to repeat". Miss: the word moves to the end
   * of the queue and joins "to repeat". A no-op once finished.
   */
  function answer(knewIt) {
    if (finished() || queue.length === 0) return;
    const [word, ...rest] = queue;
    if (knewIt) {
      count += 1;
      toRepeat.delete(word);
      queue = rest;
      refill();
    } else {
      toRepeat.add(word);
      queue = [...rest, word];
    }
  }

  function counter() {
    return { correct: count, goal, toRepeat: toRepeat.size };
  }

  refill();

  return { current, peek, answer, counter, finished };
}

/**
 * The progress-row text: "4 / 10", and with words waiting to be repeated
 * "4 / 10 · 2 to repeat". The separator is U+00B7; the Caption style
 * uppercases the text in CSS.
 */
export function counterText({ correct, goal, toRepeat }) {
  const base = `${correct} / ${goal}`;
  return toRepeat > 0 ? `${base} \u00b7 ${toRepeat} to repeat` : base;
}
