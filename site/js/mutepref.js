// Per-device mute preference for review auto-play (issue #100, ADR-0009).
//
// Device-scoped state lives in localStorage under the `iv-flash-cards.`
// prefix (ADR-0009 rule) — deliberately not in the sheet's Settings tab:
// muting the phone on the metro must not silence the laptop at home.
// `"1"` = muted; sound on = key absent, so first-time users and existing
// users after the update start with sound on, with no migration.
//
// The value is read once, synchronously, when the preference is created
// (the mute switch must render its stored state from the first frame),
// kept in memory, and written through on every change. A storage that
// throws — blocked or unavailable — never breaks review: the toggle then
// holds for the current visit only.
//
// `storage` is injectable for tests, defaulting to the real localStorage
// (same pattern as apikey.js).

export const STORAGE_KEY = "iv-flash-cards.autoplay-muted";

/** The real localStorage, or null where even reaching for it throws
 *  (storage blocked by the browser). */
function defaultStorage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/**
 * Create the mute preference.
 *
 * @param {Pick<Storage, "getItem" | "setItem" | "removeItem"> | null} [storage]
 * @returns {{
 *   isMuted: () => boolean,
 *   setMuted: (muted: boolean) => void,
 * }}
 */
export function createMutePref(storage = defaultStorage()) {
  let muted = false; // absent, unreadable or anything but "1" = sound on
  try {
    muted = storage.getItem(STORAGE_KEY) === "1";
  } catch {
    // unreadable storage: start with sound on
  }

  /** Whether auto-play is muted (the in-memory value; no storage access). */
  function isMuted() {
    return muted;
  }

  /** Mute or unmute, and remember it on this device when storage allows. */
  function setMuted(value) {
    muted = Boolean(value);
    try {
      if (muted) storage.setItem(STORAGE_KEY, "1");
      else storage.removeItem(STORAGE_KEY);
    } catch {
      // unwritable storage: the in-memory value holds for this visit
    }
  }

  return { isMuted, setMuted };
}
