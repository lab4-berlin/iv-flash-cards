import { test } from "node:test";
import assert from "node:assert/strict";

import {
  STORAGE_KEY,
  wordToEntry,
  enqueue,
  serialize,
  deserialize,
  createWriteQueue,
} from "../site/js/queue.js";
import { setSpreadsheetId, writeStats } from "../site/js/sheets.js";

function entryFor(rowIndex, overrides = {}) {
  return {
    rowIndex,
    timesShown: 1,
    timesRight: 1,
    timesWrong: 0,
    lastReviewed: "2026-11-10",
    intervalDays: 1,
    dueDate: "2026-11-11",
    ...overrides,
  };
}

// ------------------------------------------------------------- pure core

test("wordToEntry snapshots stats fields and rowIndex only", () => {
  const word = {
    word: "la manzana",
    translation: "apple",
    example: null,
    dateAdded: "2026-11-01",
    language: "es",
    timesShown: 4,
    timesRight: 3,
    timesWrong: 1,
    lastReviewed: "2026-11-08",
    intervalDays: 7,
    dueDate: "2026-11-15",
    rowIndex: 2,
  };
  assert.deepEqual(wordToEntry(word), {
    rowIndex: 2,
    timesShown: 4,
    timesRight: 3,
    timesWrong: 1,
    lastReviewed: "2026-11-08",
    intervalDays: 7,
    dueDate: "2026-11-15",
  });
});

test("enqueue keeps ordering of distinct rows", () => {
  let queue = [];
  queue = enqueue(queue, entryFor(2));
  queue = enqueue(queue, entryFor(5));
  queue = enqueue(queue, entryFor(3));
  assert.deepEqual(queue.map((e) => e.rowIndex), [2, 5, 3]);
});

test("enqueue dedupes by row, keeping the latest values", () => {
  let queue = [];
  queue = enqueue(queue, entryFor(2, { timesShown: 1 }));
  queue = enqueue(queue, entryFor(5));
  queue = enqueue(queue, entryFor(2, { timesShown: 2 }));
  assert.equal(queue.length, 2);
  assert.deepEqual(queue.map((e) => e.rowIndex), [5, 2]);
  assert.equal(queue.find((e) => e.rowIndex === 2).timesShown, 2);
});

test("enqueue does not mutate its input", () => {
  const original = [entryFor(2)];
  enqueue(original, entryFor(3));
  assert.deepEqual(original.map((e) => e.rowIndex), [2]);
});

test("serialize/deserialize round-trip", () => {
  const queue = [entryFor(2), entryFor(7, { lastReviewed: null, dueDate: null })];
  assert.deepEqual(deserialize(serialize(queue)), queue);
});

test("deserialize tolerates missing or corrupt data", () => {
  assert.deepEqual(deserialize(null), []);
  assert.deepEqual(deserialize(""), []);
  assert.deepEqual(deserialize("not json"), []);
  assert.deepEqual(deserialize('{"a":1}'), []);
  assert.deepEqual(deserialize('[{"noRowIndex":true},null]'), []);
});

// ----------------------------------------------------- storage + fetch glue

function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    dump: () => Object.fromEntries(map),
  };
}

function queueWith(deps = {}) {
  const storage = deps.storage ?? fakeStorage();
  const calls = [];
  const queue = createWriteQueue({
    writeStats: async (entry) => calls.push(entry.rowIndex),
    retryIntervalMs: 0, // no timer in tests
    storage,
    ...deps,
  });
  return { queue, storage, calls };
}

test("recordGrade: successful write leaves nothing pending", async () => {
  const { queue, storage, calls } = queueWith();
  await queue.recordGrade(entryFor(2));
  assert.deepEqual(calls, [2]);
  assert.equal(queue.pendingCount(), 0);
  assert.equal(storage.getItem(STORAGE_KEY), null);
});

test("recordGrade: failed write is queued and persisted", async () => {
  const storage = fakeStorage();
  const { queue } = queueWith({
    storage,
    writeStats: async () => {
      throw new TypeError("network down");
    },
  });
  await queue.recordGrade(entryFor(2));
  assert.equal(queue.pendingCount(), 1);
  assert.deepEqual(deserialize(storage.getItem(STORAGE_KEY)), [entryFor(2)]);
});

test("recordGrade: 401 triggers one silent re-auth and a single retry", async () => {
  let attempts = 0;
  let refreshes = 0;
  const { queue } = queueWith({
    writeStats: async () => {
      attempts += 1;
      if (attempts === 1) throw { status: 401 };
    },
    refreshAuth: async () => {
      refreshes += 1;
      return true;
    },
  });
  await queue.recordGrade(entryFor(2));
  assert.equal(attempts, 2);
  assert.equal(refreshes, 1);
  assert.equal(queue.pendingCount(), 0);
});

test("recordGrade: 401 with failed re-auth lands in the queue", async () => {
  const { queue } = queueWith({
    writeStats: async () => {
      throw { status: 401 };
    },
    refreshAuth: async () => false,
  });
  await queue.recordGrade(entryFor(2));
  assert.equal(queue.pendingCount(), 1);
});

test("queue survives a reload (restored from storage)", async () => {
  const storage = fakeStorage({
    [STORAGE_KEY]: serialize([entryFor(2), entryFor(3)]),
  });
  const { queue } = queueWith({ storage });
  assert.equal(queue.pendingCount(), 2);
});

test("flush replays in order and clears storage", async () => {
  const storage = fakeStorage({
    [STORAGE_KEY]: serialize([entryFor(5), entryFor(2), entryFor(9)]),
  });
  const { queue, calls } = queueWith({ storage });
  await queue.flush();
  assert.deepEqual(calls, [5, 2, 9]);
  assert.equal(queue.pendingCount(), 0);
  assert.equal(storage.getItem(STORAGE_KEY), null);
});

test("flush stops at the first failure and keeps the rest in order", async () => {
  const storage = fakeStorage({
    [STORAGE_KEY]: serialize([entryFor(5), entryFor(2), entryFor(9)]),
  });
  let succeeded = 0;
  const { queue } = queueWith({
    storage,
    writeStats: async (entry) => {
      if (entry.rowIndex === 2) throw new TypeError("still offline");
      succeeded += 1;
    },
  });
  await queue.flush();
  assert.equal(succeeded, 1);
  assert.deepEqual(
    deserialize(storage.getItem(STORAGE_KEY)).map((e) => e.rowIndex),
    [2, 9],
  );
});

test("a later successful write for a row supersedes its queued entry", async () => {
  const storage = fakeStorage({ [STORAGE_KEY]: serialize([entryFor(2)]) });
  const { queue } = queueWith({ storage });
  await queue.recordGrade(entryFor(2, { timesShown: 9 }));
  assert.equal(queue.pendingCount(), 0);
  assert.equal(storage.getItem(STORAGE_KEY), null);
});

test("no queue write can reach the network before setSpreadsheetId (#76)", async () => {
  // app.js wires the queue through sheets.writeStats; startup injects the
  // discovered ID before the first flush. If anything (e.g. the retry
  // timer) fired earlier, the write must fail in sheets.js before any
  // fetch — never land on a wrong or stale spreadsheet.
  setSpreadsheetId(null);
  const realFetch = globalThis.fetch;
  let fetches = 0;
  globalThis.fetch = async () => {
    fetches += 1;
    return new Response("{}", { status: 200 });
  };
  try {
    const storage = fakeStorage({ [STORAGE_KEY]: serialize([entryFor(2)]) });
    const { queue } = queueWith({
      storage,
      writeStats: (entry) => writeStats("tok", entry), // the real app wiring
    });

    await queue.flush();

    assert.equal(fetches, 0); // failed before any network call
    assert.equal(queue.pendingCount(), 1); // the entry survives for later

    // Once the ID is injected, the same queue drains normally.
    setSpreadsheetId("resolved-sheet");
    await queue.flush();
    assert.equal(fetches, 1);
    assert.equal(queue.pendingCount(), 0);
  } finally {
    globalThis.fetch = realFetch;
    setSpreadsheetId(null);
  }
});

test("onStatusChange fires immediately and on every change", async () => {
  const seen = [];
  const { queue } = queueWith({
    writeStats: async () => {
      throw new TypeError("offline");
    },
  });
  const unsubscribe = queue.onStatusChange((status) => seen.push(status.pendingCount));
  await queue.recordGrade(entryFor(2));
  await queue.recordGrade(entryFor(3));
  unsubscribe();
  await queue.recordGrade(entryFor(4));
  assert.deepEqual(seen, [0, 1, 2]);
});

// ------------------------------------------------- one queue per spreadsheet (#120)

test("the default storage key is unchanged", async () => {
  assert.equal(STORAGE_KEY, "iv-flash-cards.pending-writes");
  const storage = fakeStorage();
  const { queue } = queueWith({
    storage,
    writeStats: async () => {
      throw new TypeError("offline");
    },
  });
  await queue.recordGrade(entryFor(2));
  assert.deepEqual(Object.keys(storage.dump()), [STORAGE_KEY]);
});

test("two queues with different storage keys on one storage do not see each other", async () => {
  const storage = fakeStorage();
  const offline = async () => {
    throw new TypeError("offline");
  };
  const a = queueWith({ storage, storageKey: `${STORAGE_KEY}.sheet-a`, writeStats: offline });
  await a.queue.recordGrade(entryFor(2, { timesShown: 7 }));
  await a.queue.recordGrade(entryFor(3));

  // B is created after A has left entries behind, and flushes on start.
  const b = queueWith({ storage, storageKey: `${STORAGE_KEY}.sheet-b` });
  assert.equal(b.queue.pendingCount(), 0);
  await b.queue.flush();
  assert.deepEqual(b.calls, []);

  // A's entries are untouched, and B's own failure stays under B's key.
  assert.deepEqual(deserialize(storage.getItem(`${STORAGE_KEY}.sheet-a`)).map((e) => e.rowIndex), [2, 3]);
  const bOffline = queueWith({ storage, storageKey: `${STORAGE_KEY}.sheet-b`, writeStats: offline });
  await bOffline.queue.recordGrade(entryFor(2, { timesShown: 1 }));
  assert.deepEqual(deserialize(storage.getItem(`${STORAGE_KEY}.sheet-b`)).map((e) => e.timesShown), [1]);
  assert.equal(deserialize(storage.getItem(`${STORAGE_KEY}.sheet-a`))[0].timesShown, 7);
  assert.equal(a.queue.pendingCount(), 2);
});

test("a queue with a storage key replays its own entries after a reload", async () => {
  const key = `${STORAGE_KEY}.sheet-a`;
  const storage = fakeStorage({ [key]: serialize([entryFor(4)]) });
  const { queue, calls } = queueWith({ storage, storageKey: key });
  assert.equal(queue.pendingCount(), 1);
  await queue.flush();
  assert.deepEqual(calls, [4]);
  assert.equal(storage.getItem(key), null);
});

test("adoptKey: the old key is taken over once and removed", async () => {
  const keyA = `${STORAGE_KEY}.sheet-a`;
  const keyB = `${STORAGE_KEY}.sheet-b`;
  const storage = fakeStorage({ [STORAGE_KEY]: serialize([entryFor(2), entryFor(5)]) });
  const offline = async () => {
    throw new TypeError("offline");
  };

  const a = queueWith({ storage, storageKey: keyA, adoptKey: STORAGE_KEY, writeStats: offline });
  assert.equal(a.queue.pendingCount(), 2);
  assert.equal(storage.getItem(STORAGE_KEY), null);
  assert.deepEqual(deserialize(storage.getItem(keyA)).map((e) => e.rowIndex), [2, 5]);

  // The second spreadsheet finds nothing to take over.
  const b = queueWith({ storage, storageKey: keyB, adoptKey: STORAGE_KEY });
  assert.equal(b.queue.pendingCount(), 0);
  assert.equal(storage.getItem(keyB), null);
});

test("adoptKey: entries of the old key are replayed by the queue that took them", async () => {
  const key = `${STORAGE_KEY}.sheet-a`;
  const storage = fakeStorage({ [STORAGE_KEY]: serialize([entryFor(3), entryFor(6)]) });
  const { queue, calls } = queueWith({ storage, storageKey: key, adoptKey: STORAGE_KEY });
  await queue.flush();
  assert.deepEqual(calls, [3, 6]);
  assert.deepEqual(storage.dump(), {});
});

test("adoptKey: an entry already under the new key replaces the old one of its row", () => {
  const key = `${STORAGE_KEY}.sheet-a`;
  const storage = fakeStorage({
    [STORAGE_KEY]: serialize([entryFor(2, { timesShown: 1 }), entryFor(5)]),
    [key]: serialize([entryFor(2, { timesShown: 9 })]),
  });
  const { queue } = queueWith({ storage, storageKey: key, adoptKey: STORAGE_KEY });
  assert.equal(queue.pendingCount(), 2);
  const stored = deserialize(storage.getItem(key));
  assert.equal(stored.find((e) => e.rowIndex === 2).timesShown, 9);
  assert.equal(storage.getItem(STORAGE_KEY), null);
});

test("adoptKey: an unreadable old key is removed and nothing is adopted", () => {
  const key = `${STORAGE_KEY}.sheet-a`;
  const storage = fakeStorage({ [STORAGE_KEY]: "not json" });
  const { queue } = queueWith({ storage, storageKey: key, adoptKey: STORAGE_KEY });
  assert.equal(queue.pendingCount(), 0);
  assert.deepEqual(storage.dump(), {});
});

test("adoptKey equal to the storage key does nothing", () => {
  const storage = fakeStorage({ [STORAGE_KEY]: serialize([entryFor(2)]) });
  const { queue } = queueWith({ storage, adoptKey: STORAGE_KEY });
  assert.equal(queue.pendingCount(), 1);
  assert.deepEqual(deserialize(storage.getItem(STORAGE_KEY)).map((e) => e.rowIndex), [2]);
});
