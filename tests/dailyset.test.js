import { test, describe } from "node:test";
import assert from "node:assert/strict";

import {
  OFTEN_FAILED_MIN_WRONG,
  LONG_INTERVAL_DAYS,
  isNew,
  isOftenFailed,
  shares,
  selectDailySet,
  wordFormat,
} from "../site/js/dailyset.js";

const TODAY = "2026-12-06";
const YESTERDAY = "2026-12-05";

/** Deterministic RNG (mulberry32) so sampling tests are reproducible. */
function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Never reviewed: empty scheduling cells, as model.js maps them. */
function newWord(id) {
  return {
    id,
    timesWrong: 0,
    lastReviewed: null,
    intervalDays: 0,
    dueDate: null,
    dateAdded: "2026-11-01",
  };
}

/** Due, failed three times, back at interval 0. */
function failedWord(id) {
  return {
    id,
    timesWrong: 3,
    lastReviewed: YESTERDAY,
    intervalDays: 0,
    dueDate: YESTERDAY,
    dateAdded: "2026-11-01",
  };
}

/** Due, reviewed before, never failed. */
function otherWord(id) {
  return {
    id,
    timesWrong: 0,
    lastReviewed: "2026-11-28",
    intervalDays: 7,
    dueDate: YESTERDAY,
    dateAdded: "2026-11-01",
  };
}

/** Not due: scheduled for a later day. */
function aheadWord(id, dueDate, lastReviewed = "2026-12-01") {
  return {
    id,
    timesWrong: 0,
    lastReviewed,
    intervalDays: 7,
    dueDate,
    dateAdded: "2026-11-01",
  };
}

function many(factory, prefix, count) {
  return Array.from({ length: count }, (_, i) => factory(`${prefix}${i + 1}`));
}

const ids = (words) => words.map((word) => word.id);
const sortedIds = (words) => ids(words).sort();

/** How many words of each group a set contains. */
function groupCounts(set) {
  const counts = { fresh: 0, failed: 0, other: 0, ahead: 0 };
  for (const word of set) {
    if (word.id.startsWith("new")) counts.fresh += 1;
    else if (word.id.startsWith("failed")) counts.failed += 1;
    else if (word.id.startsWith("other")) counts.other += 1;
    else counts.ahead += 1;
  }
  return counts;
}

describe("constants", () => {
  test("match ADR-0010", () => {
    assert.equal(OFTEN_FAILED_MIN_WRONG, 2);
    assert.equal(LONG_INTERVAL_DAYS, 14);
  });
});

describe("isNew / isOftenFailed", () => {
  test("a new word is new and not often-failed", () => {
    for (const word of [newWord("a"), { dueDate: "" }, {}]) {
      assert.equal(isNew(word), true);
      assert.equal(isOftenFailed(word), false);
    }
  });

  test("a reviewed word is not new", () => {
    assert.equal(isNew(otherWord("a")), false);
    assert.equal(isNew(aheadWord("b", "2026-12-20")), false);
  });

  test("one fail is not often-failed", () => {
    const word = { dueDate: TODAY, timesWrong: 1, intervalDays: 0 };
    assert.equal(isOftenFailed(word), false);
  });

  test("two fails count below a 14-day interval, not from 14 on", () => {
    const word = (intervalDays) => ({ dueDate: TODAY, timesWrong: 2, intervalDays });
    assert.equal(isOftenFailed(word(0)), true);
    assert.equal(isOftenFailed(word(7)), true);
    assert.equal(isOftenFailed(word(14)), false);
    assert.equal(isOftenFailed(word(30)), false);
  });

  test("a missing interval counts as 0", () => {
    assert.equal(isOftenFailed({ dueDate: TODAY, timesWrong: 2 }), true);
    assert.equal(
      isOftenFailed({ dueDate: TODAY, timesWrong: 2, intervalDays: null }),
      true
    );
  });

  test("a never-reviewed word with garbage counters stays new", () => {
    const word = { dueDate: null, timesWrong: 9, intervalDays: 3 };
    assert.equal(isNew(word), true);
    assert.equal(isOftenFailed(word), false);
  });
});

describe("shares", () => {
  test("40% new, 40% often-failed, the rest other due", () => {
    assert.deepEqual(shares(1), { fresh: 0, failed: 0, other: 1 });
    assert.deepEqual(shares(2), { fresh: 1, failed: 1, other: 0 });
    assert.deepEqual(shares(3), { fresh: 1, failed: 1, other: 1 });
    assert.deepEqual(shares(5), { fresh: 2, failed: 2, other: 1 });
    assert.deepEqual(shares(10), { fresh: 4, failed: 4, other: 2 });
    assert.deepEqual(shares(15), { fresh: 6, failed: 6, other: 3 });
  });

  test("the three always add up to size and none is negative", () => {
    for (let size = 1; size <= 100; size++) {
      const { fresh, failed, other } = shares(size);
      assert.equal(fresh + failed + other, size, `size ${size}`);
      assert.ok(fresh >= 0 && failed >= 0 && other >= 0, `size ${size}`);
    }
  });
});

describe("selectDailySet", () => {
  /** More than enough words in every group, plus words that are not due. */
  function fullPool() {
    return [
      ...many(newWord, "new", 10),
      ...many(failedWord, "failed", 10),
      ...many(otherWord, "other", 10),
      ...many((id) => aheadWord(id, "2026-12-10"), "ahead", 5),
    ];
  }

  test("a full pool, size 10 → 4 new, 4 often-failed, 2 other due", () => {
    for (let seed = 0; seed < 20; seed++) {
      const set = selectDailySet(fullPool(), TODAY, 10, seededRandom(seed));
      assert.deepEqual(groupCounts(set), { fresh: 4, failed: 4, other: 2, ahead: 0 });
    }
  });

  test("a full pool follows the shares for other sizes too", () => {
    const counts = (size) =>
      groupCounts(selectDailySet(fullPool(), TODAY, size, seededRandom(1)));
    assert.deepEqual(counts(1), { fresh: 0, failed: 0, other: 1, ahead: 0 });
    assert.deepEqual(counts(5), { fresh: 2, failed: 2, other: 1, ahead: 0 });
    assert.deepEqual(counts(15), { fresh: 6, failed: 6, other: 3, ahead: 0 });
  });

  test("too few new words → the open places go to often-failed", () => {
    const words = [
      ...many(newWord, "new", 1),
      ...many(failedWord, "failed", 10),
      ...many(otherWord, "other", 10),
    ];
    const set = selectDailySet(words, TODAY, 10, seededRandom(2));
    assert.deepEqual(groupCounts(set), { fresh: 1, failed: 7, other: 2, ahead: 0 });
  });

  test("too few often-failed words → the open places go to other due, not to new", () => {
    const words = [
      ...many(newWord, "new", 10),
      ...many(failedWord, "failed", 1),
      ...many(otherWord, "other", 10),
    ];
    const set = selectDailySet(words, TODAY, 10, seededRandom(2));
    assert.deepEqual(groupCounts(set), { fresh: 4, failed: 1, other: 5, ahead: 0 });
  });

  test("too few other due words → the open places go to often-failed", () => {
    const words = [
      ...many(newWord, "new", 10),
      ...many(failedWord, "failed", 10),
    ];
    const set = selectDailySet(words, TODAY, 10, seededRandom(2));
    assert.deepEqual(groupCounts(set), { fresh: 4, failed: 6, other: 0, ahead: 0 });
  });

  test("open places: often-failed runs out first, then other due", () => {
    const words = [
      ...many(failedWord, "failed", 5),
      ...many(otherWord, "other", 10),
    ];
    const set = selectDailySet(words, TODAY, 10, seededRandom(2));
    assert.deepEqual(groupCounts(set), { fresh: 0, failed: 5, other: 5, ahead: 0 });
  });

  test("more new words only when the reviewed due words run out", () => {
    const words = [
      ...many(newWord, "new", 10),
      ...many(failedWord, "failed", 1),
      ...many(otherWord, "other", 1),
      ...many((id) => aheadWord(id, "2026-12-10"), "ahead", 5),
    ];
    const set = selectDailySet(words, TODAY, 10, seededRandom(2));
    assert.deepEqual(groupCounts(set), { fresh: 8, failed: 1, other: 1, ahead: 0 });
  });

  describe("fewer due words than size", () => {
    function shortPool() {
      return [
        aheadWord("ahead-10", "2026-12-16"),
        newWord("new1"),
        aheadWord("ahead-today", "2026-12-07", TODAY), // soonest, but reviewed today
        failedWord("failed1"),
        aheadWord("ahead-5", "2026-12-11"),
        otherWord("other1"),
        aheadWord("ahead-2", "2026-12-08"),
        aheadWord("ahead-3", "2026-12-09"),
      ];
    }
    const DUE = ["failed1", "new1", "other1"];

    test("topped up soonest-due first", () => {
      const set = selectDailySet(shortPool(), TODAY, 5, seededRandom(4));
      assert.deepEqual(sortedIds(set), [...DUE, "ahead-2", "ahead-3"].sort());
    });

    test("a word reviewed today is taken last", () => {
      const pick = (size) =>
        sortedIds(selectDailySet(shortPool(), TODAY, size, seededRandom(4)));
      assert.deepEqual(pick(4), [...DUE, "ahead-2"].sort());
      assert.deepEqual(
        pick(7),
        [...DUE, "ahead-2", "ahead-3", "ahead-5", "ahead-10"].sort()
      );
      assert.deepEqual(
        pick(8),
        [...DUE, "ahead-2", "ahead-3", "ahead-5", "ahead-10", "ahead-today"].sort()
      );
    });

    test("all due words are in the set before any word that is not due", () => {
      const set = selectDailySet(shortPool(), TODAY, 3, seededRandom(4));
      assert.deepEqual(sortedIds(set), DUE);
    });
  });

  test("nothing due at all → size words from the review-ahead order", () => {
    const words = [
      aheadWord("d", "2026-12-20"),
      aheadWord("b", "2026-12-08"),
      aheadWord("f", "2027-01-15"),
      aheadWord("a", "2026-12-07"),
      aheadWord("e", "2026-12-25"),
      aheadWord("c", "2026-12-09"),
    ];
    const set = selectDailySet(words, TODAY, 4, seededRandom(5));
    assert.deepEqual(sortedIds(set), ["a", "b", "c", "d"]);
  });

  test("vocabulary smaller than size → the whole vocabulary, once each", () => {
    const words = [
      newWord("new1"),
      newWord("new2"),
      failedWord("failed1"),
      otherWord("other1"),
      aheadWord("ahead1", "2026-12-10"),
      aheadWord("ahead2", "2026-12-07", TODAY),
    ];
    for (let seed = 0; seed < 10; seed++) {
      const set = selectDailySet(words, TODAY, 10, seededRandom(seed));
      assert.equal(set.length, words.length);
      assert.deepEqual(sortedIds(set), sortedIds(words));
    }
  });

  test("returns min(size, words.length) words without duplicates", () => {
    const pool = fullPool();
    for (const size of [1, 2, 3, 7, 10, 20, 35, 50]) {
      const set = selectDailySet(pool, TODAY, size, seededRandom(size));
      assert.equal(set.length, Math.min(size, pool.length), `size ${size}`);
      assert.equal(new Set(set).size, set.length, `size ${size}: no duplicates`);
      for (const word of set) {
        assert.ok(pool.includes(word), "every word comes from the vocabulary");
      }
    }
  });

  test("size 0 or below → []", () => {
    assert.deepEqual(selectDailySet(fullPool(), TODAY, 0, seededRandom(1)), []);
    assert.deepEqual(selectDailySet(fullPool(), TODAY, -3, seededRandom(1)), []);
  });

  test("no words → []", () => {
    assert.deepEqual(selectDailySet([], TODAY, 10, seededRandom(1)), []);
  });

  test("does not mutate the vocabulary or the words", () => {
    const words = fullPool();
    const order = [...words];
    const snapshot = structuredClone(words);
    selectDailySet(words, TODAY, 10, seededRandom(6));
    selectDailySet(words, TODAY, 50, seededRandom(6));
    assert.equal(words.length, order.length);
    words.forEach((word, i) => assert.equal(word, order[i], "same order"));
    assert.deepEqual(words, snapshot);
  });

  test("is deterministic for a given random sequence", () => {
    const pool = fullPool();
    assert.deepEqual(
      ids(selectDailySet(pool, TODAY, 10, seededRandom(7))),
      ids(selectDailySet(pool, TODAY, 10, seededRandom(7)))
    );
  });

  test("different random sequences give different picks within a group", () => {
    const pool = fullPool();
    const picksOf = (prefix) => {
      const picks = new Set();
      for (let seed = 0; seed < 30; seed++) {
        const set = selectDailySet(pool, TODAY, 10, seededRandom(seed));
        picks.add(sortedIds(set.filter((w) => w.id.startsWith(prefix))).join());
      }
      return picks;
    };
    for (const prefix of ["new", "failed", "other"]) {
      assert.ok(picksOf(prefix).size > 1, `${prefix}: the pick varies with random`);
    }
  });

  test("every word of a group can be picked", () => {
    const pool = fullPool();
    const seen = new Set();
    for (let seed = 0; seed < 100; seed++) {
      for (const word of selectDailySet(pool, TODAY, 10, seededRandom(seed))) {
        seen.add(word.id);
      }
    }
    // 30 due words; the 5 words that are not due are never needed.
    assert.equal(seen.size, 30);
  });

  test("the result is shuffled: groups mix", () => {
    const pool = fullPool();
    const firstGroups = new Set();
    const orders = new Set();
    for (let seed = 0; seed < 30; seed++) {
      const set = selectDailySet(pool, TODAY, 10, seededRandom(seed));
      firstGroups.add(set[0].id.replace(/\d+$/, ""));
      orders.add(ids(set).map((id) => id.replace(/\d+$/, "")).join());
    }
    assert.deepEqual([...firstGroups].sort(), ["failed", "new", "other"]);
    assert.ok(orders.size > 1, "the group order varies with random");
  });
});

describe("wordFormat", () => {
  test("Choices unavailable → a card; only a never-reviewed word gets the tag", () => {
    assert.deepEqual(
      wordFormat(newWord("a"), { returning: false, choicesOk: false }),
      { format: "cards", newTag: true }
    );
    assert.deepEqual(
      wordFormat(otherWord("b"), { returning: false, choicesOk: false }),
      { format: "cards", newTag: false }
    );
    assert.deepEqual(
      wordFormat(otherWord("b"), { returning: true, choicesOk: false }),
      { format: "cards", newTag: false }
    );
  });

  test("a never-reviewed word returning while Choices is unavailable → a card, no tag", () => {
    assert.deepEqual(
      wordFormat(newWord("a"), { returning: true, choicesOk: false }),
      { format: "cards", newTag: false }
    );
  });

  test("a returning word → Choices, also when it was never reviewed", () => {
    assert.deepEqual(
      wordFormat(otherWord("b"), { returning: true, choicesOk: true }),
      { format: "choices", newTag: false }
    );
    assert.deepEqual(
      wordFormat(newWord("a"), { returning: true, choicesOk: true }),
      { format: "choices", newTag: false }
    );
  });

  test("a never-reviewed word → a card with the tag", () => {
    assert.deepEqual(
      wordFormat(newWord("a"), { returning: false, choicesOk: true }),
      { format: "cards", newTag: true }
    );
  });

  test("a word reviewed before → Choices", () => {
    for (const word of [otherWord("b"), failedWord("c"), aheadWord("d", "2026-12-20")]) {
      assert.deepEqual(wordFormat(word, { returning: false, choicesOk: true }), {
        format: "choices",
        newTag: false,
      });
    }
  });
});
