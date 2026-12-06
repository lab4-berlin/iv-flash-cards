import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { createChallenge, counterText } from "../site/js/challenge.js";

const word = (id) => ({ id });

/**
 * A `draw` that hands out the given batches in order (then nothing) and
 * records what it was asked for.
 */
function drawFrom(...batches) {
  const calls = [];
  const draw = (n) => {
    calls.push(n);
    return batches.shift() ?? [];
  };
  return { draw, calls };
}

/** The id of the word on screen, or null. */
const currentId = (challenge) => challenge.current()?.word.id ?? null;

describe("createChallenge", () => {
  test("a fresh sitting starts at 0 / goal and draws once with goal", () => {
    const [a, b, c] = [word("a"), word("b"), word("c")];
    const { draw, calls } = drawFrom([a, b, c]);
    const challenge = createChallenge({ goal: 3, draw });

    assert.deepEqual(calls, [3]);
    assert.deepEqual(challenge.counter(), { correct: 0, goal: 3, toRepeat: 0 });
    assert.equal(challenge.finished(), false);
    assert.deepEqual(challenge.current(), { word: a, returning: false });
    assert.equal(challenge.current().word, a, "the drawn word object itself");
  });

  test("continuing: correct 4, goal 10 → draw(6), counter 4 / 10, nothing to repeat", () => {
    const words = ["a", "b", "c", "d", "e", "f"].map(word);
    const { draw, calls } = drawFrom(words);
    const challenge = createChallenge({ goal: 10, correct: 4, draw });

    assert.deepEqual(calls, [6]);
    assert.deepEqual(challenge.counter(), { correct: 4, goal: 10, toRepeat: 0 });
    assert.equal(counterText(challenge.counter()), "4 / 10");
    assert.equal(challenge.finished(), false);
  });

  test("correct answers only → finished after exactly goal − correct answers", () => {
    const words = ["a", "b", "c", "d", "e", "f"].map(word);
    const { draw, calls } = drawFrom(words);
    const challenge = createChallenge({ goal: 10, correct: 4, draw });

    for (let i = 0; i < 6; i++) {
      assert.equal(challenge.finished(), false, `not finished before answer ${i + 1}`);
      assert.equal(currentId(challenge), words[i].id, "words come in drawn order");
      challenge.answer(true);
      assert.equal(challenge.counter().correct, 4 + i + 1);
    }
    assert.equal(challenge.finished(), true);
    assert.equal(challenge.current(), null);
    assert.deepEqual(challenge.counter(), { correct: 10, goal: 10, toRepeat: 0 });
    assert.deepEqual(calls, [6], "no further draw once finished");
  });

  test("a miss keeps the count, adds one to toRepeat, and the word comes back after the others", () => {
    const [a, b, c] = [word("a"), word("b"), word("c")];
    const challenge = createChallenge({ goal: 3, ...drawFrom([a, b, c]) });

    challenge.answer(false); // a missed
    assert.deepEqual(challenge.counter(), { correct: 0, goal: 3, toRepeat: 1 });

    assert.deepEqual(challenge.current(), { word: b, returning: false });
    challenge.answer(true);
    assert.deepEqual(challenge.current(), { word: c, returning: false });
    challenge.answer(true);

    assert.deepEqual(challenge.current(), { word: a, returning: true });
    assert.deepEqual(challenge.counter(), { correct: 2, goal: 3, toRepeat: 1 });
    assert.equal(challenge.finished(), false);
  });

  test("the returning word answered correctly → count up, toRepeat down", () => {
    const [a, b] = [word("a"), word("b")];
    const challenge = createChallenge({ goal: 2, ...drawFrom([a, b]) });

    challenge.answer(false); // a missed
    challenge.answer(true); // b
    assert.deepEqual(challenge.counter(), { correct: 1, goal: 2, toRepeat: 1 });

    challenge.answer(true); // a, returning
    assert.deepEqual(challenge.counter(), { correct: 2, goal: 2, toRepeat: 0 });
    assert.equal(challenge.finished(), true);
  });

  test("the same word missed twice counts once in toRepeat", () => {
    const [a, b] = [word("a"), word("b")];
    const challenge = createChallenge({ goal: 2, ...drawFrom([a, b]) });

    challenge.answer(false); // a missed
    challenge.answer(false); // b missed
    assert.equal(challenge.counter().toRepeat, 2);
    assert.deepEqual(challenge.current(), { word: a, returning: true });

    challenge.answer(false); // a missed again
    assert.deepEqual(challenge.counter(), { correct: 0, goal: 2, toRepeat: 2 });
    assert.deepEqual(challenge.current(), { word: b, returning: true });
  });

  test("a miss on the only remaining word → the same word is current again", () => {
    const [a, b] = [word("a"), word("b")];
    const { draw, calls } = drawFrom([a, b]);
    const challenge = createChallenge({ goal: 2, draw });

    challenge.answer(true); // a
    assert.deepEqual(challenge.current(), { word: b, returning: false });

    challenge.answer(false);
    assert.deepEqual(challenge.current(), { word: b, returning: true });
    challenge.answer(false);
    assert.deepEqual(challenge.current(), { word: b, returning: true });
    assert.deepEqual(challenge.counter(), { correct: 1, goal: 2, toRepeat: 1 });
    assert.deepEqual(calls, [2], "a miss never draws");

    challenge.answer(true);
    assert.equal(challenge.finished(), true);
  });

  test("the queue running out before the goal → draw is called again with what is left", () => {
    const [a, b, c, d, e] = ["a", "b", "c", "d", "e"].map(word);
    const { draw, calls } = drawFrom([a, b], [c, d, e]);
    const challenge = createChallenge({ goal: 5, draw });
    assert.deepEqual(calls, [5]);

    challenge.answer(true); // a
    assert.deepEqual(calls, [5], "no draw while words are left");
    challenge.answer(true); // b — the queue is empty at 2 / 5
    assert.deepEqual(calls, [5, 3]);

    assert.equal(challenge.finished(), false);
    assert.deepEqual(challenge.current(), { word: c, returning: false });
    challenge.answer(true);
    challenge.answer(true);
    challenge.answer(true);
    assert.equal(challenge.finished(), true);
    assert.deepEqual(calls, [5, 3]);
  });

  test("a second draw may return a word again; it is not returning", () => {
    const [a, b] = [word("a"), word("b")];
    const { draw, calls } = drawFrom([a, b], [a]);
    const challenge = createChallenge({ goal: 3, draw });

    challenge.answer(false); // a missed
    challenge.answer(true); // b
    challenge.answer(true); // a, returning — the queue is empty at 2 / 3
    assert.deepEqual(calls, [3, 1]);
    assert.deepEqual(challenge.current(), { word: a, returning: false });
    assert.deepEqual(challenge.counter(), { correct: 2, goal: 3, toRepeat: 0 });
  });

  test("draw returning [] → current() is null, finished() is false", () => {
    const { draw, calls } = drawFrom([]);
    const challenge = createChallenge({ goal: 3, draw });

    assert.equal(challenge.current(), null);
    assert.equal(challenge.peek(), null);
    assert.equal(challenge.finished(), false);

    challenge.answer(true);
    challenge.answer(false);
    assert.deepEqual(challenge.counter(), { correct: 0, goal: 3, toRepeat: 0 });
    assert.deepEqual(calls, [3], "answering nothing does not draw");
  });

  test("the second draw returning [] → current() is null, the count stays", () => {
    const { draw, calls } = drawFrom([word("a")], []);
    const challenge = createChallenge({ goal: 3, draw });

    challenge.answer(true);
    assert.deepEqual(calls, [3, 2]);
    assert.equal(challenge.current(), null);
    assert.equal(challenge.finished(), false);
    assert.deepEqual(challenge.counter(), { correct: 1, goal: 3, toRepeat: 0 });
  });

  test("answer after finishing changes nothing", () => {
    const [a, b] = [word("a"), word("b")];
    const { draw, calls } = drawFrom([a, b], [word("extra")]);
    const challenge = createChallenge({ goal: 2, draw });
    challenge.answer(true);
    challenge.answer(true);
    assert.equal(challenge.finished(), true);

    challenge.answer(true);
    challenge.answer(false);
    assert.deepEqual(challenge.counter(), { correct: 2, goal: 2, toRepeat: 0 });
    assert.equal(challenge.finished(), true);
    assert.equal(challenge.current(), null);
    assert.equal(challenge.peek(), null);
    assert.deepEqual(calls, [2]);
  });

  test("a sitting created with the goal already reached is finished and draws nothing", () => {
    const { draw, calls } = drawFrom([word("a")]);
    const challenge = createChallenge({ goal: 10, correct: 10, draw });

    assert.equal(challenge.finished(), true);
    assert.equal(challenge.current(), null);
    assert.deepEqual(challenge.counter(), { correct: 10, goal: 10, toRepeat: 0 });
    assert.deepEqual(calls, []);
  });

  test("peek returns the next word, null at the end", () => {
    const [a, b, c] = [word("a"), word("b"), word("c")];
    const challenge = createChallenge({ goal: 3, ...drawFrom([a, b, c]) });

    assert.equal(challenge.peek(), b);
    challenge.answer(true); // a
    assert.equal(challenge.peek(), c);
    challenge.answer(true); // b
    assert.equal(challenge.peek(), null, "c is the last word");
    challenge.answer(true); // c
    assert.equal(challenge.peek(), null, "finished");
  });

  test("peek follows a miss: the missed word is after the others", () => {
    const [a, b] = [word("a"), word("b")];
    const challenge = createChallenge({ goal: 2, ...drawFrom([a, b]) });

    assert.equal(challenge.peek(), b);
    challenge.answer(false); // a missed → queue b, a
    assert.equal(challenge.peek(), a);
  });

  test("does not mutate the array returned by draw", () => {
    const batch = [word("a"), word("b"), word("c")];
    const copy = [...batch];
    const challenge = createChallenge({ goal: 3, draw: () => batch });

    challenge.answer(false);
    challenge.answer(true);
    assert.deepEqual(batch, copy);
  });
});

describe("counterText", () => {
  test("without words to repeat: correct / goal", () => {
    assert.equal(counterText({ correct: 0, goal: 10, toRepeat: 0 }), "0 / 10");
    assert.equal(counterText({ correct: 4, goal: 10, toRepeat: 0 }), "4 / 10");
    assert.equal(counterText({ correct: 10, goal: 10, toRepeat: 0 }), "10 / 10");
  });

  test('with words to repeat: " · N to repeat" (U+00B7)', () => {
    assert.equal(
      counterText({ correct: 4, goal: 10, toRepeat: 2 }),
      "4 / 10 \u00b7 2 to repeat"
    );
    assert.equal(
      counterText({ correct: 0, goal: 1, toRepeat: 1 }),
      "0 / 1 · 1 to repeat"
    );
  });

  test("renders the counter of a sitting", () => {
    const challenge = createChallenge({
      goal: 3,
      draw: () => [word("a"), word("b"), word("c")],
    });
    assert.equal(counterText(challenge.counter()), "0 / 3");
    challenge.answer(false);
    assert.equal(counterText(challenge.counter()), "0 / 3 · 1 to repeat");
    challenge.answer(true);
    assert.equal(counterText(challenge.counter()), "1 / 3 · 1 to repeat");
  });
});
