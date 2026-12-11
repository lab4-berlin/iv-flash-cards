import { test } from "node:test";
import assert from "node:assert/strict";

import {
  PENDING_KEY,
  MIRROR_KEY,
  createActivityStore,
} from "../site/js/activitystore.js";

const YESTERDAY = "2026-12-05";
const TODAY = "2026-12-06";

// ------------------------------------------------------------------ fakes

function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
  };
}

/** A storage whose every access throws (blocked storage, quota, …). */
function throwingStorage() {
  const boom = () => {
    throw new Error("SecurityError");
  };
  return { getItem: boom, setItem: boom, removeItem: boom };
}

function deferred() {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/** Let every promise chain that can run, run to its end. */
function settle() {
  return new Promise((resolve) => setImmediate(resolve));
}

/**
 * The `Activity` tab: `rows` are the values of `A2:D`. An update writes
 * only the cells it is given, like the real range update, so a three-value
 * update leaves column D alone.
 */
function fakeSheet(initialRows = []) {
  const sheet = {
    rows: initialRows.map((row) => [...row]),
    calls: [],
    readError: null,
    failWrites: [], // errors for the next write calls, in order
    hold: null, // a promise every write call waits for
    noRowNumber: false, // appendRow resolves null

    async readRows() {
      sheet.calls.push(["read"]);
      if (sheet.readError) throw sheet.readError;
      return sheet.rows.map((row) => [...row]);
    },
    async appendRow(values) {
      sheet.calls.push(["append", values]);
      const error = sheet.failWrites.shift();
      await sheet.hold;
      if (error) throw error;
      sheet.rows.push(values.map(String));
      return sheet.noRowNumber ? null : sheet.rows.length + 1;
    },
    async updateRow(rowIndex, values) {
      sheet.calls.push(["update", rowIndex, values]);
      const error = sheet.failWrites.shift();
      await sheet.hold;
      if (error) throw error;
      values.forEach((value, column) => {
        sheet.rows[rowIndex - 2][column] = String(value);
      });
    },
    writes: () => sheet.calls.filter(([kind]) => kind !== "read"),
    reads: () => sheet.calls.filter(([kind]) => kind === "read").length,
  };
  return sheet;
}

/**
 * A small stand-in for `createPendingQueue` keyed by date: `submit` tries
 * the write now and parks the entry when it fails; `flush` replays the
 * parked entries in order and stops at the first failure.
 */
function fakeQueue(parked = []) {
  const state = {
    created: 0,
    write: null,
    parked: [...parked],
    submitted: [],
    flushes: 0,
    listeners: [],
    createQueue(write) {
      state.created += 1;
      state.write = write;
      const withoutDate = (date) => state.parked.filter((e) => e.date !== date);
      return {
        async submit(entry) {
          state.submitted.push(entry);
          try {
            await write(entry);
            state.parked = withoutDate(entry.date);
          } catch {
            state.parked = [...withoutDate(entry.date), entry];
          }
        },
        async flush() {
          state.flushes += 1;
          while (state.parked.length > 0) {
            const entry = state.parked[0];
            try {
              await write(entry);
            } catch {
              break;
            }
            state.parked = state.parked.filter((e) => e !== entry);
          }
        },
        onStatusChange(callback) {
          state.listeners.push(callback);
          return () => "unsubscribed";
        },
        pendingCount: () => state.parked.length,
        entries: () => [...state.parked],
      };
    },
  };
  return state;
}

function setup({ rows = [], parked = [], storage = fakeStorage(), mirror } = {}) {
  if (mirror !== undefined) storage.setItem(MIRROR_KEY, JSON.stringify(mirror));
  const sheet = fakeSheet(rows);
  const queue = fakeQueue(parked);
  const store = createActivityStore({
    sheet,
    createQueue: queue.createQueue,
    storage,
  });
  return { store, sheet, queue, storage };
}

/** A store after `load()`, with the load's own calls cleared from the logs. */
async function loadedStore(options) {
  const context = setup(options);
  await context.store.load();
  await settle();
  context.sheet.calls.length = 0;
  context.queue.submitted.length = 0;
  context.queue.flushes = 0;
  return context;
}

function day(date, overrides = {}) {
  return { date, goal: 10, correct: 0, done: false, rowIndex: null, ...overrides };
}

function entry(date, overrides = {}) {
  return { date, goal: 10, correct: 0, done: false, ...overrides };
}

// --------------------------------------------------------------- creation

test("the storage keys are device-scoped: iv-flash-cards. prefix", () => {
  assert.equal(PENDING_KEY, "iv-flash-cards.pending-activity");
  assert.equal(MIRROR_KEY, "iv-flash-cards.activity-last");
});

test("createQueue is called once, with the store's write function", () => {
  const { queue, sheet } = setup();
  assert.equal(queue.created, 1);
  assert.equal(typeof queue.write, "function");
  assert.deepEqual(sheet.calls, []); // creating the store reads nothing
});

// ----------------------------------------------------------------- record

test("record updates days() synchronously, before any sheet call resolves", async () => {
  const { store, sheet } = await loadedStore();
  const gate = deferred();
  sheet.hold = gate.promise;

  const returned = store.record({ date: TODAY, goal: 10, correct: 1 });

  // Still in the same tick: memory has the day, the sheet has seen nothing.
  assert.deepEqual(returned, day(TODAY, { correct: 1 }));
  assert.deepEqual(store.days().get(TODAY), day(TODAY, { correct: 1 }));
  assert.deepEqual(sheet.calls, []);

  await settle(); // the append is on its way, and held
  assert.deepEqual(sheet.writes(), [["append", [TODAY, 10, 1, ""]]]);
  assert.deepEqual(sheet.rows, []);
  assert.deepEqual(store.days().get(TODAY), day(TODAY, { correct: 1 }));

  gate.resolve();
  await settle();
  assert.deepEqual(sheet.rows, [[TODAY, "10", "1", ""]]);
  assert.deepEqual(store.days().get(TODAY), day(TODAY, { correct: 1, rowIndex: 2 }));
});

test("record mirrors the merged day to storage, without rowIndex, before the write", async () => {
  const { store, sheet, storage } = await loadedStore({
    rows: [[TODAY, "10", "3", ""]],
  });
  sheet.hold = deferred().promise; // the write never comes back

  store.record({ date: TODAY, goal: 10, correct: 4 });

  assert.deepEqual(JSON.parse(storage.getItem(MIRROR_KEY)), entry(TODAY, { correct: 4 }));
});

test("record submits the merged day to the queue as { date, goal, correct, done }", async () => {
  const { store, queue } = await loadedStore();
  store.record({ date: TODAY, goal: 2, correct: 1 });
  store.record({ date: TODAY, goal: 2, correct: 2 });
  assert.deepEqual(queue.submitted, [
    { date: TODAY, goal: 2, correct: 1, done: false },
    { date: TODAY, goal: 2, correct: 2, done: true },
  ]);
});

test("record: the first correct answer appends, the next updates three values, the finishing one four", async () => {
  const { store, sheet } = await loadedStore({ rows: [[YESTERDAY, "10", "10", "1"]] });

  store.record({ date: TODAY, goal: 3, correct: 1 });
  await settle();
  store.record({ date: TODAY, goal: 3, correct: 2 });
  await settle();
  const finished = store.record({ date: TODAY, goal: 3, correct: 3 });
  await settle();

  assert.deepEqual(sheet.writes(), [
    ["append", [TODAY, 3, 1, ""]],
    ["update", 3, [TODAY, 3, 2]],
    ["update", 3, [TODAY, 3, 3, 1]],
  ]);
  assert.deepEqual(finished, day(TODAY, { goal: 3, correct: 3, done: true, rowIndex: 3 }));
  assert.deepEqual(sheet.rows[1], [TODAY, "3", "3", "1"]);
});

test("record: a challenge finished by its first answer appends a done row", async () => {
  const { store, sheet } = await loadedStore();
  store.record({ date: TODAY, goal: 1, correct: 1 });
  await settle();
  assert.deepEqual(sheet.writes(), [["append", [TODAY, 1, 1, 1]]]);
});

test("record: two calls in a row on a day without a row — one append, then one update", async () => {
  const { store, sheet } = await loadedStore();

  store.record({ date: TODAY, goal: 10, correct: 1 });
  store.record({ date: TODAY, goal: 10, correct: 2 });
  await settle();

  // The append runs when memory already has both answers; the second write
  // finds the row the first one created.
  assert.deepEqual(sheet.writes(), [
    ["append", [TODAY, 10, 2, ""]],
    ["update", 2, [TODAY, 10, 2]],
  ]);
  assert.deepEqual(sheet.rows, [[TODAY, "10", "2", ""]]);
});

test("record: the stored goal wins and a counter never goes down", async () => {
  const { store } = await loadedStore({ rows: [[TODAY, "8", "5", ""]] });
  assert.deepEqual(
    store.record({ date: TODAY, goal: 10, correct: 2 }),
    day(TODAY, { goal: 8, correct: 5, rowIndex: 2 }),
  );
  assert.deepEqual(
    store.record({ date: TODAY, goal: 10, correct: 6 }),
    day(TODAY, { goal: 8, correct: 6, rowIndex: 2 }),
  );
});

test("days(): a Map handed out earlier is not changed by a later record", async () => {
  const { store } = await loadedStore({ rows: [[TODAY, "10", "3", ""]] });
  const before = store.days();
  store.record({ date: TODAY, goal: 10, correct: 4 });
  assert.equal(before.get(TODAY).correct, 3);
  assert.equal(store.days().get(TODAY).correct, 4);
});

// ------------------------------------------------------------------ write

test("a write requested before load() rejects and issues no sheet call", async () => {
  const { queue, sheet } = setup();
  await assert.rejects(queue.write(entry(TODAY, { correct: 1 })));
  assert.deepEqual(sheet.calls, []);
});

test("record before load() keeps the day in memory; it is written after load()", async () => {
  const { store, queue, sheet } = setup({ rows: [[TODAY, "10", "2", ""]] });

  store.record({ date: TODAY, goal: 10, correct: 3 });
  await settle();
  assert.deepEqual(sheet.calls, []);
  assert.equal(store.isPending(TODAY), true);

  await store.load();
  await settle();
  assert.deepEqual(sheet.writes(), [["update", 2, [TODAY, 10, 3]]]);
  assert.equal(queue.parked.length, 0);
  assert.deepEqual(store.days().get(TODAY), day(TODAY, { correct: 3, rowIndex: 2 }));
});

test("a write sends the day as it is in memory when it runs, not the entry", async () => {
  const { store, queue, sheet } = await loadedStore();
  const gate = deferred();
  sheet.hold = gate.promise;
  store.record({ date: YESTERDAY, goal: 10, correct: 1 }); // occupies the line
  await settle();

  const stale = queue.write(entry(TODAY, { correct: 1 }));
  store.record({ date: TODAY, goal: 10, correct: 3 });
  gate.resolve();
  await stale;
  await settle();

  assert.deepEqual(sheet.writes()[1], ["append", [TODAY, 10, 3, ""]]);
});

test("a write for a date memory does not have writes the entry and keeps its row", async () => {
  const { store, queue, sheet } = await loadedStore();

  await queue.write(entry(TODAY, { correct: 2 }));
  assert.deepEqual(sheet.writes(), [["append", [TODAY, 10, 2, ""]]]);
  assert.deepEqual(store.days().get(TODAY), day(TODAY, { correct: 2, rowIndex: 2 }));

  await queue.write(entry(TODAY, { correct: 2 }));
  assert.deepEqual(sheet.writes()[1], ["update", 2, [TODAY, 10, 2]]);
});

test("a rejected sheet call rejects the write with the same error", async () => {
  const { queue, sheet } = await loadedStore({ rows: [[TODAY, "10", "2", ""]] });
  const authError = Object.assign(new Error("expired"), { status: 401 });
  const networkError = new TypeError("network down");
  sheet.failWrites = [authError, networkError];

  await assert.rejects(queue.write(entry(TODAY, { correct: 3 })), (error) => error === authError);
  await assert.rejects(
    queue.write(entry(YESTERDAY, { correct: 1 })),
    (error) => error === networkError,
  );
});

test("writes run one at a time, in order; a write waits for a failed one too", async () => {
  const { queue, sheet } = await loadedStore();
  const gate = deferred();
  sheet.hold = gate.promise;
  sheet.failWrites = [new TypeError("network down")];

  const first = queue.write(entry("2026-12-04", { correct: 1 }));
  const second = queue.write(entry(YESTERDAY, { correct: 1 }));
  const third = queue.write(entry(TODAY, { correct: 1 }));
  const outcomes = Promise.allSettled([first, second, third]);
  await settle();
  assert.equal(sheet.writes().length, 1); // the others have not started

  gate.resolve();
  const results = await outcomes;
  assert.deepEqual(
    results.map((result) => result.status),
    ["rejected", "fulfilled", "fulfilled"],
  );
  assert.deepEqual(
    sheet.writes().map(([kind, values]) => [kind, values[0]]),
    [
      ["append", "2026-12-04"],
      ["append", YESTERDAY],
      ["append", TODAY],
    ],
  );
});

test("a failed append leaves the row unknown: the retry appends again", async () => {
  const { store, queue, sheet } = await loadedStore();
  sheet.failWrites = [new TypeError("network down")];

  store.record({ date: TODAY, goal: 10, correct: 1 });
  await settle();
  assert.equal(store.days().get(TODAY).rowIndex, null);
  assert.equal(queue.parked.length, 1);

  await store.flush();
  assert.deepEqual(sheet.rows, [[TODAY, "10", "1", ""]]);
  assert.equal(store.days().get(TODAY).rowIndex, 2);
  assert.equal(queue.parked.length, 0);
});

test("an append without a row number: refresh once before the next write, then update", async () => {
  const { store, sheet } = await loadedStore();
  sheet.noRowNumber = true;

  store.record({ date: TODAY, goal: 10, correct: 1 });
  await settle();
  assert.deepEqual(sheet.calls, [["append", [TODAY, 10, 1, ""]]]);
  assert.equal(store.days().get(TODAY).rowIndex, null);

  store.record({ date: TODAY, goal: 10, correct: 2 });
  await settle();
  store.record({ date: TODAY, goal: 10, correct: 3 });
  await settle();

  assert.deepEqual(sheet.calls, [
    ["append", [TODAY, 10, 1, ""]],
    ["read"],
    ["update", 2, [TODAY, 10, 2]],
    ["update", 2, [TODAY, 10, 3]],
  ]);
  assert.deepEqual(sheet.rows, [[TODAY, "10", "3", ""]]);
});

test("a three-value update leaves a day finished elsewhere finished", async () => {
  const { store, sheet } = await loadedStore({ rows: [[TODAY, "10", "4", ""]] });
  sheet.rows[0] = [TODAY, "10", "10", "1"]; // another device finished the day

  store.record({ date: TODAY, goal: 10, correct: 5 }); // this one is behind
  await settle();
  assert.deepEqual(sheet.writes(), [["update", 2, [TODAY, 10, 5]]]);
  assert.deepEqual(sheet.rows[0], [TODAY, "10", "5", "1"]); // C lowered, D kept

  assert.equal(await store.refresh(), true);
  assert.deepEqual(
    store.days().get(TODAY),
    day(TODAY, { correct: 10, done: true, rowIndex: 2 }),
  );
});

// ------------------------------------------------------------------- load

test("load: the folded sheet rows are in days()", async () => {
  const { store, sheet, queue } = setup({
    rows: [
      [YESTERDAY, "10", "10", "1"],
      [TODAY, "8", "3", ""],
    ],
  });
  await store.load();
  await settle();
  assert.deepEqual(
    store.days(),
    new Map([
      [YESTERDAY, day(YESTERDAY, { correct: 10, done: true, rowIndex: 2 })],
      [TODAY, day(TODAY, { goal: 8, correct: 3, rowIndex: 3 })],
    ]),
  );
  assert.deepEqual(sheet.calls, [["read"]]); // nothing to write
  assert.equal(queue.flushes, 1);
});

test("load merges the pending entries over the sheet and flushes them", async () => {
  const { store, sheet, queue } = setup({
    rows: [
      [YESTERDAY, "10", "7", ""],
      [TODAY, "8", "3", ""],
    ],
    parked: [
      entry(YESTERDAY, { correct: 10, done: true }), // has a row
      entry("2026-12-04", { goal: 5, correct: 2 }), // has none
      entry(TODAY, { goal: 10, correct: 2 }), // behind the sheet
    ],
  });

  await store.load();
  assert.deepEqual(
    store.days().get(YESTERDAY),
    day(YESTERDAY, { correct: 10, done: true, rowIndex: 2 }),
  );
  assert.deepEqual(store.days().get("2026-12-04"), day("2026-12-04", { goal: 5, correct: 2 }));
  assert.deepEqual(store.days().get(TODAY), day(TODAY, { goal: 8, correct: 3, rowIndex: 3 }));

  await settle();
  assert.deepEqual(sheet.writes(), [
    ["update", 2, [YESTERDAY, 10, 10, 1]],
    ["append", ["2026-12-04", 5, 2, ""]],
    ["update", 3, [TODAY, 8, 3]], // the sheet's values, never the smaller ones
  ]);
  assert.equal(queue.parked.length, 0);
  assert.equal(store.days().get("2026-12-04").rowIndex, 4);
});

test("load: a mirror with a higher counter than the sheet is merged and submitted again", async () => {
  const { store, sheet, queue } = setup({
    rows: [[TODAY, "10", "3", ""]],
    mirror: entry(TODAY, { correct: 6 }),
  });
  await store.load();
  assert.deepEqual(store.days().get(TODAY), day(TODAY, { correct: 6, rowIndex: 2 }));
  assert.deepEqual(queue.submitted, [entry(TODAY, { correct: 6 })]);

  await settle();
  assert.deepEqual(sheet.writes(), [["update", 2, [TODAY, 10, 6]]]);
});

test("load: a mirror that is done where the sheet is not is submitted again", async () => {
  // The finishing write was in flight when the tab closed (ADR-0010 §6).
  const { store, sheet, queue } = setup({
    rows: [[TODAY, "10", "9", ""]],
    mirror: entry(TODAY, { correct: 10, done: true }),
  });
  await store.load();
  await settle();
  assert.deepEqual(queue.submitted, [entry(TODAY, { correct: 10, done: true })]);
  assert.deepEqual(sheet.writes(), [["update", 2, [TODAY, 10, 10, 1]]]);
  assert.deepEqual(sheet.rows[0], [TODAY, "10", "10", "1"]);
});

test("load: a mirror for a day without a row is submitted again", async () => {
  const { store, sheet, queue } = setup({
    rows: [[YESTERDAY, "10", "10", "1"]],
    mirror: entry(TODAY, { correct: 1 }),
  });
  await store.load();
  await settle();
  assert.deepEqual(queue.submitted, [entry(TODAY, { correct: 1 })]);
  assert.deepEqual(sheet.writes(), [["append", [TODAY, 10, 1, ""]]]);
  assert.deepEqual(store.days().get(TODAY), day(TODAY, { correct: 1, rowIndex: 3 }));
});

test("load: a mirror ahead of the sheet is submitted with the sheet's goal", async () => {
  const { store, queue } = setup({
    rows: [[TODAY, "8", "3", ""]],
    mirror: entry(TODAY, { goal: 10, correct: 6 }),
  });
  await store.load();
  assert.deepEqual(queue.submitted, [entry(TODAY, { goal: 8, correct: 6 })]);
});

test("load: a mirror whose date is already pending is written once, by the flush", async () => {
  const { store, sheet, queue } = setup({
    rows: [[TODAY, "10", "3", ""]],
    parked: [entry(TODAY, { correct: 5 })],
    mirror: entry(TODAY, { correct: 6 }),
  });
  await store.load();
  await settle();
  assert.deepEqual(queue.submitted, []);
  assert.deepEqual(sheet.writes(), [["update", 2, [TODAY, 10, 6]]]); // the merged day
  assert.equal(queue.parked.length, 0);
});

test("load: a mirror equal to the sheet is not submitted", async () => {
  for (const [row, mirror] of [
    [[TODAY, "10", "6", ""], entry(TODAY, { correct: 6 })],
    [[TODAY, "10", "10", "1"], entry(TODAY, { correct: 10, done: true })],
  ]) {
    const { store, sheet, queue } = setup({ rows: [row], mirror });
    await store.load();
    await settle();
    assert.deepEqual(queue.submitted, []);
    assert.deepEqual(sheet.writes(), []);
  }
});

test("load: a mirror behind the sheet is not submitted and lowers nothing", async () => {
  const { store, sheet, queue } = setup({
    rows: [[TODAY, "10", "10", "1"]],
    mirror: entry(TODAY, { correct: 4 }),
  });
  await store.load();
  await settle();
  assert.deepEqual(queue.submitted, []);
  assert.deepEqual(sheet.writes(), []);
  assert.deepEqual(
    store.days().get(TODAY),
    day(TODAY, { correct: 10, done: true, rowIndex: 2 }),
  );
});

test("load: an unreadable mirror is ignored", async () => {
  for (const raw of ["not json", "null", "[1,2]", '{"goal":10}', '{"date":"someday"}']) {
    const { store, queue } = setup({
      rows: [[TODAY, "10", "3", ""]],
      storage: fakeStorage({ [MIRROR_KEY]: raw }),
    });
    await store.load();
    await settle();
    assert.deepEqual(queue.submitted, [], raw);
    assert.equal(store.days().size, 1, raw);
  }
});

// ------------------------------------------- the mirror's key (#108, §5)

/** A store on `storage` whose mirror lives under `mirrorKey`. */
function storeWithMirrorKey(storage, mirrorKey, rows = []) {
  const sheet = fakeSheet(rows);
  const queue = fakeQueue();
  const store = createActivityStore({
    sheet,
    createQueue: queue.createQueue,
    storage,
    mirrorKey,
  });
  return { store, sheet, queue };
}

test("mirrorKey: record writes the mirror under it and not under MIRROR_KEY", async () => {
  const storage = fakeStorage();
  const key = `${MIRROR_KEY}.sheet-a`;
  const { store } = storeWithMirrorKey(storage, key);
  await store.load();

  store.record({ date: TODAY, goal: 10, correct: 4 });

  assert.deepEqual(JSON.parse(storage.getItem(key)), entry(TODAY, { correct: 4 }));
  assert.equal(storage.getItem(MIRROR_KEY), null);
});

test("mirrorKey: load reads the mirror under it and ignores one under MIRROR_KEY", async () => {
  const key = `${MIRROR_KEY}.sheet-a`;
  const storage = fakeStorage({
    [key]: JSON.stringify(entry(TODAY, { correct: 6 })),
    [MIRROR_KEY]: JSON.stringify(entry(YESTERDAY, { correct: 10, done: true })),
  });
  const { store, sheet, queue } = storeWithMirrorKey(storage, key, [
    [TODAY, "10", "3", ""],
  ]);
  await store.load();
  await settle();

  assert.deepEqual(store.days().get(TODAY), day(TODAY, { correct: 6, rowIndex: 2 }));
  assert.equal(store.days().has(YESTERDAY), false);
  assert.deepEqual(queue.submitted, [entry(TODAY, { correct: 6 })]);
  assert.deepEqual(sheet.writes(), [["update", 2, [TODAY, 10, 6]]]);
});

test("mirrorKey: two stores with different keys on one storage do not see each other's mirror", async () => {
  const storage = fakeStorage();
  const keyA = `${MIRROR_KEY}.sheet-a`;
  const keyB = `${MIRROR_KEY}.sheet-b`;

  // The first person finishes today's challenge in this browser.
  const first = storeWithMirrorKey(storage, keyA);
  await first.store.load();
  first.store.record({ date: TODAY, goal: 10, correct: 10 });
  await settle();
  const mirrorA = storage.getItem(keyA);
  assert.deepEqual(JSON.parse(mirrorA), entry(TODAY, { correct: 10, done: true }));

  // A second person, with another sheet, starts in the same browser.
  const second = storeWithMirrorKey(storage, keyB);
  await second.store.load();
  await settle();
  assert.equal(second.store.days().size, 0); // not the first person's day
  assert.deepEqual(second.queue.submitted, []);
  assert.deepEqual(second.sheet.writes(), []); // nothing reaches their sheet

  // What the second person records stays out of the first one's mirror.
  second.store.record({ date: TODAY, goal: 5, correct: 1 });
  assert.deepEqual(
    JSON.parse(storage.getItem(keyB)),
    entry(TODAY, { goal: 5, correct: 1 }),
  );
  assert.equal(storage.getItem(keyA), mirrorA);

  // And the first person still finds their own day at the next start.
  const again = storeWithMirrorKey(storage, keyA);
  await again.store.load();
  assert.equal(again.store.days().get(TODAY).done, true);
});

test("mirrorKey: left out, the mirror is read and written under MIRROR_KEY", async () => {
  const storage = fakeStorage({
    [MIRROR_KEY]: JSON.stringify(entry(YESTERDAY, { correct: 2 })),
  });
  const sheet = fakeSheet();
  const queue = fakeQueue();
  const store = createActivityStore({ sheet, createQueue: queue.createQueue, storage });
  await store.load();
  await settle();
  assert.deepEqual(queue.submitted, [entry(YESTERDAY, { correct: 2 })]); // read

  store.record({ date: TODAY, goal: 10, correct: 1 });
  assert.deepEqual(
    JSON.parse(storage.getItem(MIRROR_KEY)), // written
    entry(TODAY, { correct: 1 }),
  );
});

test("load rejects when the read fails; the store stays not loaded", async () => {
  const { store, sheet, queue } = setup({ mirror: entry(TODAY, { correct: 2 }) });
  const failure = new TypeError("network down");
  sheet.readError = failure;

  await assert.rejects(store.load(), (error) => error === failure);
  assert.equal(store.days().size, 0);
  assert.deepEqual(queue.submitted, []);
  assert.equal(queue.flushes, 0);
  await assert.rejects(queue.write(entry(TODAY, { correct: 2 })));
  assert.deepEqual(sheet.writes(), []);

  sheet.readError = null; // the retry of the visit
  await store.load();
  await settle();
  assert.deepEqual(sheet.writes(), [["append", [TODAY, 10, 2, ""]]]);
});

test("load resolves without waiting for the writes it starts", async () => {
  const { store, sheet } = setup({
    rows: [[TODAY, "10", "3", ""]],
    mirror: entry(TODAY, { correct: 6 }),
  });
  sheet.hold = deferred().promise; // writes never come back
  await store.load();
  assert.equal(store.days().get(TODAY).correct, 6);
});

// ---------------------------------------------------------------- refresh

test("refresh raises values and adopts row numbers", async () => {
  const { store, sheet } = await loadedStore({ rows: [[YESTERDAY, "10", "4", ""]] });
  sheet.failWrites = [new TypeError("network down")];
  store.record({ date: TODAY, goal: 10, correct: 2 }); // no row: the append failed
  await settle();

  // Another device: yesterday went up, today got a row.
  sheet.rows = [
    [YESTERDAY, "10", "7", ""],
    [TODAY, "10", "1", ""],
  ];
  assert.equal(await store.refresh(), true);

  assert.deepEqual(store.days().get(YESTERDAY), day(YESTERDAY, { correct: 7, rowIndex: 2 }));
  assert.deepEqual(store.days().get(TODAY), day(TODAY, { correct: 2, rowIndex: 3 }));
});

test("refresh never lowers a value and keeps days the sheet does not have", async () => {
  const { store, sheet } = await loadedStore({
    rows: [
      [YESTERDAY, "10", "10", "1"],
      [TODAY, "10", "6", ""],
    ],
  });
  sheet.rows = [[YESTERDAY, "10", "2", ""]]; // edited by hand, today's row gone

  assert.equal(await store.refresh(), true);
  assert.deepEqual(
    store.days().get(YESTERDAY),
    day(YESTERDAY, { correct: 10, done: true, rowIndex: 2 }),
  );
  assert.deepEqual(store.days().get(TODAY), day(TODAY, { correct: 6, rowIndex: 3 }));
});

test("refresh returns false on a failed read without changing memory", async () => {
  const { store, sheet } = await loadedStore({ rows: [[TODAY, "10", "6", ""]] });
  const before = store.days();
  sheet.readError = new TypeError("network down");

  assert.equal(await store.refresh(), false);
  assert.equal(store.days(), before);

  sheet.readError = null; // and the next one reads again
  sheet.rows = [[TODAY, "10", "8", ""]];
  assert.equal(await store.refresh(), true);
  assert.equal(store.days().get(TODAY).correct, 8);
});

test("refresh: a device that is behind sees a day finished elsewhere as done", async () => {
  const { store, sheet } = await loadedStore({ rows: [[TODAY, "10", "4", ""]] });
  assert.equal(store.days().get(TODAY).correct, 4);

  sheet.rows = [[TODAY, "10", "10", "1"]];
  assert.equal(await store.refresh(), true);
  assert.deepEqual(
    store.days().get(TODAY),
    day(TODAY, { correct: 10, done: true, rowIndex: 2 }),
  );
});

test("refresh: calls made while one is in flight share it", async () => {
  const { store, sheet } = await loadedStore({ rows: [[TODAY, "10", "4", ""]] });

  const results = await Promise.all([store.refresh(), store.refresh(), store.refresh()]);
  assert.deepEqual(results, [true, true, true]);
  assert.equal(sheet.reads(), 1);

  await store.refresh(); // a later call reads again
  assert.equal(sheet.reads(), 2);
});

// ---------------------------------------------------------------- storage

test("throwing storage: load and record still work", async () => {
  const { store, sheet } = setup({
    rows: [[YESTERDAY, "10", "10", "1"]],
    storage: throwingStorage(),
  });
  await store.load();
  assert.equal(store.days().get(YESTERDAY).done, true);

  const recorded = store.record({ date: TODAY, goal: 10, correct: 1 });
  assert.deepEqual(recorded, day(TODAY, { correct: 1 }));
  await settle();
  assert.deepEqual(sheet.writes(), [["append", [TODAY, 10, 1, ""]]]);
});

test("no storage at all (null) behaves like a throwing one", async () => {
  const sheet = fakeSheet();
  const queue = fakeQueue();
  const store = createActivityStore({
    sheet,
    createQueue: queue.createQueue,
    storage: null,
  });
  await store.load();
  store.record({ date: TODAY, goal: 10, correct: 1 });
  await settle();
  assert.deepEqual(sheet.writes(), [["append", [TODAY, 10, 1, ""]]]);
});

// ------------------------------------------------------------------ queue

test("isPending follows the queue's entries", async () => {
  const { store, sheet, queue } = await loadedStore();
  assert.equal(store.isPending(TODAY), false);

  sheet.failWrites = [new TypeError("network down")];
  store.record({ date: TODAY, goal: 10, correct: 1 });
  await settle();
  assert.equal(store.isPending(TODAY), true);
  assert.equal(store.isPending(YESTERDAY), false);
  assert.equal(store.pendingCount(), 1);

  await store.flush();
  assert.equal(store.isPending(TODAY), false);
  assert.equal(store.pendingCount(), 0);
  assert.equal(queue.flushes, 1);
});

test("a failing queue call never breaks record", async () => {
  const sheet = fakeSheet();
  const store = createActivityStore({
    sheet,
    createQueue: () => ({
      submit() {
        throw new Error("queue broke");
      },
      flush: () => Promise.reject(new Error("queue broke")),
      onStatusChange: () => () => {},
      pendingCount: () => 0,
      entries: () => [],
    }),
    storage: fakeStorage(),
  });
  await store.load();
  assert.deepEqual(
    store.record({ date: TODAY, goal: 10, correct: 1 }),
    day(TODAY, { correct: 1 }),
  );
  await settle(); // no unhandled rejection either
});

test("onStatusChange is passed through to the queue", async () => {
  const { store, queue } = setup();
  const callback = () => {};
  const unsubscribe = store.onStatusChange(callback);
  assert.deepEqual(queue.listeners, [callback]);
  assert.equal(unsubscribe(), "unsubscribed");
});
