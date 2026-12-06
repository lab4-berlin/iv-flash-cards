import { test } from "node:test";
import assert from "node:assert/strict";

import { STORAGE_KEY, createMutePref } from "../site/js/mutepref.js";

function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    has: (key) => map.has(key),
  };
}

/** A storage whose every access throws (blocked storage, quota, …). */
function throwingStorage() {
  const boom = () => {
    throw new Error("SecurityError");
  };
  return { getItem: boom, setItem: boom, removeItem: boom };
}

test("the key is device-scoped: iv-flash-cards. prefix (ADR-0009)", () => {
  assert.equal(STORAGE_KEY, "iv-flash-cards.autoplay-muted");
});

test("default is sound on: nothing stored, nothing written", () => {
  const storage = fakeStorage();
  const pref = createMutePref(storage);
  assert.equal(pref.isMuted(), false);
  assert.equal(storage.has(STORAGE_KEY), false);
});

test('muting stores "1"', () => {
  const storage = fakeStorage();
  const pref = createMutePref(storage);
  pref.setMuted(true);
  assert.equal(pref.isMuted(), true);
  assert.equal(storage.getItem(STORAGE_KEY), "1");
});

test("unmuting removes the key instead of storing a value", () => {
  const storage = fakeStorage({ [STORAGE_KEY]: "1" });
  const pref = createMutePref(storage);
  pref.setMuted(false);
  assert.equal(pref.isMuted(), false);
  assert.equal(storage.has(STORAGE_KEY), false);
});

test("the value survives re-creation with the same storage (a reload)", () => {
  const storage = fakeStorage();
  createMutePref(storage).setMuted(true);
  assert.equal(createMutePref(storage).isMuted(), true);

  createMutePref(storage).setMuted(false);
  assert.equal(createMutePref(storage).isMuted(), false);
});

test('only "1" means muted: any other stored value is sound on', () => {
  for (const value of ["0", "true", ""]) {
    const pref = createMutePref(fakeStorage({ [STORAGE_KEY]: value }));
    assert.equal(pref.isMuted(), false);
  }
});

test("the value is read once: later reads come from memory", () => {
  let reads = 0;
  const storage = fakeStorage({ [STORAGE_KEY]: "1" });
  const counting = {
    ...storage,
    getItem: (key) => {
      reads += 1;
      return storage.getItem(key);
    },
  };
  const pref = createMutePref(counting);
  assert.equal(pref.isMuted(), true);
  assert.equal(pref.isMuted(), true);
  pref.setMuted(false);
  assert.equal(pref.isMuted(), false);
  assert.equal(reads, 1);
});

test("throwing storage falls back to memory: sound on, toggles for the visit", () => {
  const pref = createMutePref(throwingStorage());
  assert.equal(pref.isMuted(), false); // an unreadable value is sound on

  pref.setMuted(true); // must not throw
  assert.equal(pref.isMuted(), true);
  pref.setMuted(false);
  assert.equal(pref.isMuted(), false);
});

test("a storage that reads but cannot write still toggles in memory", () => {
  const storage = fakeStorage({ [STORAGE_KEY]: "1" });
  const readOnly = {
    getItem: storage.getItem,
    setItem: () => {
      throw new Error("QuotaExceededError");
    },
    removeItem: () => {
      throw new Error("SecurityError");
    },
  };
  const pref = createMutePref(readOnly);
  assert.equal(pref.isMuted(), true);
  pref.setMuted(false);
  assert.equal(pref.isMuted(), false);
});

test("no storage at all (null) behaves like a throwing one", () => {
  const pref = createMutePref(null);
  assert.equal(pref.isMuted(), false);
  pref.setMuted(true);
  assert.equal(pref.isMuted(), true);
});
