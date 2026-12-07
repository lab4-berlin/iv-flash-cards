// The days of the daily challenge in memory, and every read and write of
// the `Activity` worksheet (ADR-0010 §6, §7).
//
// - A correct answer updates memory at once; nothing waits for the network.
// - Writes go out one at a time, in order, and each write looks up its row
//   when it runs, so two quick answers cannot append two rows for one day.
// - A failed write is parked by the injected pending queue and retried.
// - Before a write is sent the day is mirrored to localStorage, so a day
//   finished right before the tab closes is written again at the next start.
// - Nothing is written before the first read of a visit: the pending
//   entries need the row numbers.
//
// The module imports only activity.js. Everything else is injected, so it
// stays unit-testable and does not hard-couple to sheets.js/queue.js/auth.js
// (which app.js wires in):
//   - sheet: `readRows()` → Promise<string[][]> (the values of
//     `Activity!A2:D`); `appendRow(values)` → Promise<number | null> (the
//     row it landed on); `updateRow(rowIndex, values)` → Promise<void>.
//     Failures reject; an auth failure carries `status: 401`.
//   - createQueue(write): returns `{ submit, flush, onStatusChange,
//     pendingCount, entries }` — a `createPendingQueue` of queue.js keyed by
//     date. Called once, with the store's own `write`. An entry is
//     `{ date, goal, correct, done }`.
//   - storage: localStorage-compatible; may be missing or throw.
//   - mirrorKey: the storage key of the mirror. What is kept on the device
//     belongs to one spreadsheet, so app.js passes a key that carries the
//     spreadsheet ID (as it does for the queue's key); a second account in
//     the same browser then never gets the first one's last day (#108).

import { foldRows, mergeDay, mergeDays } from "./activity.js";

export const PENDING_KEY = "iv-flash-cards.pending-activity"; // for the wiring task
export const MIRROR_KEY = "iv-flash-cards.activity-last";

/** The real localStorage, or null where even reaching for it throws. */
function defaultStorage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/**
 * A value from outside (a queue entry, the mirror) as a normalized day
 * without a row, or null when it is not a day.
 */
function asDay(value) {
  if (!value || typeof value !== "object") return null;
  const [day] = mergeDays(new Map(), [{ ...value, rowIndex: null }]).values();
  return day ?? null;
}

/** The part of a day that is queued, mirrored and written. */
function toEntry(day) {
  return {
    date: day.date,
    goal: day.goal,
    correct: day.correct,
    done: day.done,
  };
}

/**
 * Create the activity store.
 *
 * @param {object} deps
 * @param {{readRows, appendRow, updateRow}} deps.sheet
 * @param {(write: (entry: object) => Promise<void>) => object} deps.createQueue
 * @param {{getItem, setItem} | null} [deps.storage]
 * @param {string} [deps.mirrorKey] storage key of the mirror; default
 *   {@link MIRROR_KEY}
 * @returns {{load, refresh, days, record, isPending, pendingCount,
 *   onStatusChange, flush}}
 */
export function createActivityStore({
  sheet,
  createQueue,
  storage = defaultStorage(),
  mirrorKey = MIRROR_KEY,
}) {
  // Day objects and the Map are replaced, never mutated: a Map or a day
  // handed out earlier stays as it was.
  let days = new Map();
  let loaded = false;
  let lastWrite = Promise.resolve();
  let rowUnknown = false; // an append came back without its row number
  let refreshing = null;

  const queue = createQueue(write);

  function readMirror() {
    try {
      return asDay(JSON.parse(storage.getItem(mirrorKey)));
    } catch {
      return null; // missing, blocked or corrupt: there is no mirror
    }
  }

  function writeMirror(entry) {
    try {
      storage.setItem(mirrorKey, JSON.stringify(entry));
    } catch {
      // Without the mirror only the write in flight is at risk (ADR-0003).
    }
  }

  /** Start a queue call without waiting for it; the queue parks failures. */
  function detached(call) {
    try {
      Promise.resolve(call()).catch(() => {});
    } catch {
      // Nothing to do: the caller already has the day in memory.
    }
  }

  /**
   * The write given to the queue. Rejects before the first successful
   * `load()`. Writes run one at a time in the order they were requested; a
   * write waits for the one before it, whether that one succeeded or not.
   */
  function write(entry) {
    if (!loaded) {
      return Promise.reject(new Error("Activity is not loaded yet"));
    }
    const result = lastWrite.then(() => writeDay(entry));
    lastWrite = result.catch(() => {});
    return result;
  }

  /**
   * Write the day of `entry.date` as it is in memory at this moment (the
   * entry itself if memory has none): append while the row is not known,
   * else update it. An update that does not finish the day sends three
   * values and never touches column D (ADR-0010 §7).
   */
  async function writeDay(entry) {
    if (rowUnknown) {
      rowUnknown = false;
      await refresh(); // learn the row of the last append
    }
    days = mergeDays(days, [asDay(entry)]);
    const day = days.get(entry?.date);
    if (!day) return; // not a day: nothing to write, nothing to keep queued
    const { date, goal, correct, done, rowIndex } = day;
    if (rowIndex === null) {
      const row = await sheet.appendRow([date, goal, correct, done ? 1 : ""]);
      if (Number.isInteger(row) && row >= 1) {
        days = mergeDays(days, [{ ...day, rowIndex: row }]);
      } else {
        rowUnknown = true;
      }
    } else if (!done) {
      await sheet.updateRow(rowIndex, [date, goal, correct]);
    } else {
      await sheet.updateRow(rowIndex, [date, goal, correct, 1]);
    }
  }

  /**
   * First read of a visit: the sheet, with the pending entries and the
   * mirror merged on top. A mirror that is ahead of the sheet is submitted
   * again (unless its date is already pending), then the queue is flushed;
   * neither is waited for. Rejects when the read fails, and the store stays
   * not loaded.
   */
  async function load() {
    const fromSheet = foldRows(await sheet.readRows());
    const mirror = readMirror();
    // `days` first: what this visit recorded while the read was running.
    days = mergeDays(
      mergeDays(mergeDays(fromSheet, days), queue.entries().map(asDay)),
      [mirror],
    );
    loaded = true;
    if (mirror) {
      // Ahead: no row yet, or merging the mirror raises the sheet's counter
      // (which, for normalized days, includes "done where the sheet is not").
      const onSheet = fromSheet.get(mirror.date);
      const ahead =
        !onSheet || mergeDay(onSheet, mirror).correct > onSheet.correct;
      // A date the queue already holds is written by the flush below.
      if (ahead && !isPending(mirror.date)) {
        const entry = toEntry(days.get(mirror.date));
        detached(() => queue.submit(entry));
      }
    }
    detached(() => queue.flush());
  }

  /**
   * Read the sheet again and merge it into memory: row numbers come from
   * the sheet, no value in memory gets smaller. Resolves true, or false
   * when the read failed; never rejects. Calls made while one is in flight
   * share it.
   */
  function refresh() {
    if (refreshing === null) {
      refreshing = readAndMerge().finally(() => {
        refreshing = null;
      });
    }
    return refreshing;
  }

  async function readAndMerge() {
    try {
      const fromSheet = foldRows(await sheet.readRows());
      days = mergeDays(fromSheet, days);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Record the progress of a day after a correct answer. Memory and the
   * mirror are updated before this returns; the sheet write is submitted
   * to the queue and not waited for. Returns the merged day.
   */
  function record({ date, goal, correct }) {
    days = mergeDays(days, [
      { date, goal, correct, done: correct >= goal, rowIndex: null },
    ]);
    const day = days.get(date);
    const entry = toEntry(day);
    writeMirror(entry);
    detached(() => queue.submit(entry));
    return day;
  }

  /** True while the queue holds an entry for that date. */
  function isPending(date) {
    return queue.entries().some((entry) => entry?.date === date);
  }

  return {
    load,
    refresh,
    /** The current `Map<date, day>`: sheet + this device + pending. */
    days: () => days,
    record,
    isPending,
    pendingCount: () => queue.pendingCount(),
    onStatusChange: (callback) => queue.onStatusChange(callback),
    flush: () => queue.flush(),
  };
}
