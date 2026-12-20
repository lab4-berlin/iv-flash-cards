// Pending-write queues (ADR-0003, ADR-0010 §6).
//
// Three layers in this module:
//   1. A pure core for the review queue (entry building, enqueue with
//      per-row dedupe, serialization) — no DOM, no network, no localStorage.
//   2. `createPendingQueue(deps)` — the generic retry mechanism: immediate
//      attempt, one silent re-auth on a 401, a persisted queue with one
//      entry per key, a retry timer, flush in order. What an entry is, which
//      key it has, where it is stored and how it is written are injected.
//   3. `createWriteQueue(deps)` — the review queue: a thin wrapper over
//      layer 2, keyed by sheet row. Dependencies are injected so the module
//      stays unit-testable and does not hard-couple to auth.js/sheets.js
//      (which app.js wires in):
//        - writeStats(entry): writes the entry's G:L stats values to its row
//          (e.g. a wrapper around sheets.writeStats with the current token);
//          must reject with an error carrying `status: 401` on auth failure.
//        - refreshAuth(): one silent re-auth attempt; resolves true when a
//          fresh token is available (auth.js).
//        - storage: localStorage-compatible {getItem,setItem,removeItem};
//          defaults to globalThis.localStorage.
//        - storageKey: where the queue is kept; app.js passes a key that
//          carries the spreadsheet ID (#120), so one spreadsheet never
//          replays another one's entries.

export const STORAGE_KEY = "iv-flash-cards.pending-writes";

// ---------------------------------------------------------------- pure core

/**
 * Snapshot the app-owned stats of a word as a queue entry. Entries carry the
 * full target cell values (not deltas), so replaying them is idempotent —
 * last write wins (ADR-0003).
 */
export function wordToEntry(word) {
  return {
    rowIndex: word.rowIndex,
    timesShown: word.timesShown,
    timesRight: word.timesRight,
    timesWrong: word.timesWrong,
    lastReviewed: word.lastReviewed ?? null,
    intervalDays: word.intervalDays,
    dueDate: word.dueDate ?? null,
  };
}

const rowKey = (entry) => entry.rowIndex;
const isRowEntry = (entry) => Number.isInteger(entry?.rowIndex);

/** `entries` without any entry of the same key, and `entry` at the end. */
function enqueueBy(entries, entry, keyOf) {
  const key = keyOf(entry);
  return [...entries.filter((e) => keyOf(e) !== key), entry];
}

/**
 * Parse a persisted queue, keeping the entries `isEntry` accepts. Anything
 * unreadable (corrupt JSON, not an array) yields an empty queue.
 */
function parseEntries(raw, isEntry) {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return isEntry ? parsed.filter((e) => isEntry(e)) : parsed;
  } catch {
    return [];
  }
}

/**
 * Add an entry to the queue. Any older entry for the same row is dropped
 * (its values are superseded — last write per row wins), the new entry goes
 * to the end. Returns a new array.
 */
export function enqueue(entries, entry) {
  return enqueueBy(entries, entry, rowKey);
}

/** Serialize a queue for persistence. */
export function serialize(entries) {
  return JSON.stringify(entries);
}

/**
 * Parse a persisted queue. Anything unreadable (corrupt JSON, wrong shape)
 * yields an empty queue rather than an error.
 */
export function deserialize(raw) {
  return parseEntries(raw, isRowEntry);
}

// ---------------------------------------------- storage + fetch glue

function isAuthError(error) {
  return error != null && error.status === 401;
}

/**
 * Create a persisted pending queue: the retry mechanism of ADR-0003, for any
 * kind of entry. Entries must be JSON-serializable and carry their full
 * target values (not deltas), so replaying one is idempotent.
 *
 * @param {object} deps
 * @param {string} deps.storageKey localStorage key of this queue
 * @param {(entry: any) => string | number} deps.keyOf at most one pending
 *   entry per key — a newer entry replaces the older one
 * @param {(entry: any) => Promise<void>} deps.write must reject with an
 *   error carrying `status: 401` on auth failure
 * @param {() => Promise<boolean>} [deps.refreshAuth] one silent re-auth
 *   attempt; resolves true when a fresh token is available
 * @param {(value: any) => boolean} [deps.isEntry] filter for persisted
 *   entries; values it rejects are dropped when the queue is read back
 * @param {{getItem,setItem,removeItem}} [deps.storage]
 * @param {number} [deps.retryIntervalMs] retry timer while the queue is
 *   non-empty; 0 disables the timer (used in tests). Default 30s.
 * @returns {{submit, flush, onStatusChange, pendingCount, entries}}
 */
export function createPendingQueue({
  storageKey,
  keyOf,
  write,
  refreshAuth,
  isEntry,
  storage = globalThis.localStorage,
  retryIntervalMs = 30_000,
}) {
  let pending = parseEntries(storage.getItem(storageKey), isEntry);
  const listeners = new Set();
  let timer = null;
  let flushing = false;

  function notify() {
    for (const listener of listeners) listener({ pendingCount: pending.length });
  }

  function persist() {
    if (pending.length === 0) {
      storage.removeItem(storageKey);
      stopTimer();
    } else {
      storage.setItem(storageKey, serialize(pending));
      startTimer();
    }
    notify();
  }

  function startTimer() {
    if (timer !== null || retryIntervalMs <= 0) return;
    timer = setInterval(() => {
      flush();
    }, retryIntervalMs);
  }

  function stopTimer() {
    if (timer === null) return;
    clearInterval(timer);
    timer = null;
  }

  /**
   * Try to write one entry. On a 401, ask for one silent re-auth and retry
   * once. Returns true when the write went through.
   */
  async function attemptWrite(entry) {
    try {
      await write(entry);
      return true;
    } catch (error) {
      if (!isAuthError(error) || !refreshAuth) return false;
    }
    let refreshed = false;
    try {
      refreshed = await refreshAuth();
    } catch {
      refreshed = false;
    }
    if (!refreshed) return false;
    try {
      await write(entry);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Attempt the write immediately; on failure park the entry in the
   * persisted pending queue (the caller stays optimistic).
   */
  async function submit(entry) {
    if (await attemptWrite(entry)) {
      // A successful fresh write supersedes any queued value for this key.
      const key = keyOf(entry);
      if (pending.some((e) => keyOf(e) === key)) {
        pending = pending.filter((e) => keyOf(e) !== key);
        persist();
      }
      return;
    }
    pending = enqueueBy(pending, entry, keyOf);
    persist();
  }

  /**
   * Replay the queue in order. Stops at the first entry that still fails
   * (the rest keep their order for the next attempt). Called by the owner
   * on start and after re-auth, and by the internal timer while non-empty.
   */
  async function flush() {
    if (flushing) return;
    flushing = true;
    try {
      while (pending.length > 0) {
        const ok = await attemptWrite(pending[0]);
        if (!ok) break;
        pending = pending.slice(1);
        persist();
      }
    } finally {
      flushing = false;
    }
  }

  /**
   * Subscribe to the queue status (e.g. for the "N unsaved reviews"
   * banner). The callback fires immediately with the current state and on
   * every change. Returns an unsubscribe function.
   */
  function onStatusChange(callback) {
    listeners.add(callback);
    callback({ pendingCount: pending.length });
    return () => listeners.delete(callback);
  }

  function pendingCount() {
    return pending.length;
  }

  /** The queued entries, in order — a copy of the list. */
  function entries() {
    return [...pending];
  }

  // If a previous session left entries behind, keep the retry timer alive
  // until the owner flushes them.
  if (pending.length > 0) startTimer();

  return { submit, flush, onStatusChange, pendingCount, entries };
}

/**
 * Move the entries stored under `fromKey` into the queue stored under
 * `toKey`, then remove `fromKey` — whatever it held, readable or not. An
 * entry already under `toKey` replaces one of the same row. Run once, before
 * the queue of `toKey` is created; with nothing under `fromKey` it does
 * nothing.
 */
function adoptEntries(storage, fromKey, toKey) {
  const raw = storage.getItem(fromKey);
  if (raw === null || raw === undefined) return;
  const adopted = parseEntries(raw, isRowEntry);
  if (adopted.length > 0) {
    const own = parseEntries(storage.getItem(toKey), isRowEntry);
    const merged = [...adopted, ...own].reduce((all, entry) => enqueueBy(all, entry, rowKey), []);
    storage.setItem(toKey, serialize(merged));
  }
  storage.removeItem(fromKey);
}

/**
 * Create the write-back queue of the review stats: a pending queue keyed by
 * sheet row, stored under `storageKey` ({@link STORAGE_KEY} by default).
 *
 * @param {object} deps
 * @param {(entry: object) => Promise<void>} deps.writeStats
 * @param {() => Promise<boolean>} [deps.refreshAuth]
 * @param {string} [deps.storageKey] one queue per spreadsheet: app.js passes
 *   `STORAGE_KEY + "." + spreadsheetId` (#120)
 * @param {string} [deps.adoptKey] a key whose entries this queue takes over
 *   once, when it is created, and removes (the unsuffixed {@link STORAGE_KEY}
 *   of before #120, whose entries do not say which account wrote them)
 * @param {{getItem,setItem,removeItem}} [deps.storage]
 * @param {number} [deps.retryIntervalMs] retry timer while the queue is
 *   non-empty; 0 disables the timer (used in tests). Default 30s.
 * @returns {{recordGrade, flush, onStatusChange, pendingCount}}
 */
export function createWriteQueue({
  writeStats,
  refreshAuth,
  storageKey = STORAGE_KEY,
  adoptKey,
  storage = globalThis.localStorage,
  retryIntervalMs = 30_000,
} = {}) {
  if (adoptKey && adoptKey !== storageKey) adoptEntries(storage, adoptKey, storageKey);
  const queue = createPendingQueue({
    storageKey,
    keyOf: rowKey,
    write: writeStats,
    refreshAuth,
    isEntry: isRowEntry,
    storage,
    retryIntervalMs,
  });

  /**
   * Record a graded card: attempt the sheet write immediately; on failure
   * park the entry in the persisted pending queue (UI stays optimistic).
   */
  async function recordGrade(word) {
    await queue.submit(wordToEntry(word));
  }

  return {
    recordGrade,
    flush: queue.flush,
    onStatusChange: queue.onStatusChange,
    pendingCount: queue.pendingCount,
  };
}
