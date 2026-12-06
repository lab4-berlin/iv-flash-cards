// The generic pending queue of queue.js (ADR-0010 §6), exercised the way
// the Activity writes will use it: entries keyed by a date string. The
// review queue built on top of it is covered by queue.test.js.

import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { STORAGE_KEY, createPendingQueue, createWriteQueue } from "../site/js/queue.js";

const KEY = "test.pending-days";

function day(date, overrides = {}) {
  return { date, goal: 10, correct: 1, done: false, ...overrides };
}

function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    dump: () => Object.fromEntries(map),
  };
}

const stored = (storage, key = KEY) => JSON.parse(storage.getItem(key));

const offline = async () => {
  throw new TypeError("network down");
};

/** A queue of days, keyed by date; `writes` records every write attempt. */
function queueWith(deps = {}) {
  const storage = deps.storage ?? fakeStorage();
  const writes = [];
  const write = deps.write ?? (async () => {});
  const queue = createPendingQueue({
    storageKey: KEY,
    keyOf: (entry) => entry.date,
    isEntry: (value) => typeof value?.date === "string",
    retryIntervalMs: 0, // no timer in tests
    ...deps,
    storage,
    write: (entry) => {
      writes.push(entry.date);
      return write(entry);
    },
  });
  return { queue, storage, writes };
}

describe("createPendingQueue: submit", () => {
  test("a successful write leaves nothing pending and nothing in storage", async () => {
    const { queue, storage, writes } = queueWith();

    await queue.submit(day("2026-12-06"));

    assert.deepEqual(writes, ["2026-12-06"]);
    assert.equal(queue.pendingCount(), 0);
    assert.deepEqual(queue.entries(), []);
    assert.deepEqual(storage.dump(), {});
  });

  test("a failed write parks the entry under storageKey", async () => {
    const { queue, storage } = queueWith({ write: offline });

    await queue.submit(day("2026-12-06"));

    assert.equal(queue.pendingCount(), 1);
    assert.deepEqual(queue.entries(), [day("2026-12-06")]);
    assert.deepEqual(Object.keys(storage.dump()), [KEY]);
    assert.deepEqual(stored(storage), [day("2026-12-06")]);
  });

  test("a second failed submit for the same key replaces the parked entry", async () => {
    const { queue, storage } = queueWith({ write: offline });

    await queue.submit(day("2026-12-06", { correct: 1 }));
    await queue.submit(day("2026-12-06", { correct: 2 }));

    assert.equal(queue.pendingCount(), 1);
    assert.deepEqual(stored(storage), [day("2026-12-06", { correct: 2 })]);
  });

  test("a failed submit for a different key adds one, at the end", async () => {
    const { queue, storage } = queueWith({ write: offline });

    await queue.submit(day("2026-12-05"));
    await queue.submit(day("2026-12-06"));

    assert.equal(queue.pendingCount(), 2);
    assert.deepEqual(stored(storage).map((e) => e.date), ["2026-12-05", "2026-12-06"]);
  });

  test("a replaced entry moves to the end of the queue", async () => {
    const { queue } = queueWith({ write: offline });

    await queue.submit(day("2026-12-05", { correct: 1 }));
    await queue.submit(day("2026-12-06"));
    await queue.submit(day("2026-12-05", { correct: 2 }));

    assert.deepEqual(queue.entries(), [
      day("2026-12-06"),
      day("2026-12-05", { correct: 2 }),
    ]);
  });

  test("a later successful submit for a key drops its parked entry", async () => {
    const storage = fakeStorage({
      [KEY]: JSON.stringify([day("2026-12-05"), day("2026-12-06", { correct: 3 })]),
    });
    const { queue, writes } = queueWith({ storage });

    await queue.submit(day("2026-12-06", { correct: 4 }));

    assert.deepEqual(writes, ["2026-12-06"]); // only the submitted entry is written
    assert.deepEqual(queue.entries(), [day("2026-12-05")]);
    assert.deepEqual(stored(storage), [day("2026-12-05")]);
  });

  test("dropping the last parked entry removes the storage key", async () => {
    const storage = fakeStorage({ [KEY]: JSON.stringify([day("2026-12-06")]) });
    const { queue } = queueWith({ storage });

    await queue.submit(day("2026-12-06", { correct: 2 }));

    assert.equal(queue.pendingCount(), 0);
    assert.equal(storage.getItem(KEY), null);
  });
});

describe("createPendingQueue: 401 and re-auth", () => {
  test("401 → refreshAuth → the second try succeeds", async () => {
    let attempts = 0;
    let refreshes = 0;
    const { queue, storage } = queueWith({
      write: async () => {
        attempts += 1;
        if (attempts === 1) throw { status: 401 };
      },
      refreshAuth: async () => {
        refreshes += 1;
        return true;
      },
    });

    await queue.submit(day("2026-12-06"));

    assert.equal(attempts, 2);
    assert.equal(refreshes, 1);
    assert.equal(queue.pendingCount(), 0);
    assert.equal(storage.getItem(KEY), null);
  });

  test("401 and a failed refresh → parked, with no second try", async () => {
    let attempts = 0;
    const { queue } = queueWith({
      write: async () => {
        attempts += 1;
        throw { status: 401 };
      },
      refreshAuth: async () => false,
    });

    await queue.submit(day("2026-12-06"));

    assert.equal(attempts, 1);
    assert.deepEqual(queue.entries(), [day("2026-12-06")]);
  });

  test("401 and a refresh that throws → parked", async () => {
    const { queue } = queueWith({
      write: async () => {
        throw { status: 401 };
      },
      refreshAuth: async () => {
        throw new Error("popup blocked");
      },
    });

    await queue.submit(day("2026-12-06"));

    assert.equal(queue.pendingCount(), 1);
  });

  test("401 twice → one refresh, two tries, then parked", async () => {
    let attempts = 0;
    let refreshes = 0;
    const { queue } = queueWith({
      write: async () => {
        attempts += 1;
        throw { status: 401 };
      },
      refreshAuth: async () => {
        refreshes += 1;
        return true;
      },
    });

    await queue.submit(day("2026-12-06"));

    assert.equal(attempts, 2);
    assert.equal(refreshes, 1);
    assert.equal(queue.pendingCount(), 1);
  });

  test("401 without a refreshAuth → parked", async () => {
    const { queue } = queueWith({
      write: async () => {
        throw { status: 401 };
      },
    });

    await queue.submit(day("2026-12-06"));

    assert.equal(queue.pendingCount(), 1);
  });

  test("a failure that is not a 401 does not ask for re-auth", async () => {
    let refreshes = 0;
    const { queue } = queueWith({
      write: offline,
      refreshAuth: async () => {
        refreshes += 1;
        return true;
      },
    });

    await queue.submit(day("2026-12-06"));

    assert.equal(refreshes, 0);
    assert.equal(queue.pendingCount(), 1);
  });
});

describe("createPendingQueue: flush", () => {
  const three = () =>
    fakeStorage({
      [KEY]: JSON.stringify([day("2026-12-04"), day("2026-12-05"), day("2026-12-06")]),
    });

  test("replays in order and clears storage", async () => {
    const storage = three();
    const { queue, writes } = queueWith({ storage });

    await queue.flush();

    assert.deepEqual(writes, ["2026-12-04", "2026-12-05", "2026-12-06"]);
    assert.equal(queue.pendingCount(), 0);
    assert.equal(storage.getItem(KEY), null);
  });

  test("stops at the first failure and keeps the rest in order", async () => {
    const storage = three();
    const { queue, writes } = queueWith({
      storage,
      write: async (entry) => {
        if (entry.date === "2026-12-05") throw new TypeError("still offline");
      },
    });

    await queue.flush();

    assert.deepEqual(writes, ["2026-12-04", "2026-12-05"]); // the third is not tried
    assert.deepEqual(queue.entries().map((e) => e.date), ["2026-12-05", "2026-12-06"]);
    assert.deepEqual(stored(storage).map((e) => e.date), ["2026-12-05", "2026-12-06"]);
  });

  test("an empty queue writes nothing", async () => {
    const { queue, writes } = queueWith();

    await queue.flush();

    assert.deepEqual(writes, []);
  });

  test("concurrent flush calls do not double-write", async () => {
    const storage = three();
    const release = [];
    const { queue, writes } = queueWith({
      storage,
      write: () => new Promise((resolve) => release.push(resolve)),
    });

    const first = queue.flush();
    const second = queue.flush(); // while the first write is in flight
    await second; // returns at once: a flush is already running
    assert.deepEqual(writes, ["2026-12-04"]);

    while (queue.pendingCount() > 0) {
      release.shift()();
      await new Promise((resolve) => setImmediate(resolve));
    }
    await first;

    assert.deepEqual(writes, ["2026-12-04", "2026-12-05", "2026-12-06"]);
    assert.equal(storage.getItem(KEY), null);
  });

  test("a flush after a finished flush runs again", async () => {
    const storage = three();
    let online = false;
    const { queue, writes } = queueWith({
      storage,
      write: async () => {
        if (!online) throw new TypeError("offline");
      },
    });

    await queue.flush();
    assert.equal(queue.pendingCount(), 3);

    online = true;
    await queue.flush();

    assert.equal(queue.pendingCount(), 0);
    assert.deepEqual(writes, ["2026-12-04", "2026-12-04", "2026-12-05", "2026-12-06"]);
  });
});

describe("createPendingQueue: entries and status", () => {
  test("entries() returns a copy", async () => {
    const { queue, storage } = queueWith({ write: offline });
    await queue.submit(day("2026-12-05"));
    await queue.submit(day("2026-12-06"));

    const copy = queue.entries();
    copy.pop();
    copy.push(day("2026-01-01"));

    assert.deepEqual(queue.entries().map((e) => e.date), ["2026-12-05", "2026-12-06"]);
    assert.equal(queue.pendingCount(), 2);
    assert.deepEqual(stored(storage).map((e) => e.date), ["2026-12-05", "2026-12-06"]);
    assert.notEqual(queue.entries(), queue.entries());
  });

  test("onStatusChange fires immediately and on every change", async () => {
    let online = false;
    const { queue } = queueWith({
      write: async () => {
        if (!online) throw new TypeError("offline");
      },
    });
    const seen = [];
    queue.onStatusChange((status) => seen.push(status));

    await queue.submit(day("2026-12-05"));
    await queue.submit(day("2026-12-06"));
    online = true;
    await queue.flush();

    assert.deepEqual(seen, [
      { pendingCount: 0 },
      { pendingCount: 1 },
      { pendingCount: 2 },
      { pendingCount: 1 },
      { pendingCount: 0 },
    ]);
  });

  test("unsubscribe stops the callbacks", async () => {
    const { queue } = queueWith({ write: offline });
    const seen = [];
    const other = [];
    const unsubscribe = queue.onStatusChange((status) => seen.push(status.pendingCount));
    queue.onStatusChange((status) => other.push(status.pendingCount));

    await queue.submit(day("2026-12-05"));
    unsubscribe();
    await queue.submit(day("2026-12-06"));

    assert.deepEqual(seen, [0, 1]);
    assert.deepEqual(other, [0, 1, 2]); // other subscribers are not affected
  });
});

describe("createPendingQueue: persistence", () => {
  test("a new queue on the same storage reads the parked entries", async () => {
    const storage = fakeStorage();
    const { queue: first } = queueWith({ storage, write: offline });
    await first.submit(day("2026-12-05", { correct: 10, done: true }));
    await first.submit(day("2026-12-06", { correct: 3 }));

    const { queue: second, writes } = queueWith({ storage });

    assert.equal(second.pendingCount(), 2);
    assert.deepEqual(second.entries(), [
      day("2026-12-05", { correct: 10, done: true }),
      day("2026-12-06", { correct: 3 }),
    ]);
    assert.deepEqual(writes, []); // reading the queue back writes nothing

    await second.flush();
    assert.deepEqual(writes, ["2026-12-05", "2026-12-06"]);
    assert.equal(storage.getItem(KEY), null);
  });

  test("corrupt storage → an empty queue, never an error", () => {
    for (const raw of ["not json", "{", '{"date":"2026-12-06"}', '"text"', "42", "null", ""]) {
      const { queue } = queueWith({ storage: fakeStorage({ [KEY]: raw }) });
      assert.equal(queue.pendingCount(), 0, raw);
      assert.deepEqual(queue.entries(), [], raw);
    }
  });

  test("persisted values failing isEntry are dropped", () => {
    const storage = fakeStorage({
      [KEY]: JSON.stringify([null, { rowIndex: 2 }, "2026-12-06", 7, day("2026-12-06")]),
    });

    const { queue } = queueWith({ storage });

    assert.deepEqual(queue.entries(), [day("2026-12-06")]);
  });

  test("only values failing isEntry → empty", () => {
    const storage = fakeStorage({ [KEY]: JSON.stringify([null, { rowIndex: 2 }]) });

    const { queue } = queueWith({ storage });

    assert.equal(queue.pendingCount(), 0);
  });

  test("without isEntry every persisted array element is kept", () => {
    const storage = fakeStorage({ [KEY]: JSON.stringify([day("2026-12-06")]) });

    const { queue } = queueWith({ storage, isEntry: undefined });

    assert.deepEqual(queue.entries(), [day("2026-12-06")]);
  });

  test("two queues with different storageKey on one storage do not see each other", async () => {
    const storage = fakeStorage();
    const { queue: days } = queueWith({ storage, write: offline });
    const { queue: other, writes: otherWrites } = queueWith({
      storage,
      storageKey: "test.other",
      write: offline,
    });

    await days.submit(day("2026-12-06"));
    assert.equal(days.pendingCount(), 1);
    assert.equal(other.pendingCount(), 0);

    await other.submit(day("2026-12-01"));
    await other.flush();
    assert.deepEqual(otherWrites, ["2026-12-01", "2026-12-01"]);
    assert.deepEqual(days.entries(), [day("2026-12-06")]);
    assert.deepEqual(stored(storage), [day("2026-12-06")]);
    assert.deepEqual(stored(storage, "test.other"), [day("2026-12-01")]);

    // A reload sees the same split.
    assert.equal(queueWith({ storage }).queue.pendingCount(), 1);
    assert.equal(queueWith({ storage, storageKey: "test.other" }).queue.pendingCount(), 1);
  });

  test("the review queue and a days queue share one storage without mixing", async () => {
    const storage = fakeStorage();
    const { queue: days } = queueWith({ storage, write: offline });
    const reviews = createWriteQueue({ writeStats: offline, storage, retryIntervalMs: 0 });

    await days.submit(day("2026-12-06"));
    await reviews.recordGrade({ rowIndex: 5, timesShown: 1, timesRight: 1, timesWrong: 0 });

    assert.equal(days.pendingCount(), 1);
    assert.equal(reviews.pendingCount(), 1);
    assert.deepEqual(stored(storage), [day("2026-12-06")]);
    assert.deepEqual(stored(storage, STORAGE_KEY).map((e) => e.rowIndex), [5]);
  });
});

describe("createPendingQueue: retry timer", () => {
  test("entries left by an earlier visit keep the timer alive from creation", async (t) => {
    t.mock.timers.enable({ apis: ["setInterval"] });
    const storage = fakeStorage({
      [KEY]: JSON.stringify([day("2026-12-05"), day("2026-12-06")]),
    });
    let online = false;
    const { queue, writes } = queueWith({
      storage,
      retryIntervalMs: 30_000,
      write: async () => {
        if (!online) throw new TypeError("offline");
      },
    });
    const drained = () =>
      new Promise((resolve) => {
        queue.onStatusChange(({ pendingCount }) => pendingCount === 0 && resolve());
      });

    t.mock.timers.tick(29_999);
    assert.deepEqual(writes, []); // not yet

    t.mock.timers.tick(1);
    assert.deepEqual(writes, ["2026-12-05"]); // the timer flushed; still offline
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(queue.pendingCount(), 2);

    online = true;
    const done = drained();
    t.mock.timers.tick(30_000);
    await done;
    assert.deepEqual(writes, ["2026-12-05", "2026-12-05", "2026-12-06"]);

    // An empty queue stops the timer: more time, no more writes.
    t.mock.timers.tick(120_000);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(writes.length, 3);
  });

  test("a parked entry starts the timer; retryIntervalMs 0 never does", async (t) => {
    t.mock.timers.enable({ apis: ["setInterval"] });
    const timed = queueWith({ write: offline, retryIntervalMs: 1_000 });
    const untimed = queueWith({ write: offline, retryIntervalMs: 0 });
    await timed.queue.submit(day("2026-12-06"));
    await untimed.queue.submit(day("2026-12-06"));

    t.mock.timers.tick(1_000);

    assert.equal(timed.writes.length, 2); // the submit and one retry
    assert.equal(untimed.writes.length, 1); // the submit only
  });
});
