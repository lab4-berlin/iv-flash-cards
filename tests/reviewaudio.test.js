import { test } from "node:test";
import assert from "node:assert/strict";

import { createReviewAudio } from "../site/js/reviewaudio.js";
import { createClipPlayer } from "../site/js/clipplayer.js";
import { pcmToWav } from "../site/js/tts.js";

// The coordinator is tested against the REAL clip player (wired to a fake
// <audio> element and fake Drive fetches) and a fake Web Speech wrapper,
// all writing to one log — so "never overlapping, never queued" is checked
// at the level where sound would actually come out. The last section pins
// the coordinator's own generation token with bare stubs.

const RATE = 1000; // 1 sample = 1 ms, like the clipplayer/stitcher tests

/** Let promise chains (clip fetch → blob.arrayBuffer → parse) settle. */
async function settle() {
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
}

// A fully enriched row, a hand-added row without clips, a row without a
// phrase, and a second enriched row ("the next card").
const CASA = {
  word: "la casa",
  example: "La casa es grande.",
  audioWordEs: "w-casa",
  audioPhraseEs: "p-casa",
};
const MESA = {
  word: "la mesa",
  example: "La mesa es nueva.",
  audioWordEs: null,
  audioPhraseEs: null,
};
const SOL = { word: "el sol", example: null, audioWordEs: "w-sol", audioPhraseEs: null };
const LUNA = {
  word: "la luna",
  example: "La luna brilla.",
  audioWordEs: "w-luna",
  audioPhraseEs: "p-luna",
};

/**
 * Review audio wired to fakes.
 *
 * `log` records, in order, everything the engines were told to do:
 *   "pause"            the shared <audio> element was paused
 *   "play clip:<id>"   the element started that clip ("play silence" = prime)
 *   "cancel"           speech synthesis was cancelled
 *   "speak <text>"     speech synthesis spoke
 *   "speech.prime"     speech synthesis was primed
 *
 * `slow` clip IDs park their fetch until `release()`; `failing` IDs then
 * throw. `state.muted`, `state.voice` and `audio.refusePlay` can be flipped
 * mid-test.
 */
function setup({ muted = false, voice = true, slow = [], failing = [] } = {}) {
  const log = [];
  const state = { muted, voice };
  const fetched = [];
  const parked = [];

  // Every clip ID gets its own length, so the fake createUrl can name the
  // object URL after the clip it was made from (it only sees the blob).
  const msById = new Map();
  const idByBlobSize = new Map();
  function clipBlob(fileId) {
    if (!msById.has(fileId)) msById.set(fileId, 100 + msById.size);
    const wav = pcmToWav(new Uint8Array(new Int16Array(msById.get(fileId)).buffer), RATE);
    idByBlobSize.set(wav.length, fileId);
    return new Blob([wav]);
  }

  const audio = {
    src: "",
    currentTime: 0,
    paused: true,
    refusePlay: false, // simulates an autoplay refusal
    async play() {
      if (this.refusePlay) throw new Error("NotAllowedError");
      this.paused = false;
      log.push(`play ${this.src}`);
    },
    pause() {
      this.paused = true;
      log.push("pause");
    },
  };

  const clipPlayer = createClipPlayer({
    fetchClip: async (fileId) => {
      fetched.push(fileId);
      if (slow.includes(fileId)) await new Promise((r) => parked.push(r));
      if (failing.includes(fileId)) throw new Error("drive down");
      return clipBlob(fileId);
    },
    audio,
    createUrl: (blob) =>
      idByBlobSize.has(blob.size) ? `clip:${idByBlobSize.get(blob.size)}` : "silence",
    revokeUrl: () => {},
  });

  const speech = {
    isAvailable: () => state.voice,
    speak: (text) => {
      log.push(`speak ${text}`);
      return true;
    },
    cancel: () => log.push("cancel"),
    prime: () => log.push("speech.prime"),
  };

  const reviewAudio = createReviewAudio({
    clipPlayer,
    speech,
    isMuted: () => state.muted,
  });

  return {
    reviewAudio,
    log,
    state,
    audio,
    fetched,
    release: () => parked.shift()(),
    /** Only what would be audible: clip and speech starts, in order. */
    sounds: () => log.filter((e) => e.startsWith("play ") || e.startsWith("speak ")),
  };
}

// ------------------------------------------ one path: clip → voice → nothing

test("the stored clip plays when the row has one — word and phrase", async () => {
  const t = setup();
  await t.reviewAudio.auto("word", CASA);
  assert.deepEqual(t.sounds(), ["play clip:w-casa"]);

  await t.reviewAudio.auto("phrase", CASA);
  assert.deepEqual(t.sounds(), ["play clip:w-casa", "play clip:p-casa"]);
});

test("a speaker tap takes the same path as auto-play", async () => {
  const t = setup();
  assert.equal(await t.reviewAudio.tap("word", CASA), true);
  assert.equal(await t.reviewAudio.tap("phrase", CASA), true);
  assert.deepEqual(t.sounds(), ["play clip:w-casa", "play clip:p-casa"]);
});

test("Web Speech speaks the text when the row has no clip", async () => {
  const t = setup();
  await t.reviewAudio.auto("word", MESA);
  await t.reviewAudio.auto("phrase", MESA);
  assert.deepEqual(t.sounds(), ["speak la mesa", "speak La mesa es nueva."]);
  assert.deepEqual(t.fetched, []);
});

test("Web Speech speaks when the clip fetch fails", async () => {
  const t = setup({ failing: ["w-casa"] });
  await t.reviewAudio.auto("word", CASA);
  assert.deepEqual(t.sounds(), ["speak la casa"]);
});

test("Web Speech speaks when the browser refuses to start the clip", async () => {
  const t = setup();
  t.audio.refusePlay = true;
  await t.reviewAudio.auto("word", CASA);
  assert.deepEqual(t.sounds(), ["speak la casa"]);
});

test("auto-play is silent, with no error, when neither clip nor voice exists", async () => {
  const t = setup({ voice: false });
  assert.equal(await t.reviewAudio.auto("word", MESA), undefined);
  assert.deepEqual(t.sounds(), []);

  // …and the same when the clip exists but cannot be fetched.
  const u = setup({ voice: false, failing: ["w-casa"] });
  assert.equal(await u.reviewAudio.auto("word", CASA), undefined);
  assert.deepEqual(u.sounds(), []);
});

test("a card that comes back plays again; a re-tap restarts", async () => {
  const t = setup();
  await t.reviewAudio.auto("word", CASA);
  await t.reviewAudio.auto("word", CASA);
  await t.reviewAudio.tap("word", CASA);
  assert.deepEqual(t.sounds(), [
    "play clip:w-casa",
    "play clip:w-casa",
    "play clip:w-casa",
  ]);
  assert.equal(t.audio.currentTime, 0); // from the top
});

// ------------------------------------------------------------------- mute

test("auto does nothing while muted — it does not even touch the engines", async () => {
  const t = setup({ muted: true });
  await t.reviewAudio.auto("word", CASA);
  await t.reviewAudio.auto("phrase", CASA);
  await t.reviewAudio.auto("word", MESA);
  assert.deepEqual(t.log, []);
  assert.deepEqual(t.fetched, []);
});

test("tap still plays while muted: clip, or voice without a clip", async () => {
  const t = setup({ muted: true });
  assert.equal(await t.reviewAudio.tap("word", CASA), true);
  assert.equal(await t.reviewAudio.tap("phrase", MESA), true);
  assert.deepEqual(t.sounds(), ["play clip:w-casa", "speak La mesa es nueva."]);
});

test("mute is read at each call: auto follows the switch immediately", async () => {
  const t = setup();
  t.state.muted = true;
  await t.reviewAudio.auto("word", CASA);
  assert.deepEqual(t.sounds(), []);

  t.state.muted = false;
  await t.reviewAudio.auto("phrase", CASA); // the next appearance plays
  assert.deepEqual(t.sounds(), ["play clip:p-casa"]);
});

test("a tap playing while muted is not stopped by a muted auto", async () => {
  const t = setup({ muted: true });
  await t.reviewAudio.tap("word", CASA);
  const before = t.log.length;

  await t.reviewAudio.auto("phrase", CASA); // e.g. the card is revealed
  assert.equal(t.log.length, before); // nothing stopped, nothing started
  assert.equal(t.audio.paused, false);
});

// ---------------------------------------------------- rows without a phrase

test('auto("phrase") on a row without a phrase starts nothing and does not stop the word', async () => {
  const t = setup();
  await t.reviewAudio.auto("word", SOL);
  assert.equal(t.audio.paused, false); // the word is playing
  const before = t.log.length;

  await t.reviewAudio.auto("phrase", SOL);
  assert.equal(t.log.length, before); // no pause, no cancel, no start
  assert.equal(t.audio.paused, false); // the word finishes
  assert.deepEqual(t.sounds(), ["play clip:w-sol"]);
});

test("an empty-string phrase counts as no phrase", async () => {
  const t = setup();
  await t.reviewAudio.auto("phrase", { ...SOL, example: "" });
  assert.deepEqual(t.log, []);
});

test("auto without a word does nothing", async () => {
  const t = setup();
  await t.reviewAudio.auto("word", null);
  await t.reviewAudio.auto("phrase", undefined);
  assert.deepEqual(t.log, []);
});

// ------------------------------------------- never overlapping, never queued

test("a start silences both engines before it starts the clip", async () => {
  const t = setup();
  await t.reviewAudio.auto("word", CASA);
  assert.deepEqual(t.log, ["pause", "cancel", "play clip:w-casa"]);
});

test("a start silences both engines before it starts the voice", async () => {
  const t = setup();
  await t.reviewAudio.auto("word", MESA);
  // The second pause is the clip player being stopped right before the
  // fallback: speech must not play over a clip.
  assert.deepEqual(t.log, ["pause", "cancel", "pause", "speak la mesa"]);
});

test("the phrase cuts off a word that is still playing — clip over clip", async () => {
  const t = setup();
  await t.reviewAudio.auto("word", CASA);
  await t.reviewAudio.auto("phrase", CASA);
  assert.deepEqual(t.log.slice(3), ["pause", "cancel", "play clip:p-casa"]);
});

test("a clip cancels a voice that is speaking, and a voice pauses a clip", async () => {
  const t = setup();
  await t.reviewAudio.auto("word", MESA); // voice
  await t.reviewAudio.auto("word", CASA); // clip
  await t.reviewAudio.auto("word", MESA); // voice again

  const afterVoice = t.log.slice(t.log.indexOf("speak la mesa") + 1);
  assert.deepEqual(afterVoice.slice(0, 3), ["pause", "cancel", "play clip:w-casa"]);
  const afterClip = afterVoice.slice(3);
  assert.deepEqual(afterClip, ["pause", "cancel", "pause", "speak la mesa"]);
});

test("stale: slow clip for card A, then card B without a clip → only B's voice", async () => {
  const t = setup({ slow: ["w-casa"] });
  const a = t.reviewAudio.auto("word", CASA); // still fetching
  await t.reviewAudio.auto("word", MESA); // the next card, no clip
  assert.deepEqual(t.sounds(), ["speak la mesa"]);

  t.release(); // A's clip arrives late
  await a;
  await settle();
  assert.deepEqual(t.sounds(), ["speak la mesa"]); // A never plays
  assert.equal(t.audio.src, ""); // A's clip was never even loaded
});

test("stale: slow failing clip for card A, then card B's clip → no voice for A", async () => {
  const t = setup({ slow: ["w-casa"], failing: ["w-casa"] });
  const a = t.reviewAudio.auto("word", CASA); // still fetching, will fail
  await t.reviewAudio.auto("word", LUNA);
  assert.deepEqual(t.sounds(), ["play clip:w-luna"]);

  t.release(); // A's fetch fails late
  await a;
  await settle();
  assert.deepEqual(t.sounds(), ["play clip:w-luna"]); // no fallback for A
  assert.equal(t.audio.paused, false); // B's clip was not stopped either
});

test("stale: going through cards quickly leaves only the last one audible", async () => {
  const t = setup({ slow: ["w-casa", "w-sol"] });
  const a = t.reviewAudio.auto("word", CASA);
  const b = t.reviewAudio.auto("word", SOL);
  const c = t.reviewAudio.auto("word", LUNA);
  t.release();
  t.release();
  await Promise.all([a, b, c]);
  await settle();
  assert.deepEqual(t.sounds(), ["play clip:w-luna"]);
});

test("stop() silences both engines and cancels a pending start", async () => {
  const t = setup({ slow: ["w-casa"] });
  const pending = t.reviewAudio.auto("word", CASA);
  t.log.length = 0;

  t.reviewAudio.stop();
  assert.deepEqual(t.log, ["pause", "cancel"]);

  t.release(); // the clip arrives after the card has left
  await pending;
  await settle();
  assert.deepEqual(t.sounds(), []);
});

test("stop() cancels a pending voice fallback too", async () => {
  const t = setup({ slow: ["w-casa"], failing: ["w-casa"] });
  const pending = t.reviewAudio.auto("word", CASA);
  t.reviewAudio.stop();
  t.release(); // the fetch fails after the card has left
  await pending;
  await settle();
  assert.deepEqual(t.sounds(), []);
});

test("stop() pauses a clip that is playing", async () => {
  const t = setup();
  await t.reviewAudio.auto("word", CASA);
  t.reviewAudio.stop();
  assert.equal(t.audio.paused, true);
  assert.deepEqual(t.log.slice(-2), ["pause", "cancel"]);
});

// -------------------------------------------------------- the tap's verdict

test("tap resolves false only with no clip and no voice", async () => {
  const cases = [
    // [clip?, voice?, expected]
    [CASA, true, true],
    [CASA, false, true], // a clip needs no voice
    [MESA, true, true], // a voice needs no clip
    [MESA, false, false],
  ];
  for (const [word, voice, expected] of cases) {
    const t = setup({ voice });
    assert.equal(await t.reviewAudio.tap("word", word), expected);
  }
});

test("tap resolves false when the clip cannot be fetched and there is no voice", async () => {
  const t = setup({ voice: false, failing: ["w-casa"] });
  assert.equal(await t.reviewAudio.tap("word", CASA), false);
  assert.deepEqual(t.sounds(), []);
});

test("a superseded tap resolves true — the newer tap decides", async () => {
  const t = setup({ voice: false, slow: ["w-casa"], failing: ["w-casa"] });
  const first = t.reviewAudio.tap("word", CASA); // would be false on its own
  const second = await t.reviewAudio.tap("word", LUNA);
  assert.equal(second, true);

  t.release();
  assert.equal(await first, true); // no "no voice" caption for a tap that lost
});

test("a tap whose card left (stop) resolves true — no caption on Home", async () => {
  const t = setup({ voice: false, slow: ["w-casa"], failing: ["w-casa"] });
  const tap = t.reviewAudio.tap("word", CASA);
  t.reviewAudio.stop();
  t.release();
  assert.equal(await tap, true);
});

// ------------------------------------------------------------------- prime

test("prime() is a no-op while muted", () => {
  const t = setup({ muted: true });
  t.reviewAudio.prime();
  assert.deepEqual(t.log, []);
  assert.equal(t.audio.src, "");
});

test("prime() primes both engines when sound is on", () => {
  const t = setup();
  t.reviewAudio.prime(); // synchronous: everything happened by now
  assert.deepEqual(t.log, ["play silence", "speech.prime"]);
});

test("session start: prime, then the first word plays right behind it", async () => {
  const t = setup();
  t.reviewAudio.prime();
  await t.reviewAudio.auto("word", CASA);
  assert.deepEqual(t.sounds(), ["play silence", "play clip:w-casa"]);
  assert.equal(t.audio.src, "clip:w-casa"); // not left on the silence
});

test("unmuting primes and replays nothing", async () => {
  const t = setup({ muted: true });
  await t.reviewAudio.auto("word", CASA); // muted: nothing
  t.state.muted = false;
  t.reviewAudio.prime();
  await settle();
  assert.deepEqual(t.sounds(), ["play silence"]); // no word, no phrase
});

// ------------------------------- the coordinator's own token (bare stubs)

/** Stub engines; `play` resolves only when the test says so, with whatever
 *  the test says — including a late `false` the real player never sends. */
function stubs({ muted = false, voice = true } = {}) {
  const log = [];
  const plays = []; // resolvers of the pending play() calls, in order
  const clipPlayer = {
    play: (fileId) => {
      log.push(`play ${fileId}`);
      return new Promise((resolve, reject) => plays.push({ resolve, reject }));
    },
    stop: () => log.push("stop"),
    prime: () => log.push("clip.prime"),
  };
  const speech = {
    isAvailable: () => voice,
    speak: (text) => log.push(`speak ${text}`),
    cancel: () => log.push("cancel"),
    prime: () => log.push("speech.prime"),
  };
  const reviewAudio = createReviewAudio({ clipPlayer, speech, isMuted: () => muted });
  return { reviewAudio, log, plays, clipPlayer, speech };
}

test("a late failure report for a card that has left starts no fallback", async () => {
  const t = stubs();
  const a = t.reviewAudio.auto("word", CASA);
  const b = t.reviewAudio.auto("word", LUNA); // the next card took over
  t.log.length = 0;

  t.plays[0].resolve(false); // A's clip "failed", after A has left
  await a;
  assert.deepEqual(t.log, []); // no stop, no voice — nothing at all

  t.plays[1].resolve(true);
  await b;
  assert.deepEqual(t.log, []);
});

test("a late failure report after stop() starts no fallback", async () => {
  const t = stubs();
  const a = t.reviewAudio.auto("word", CASA);
  t.reviewAudio.stop();
  t.log.length = 0;

  t.plays[0].resolve(false);
  await a;
  assert.deepEqual(t.log, []);
});

test("the current start does fall back: stop the clip, then speak", async () => {
  const t = stubs();
  const a = t.reviewAudio.tap("phrase", CASA);
  assert.deepEqual(t.log, ["stop", "cancel", "play p-casa"]);

  t.plays[0].resolve(false);
  assert.equal(await a, true);
  assert.deepEqual(t.log.slice(3), ["stop", "speak La casa es grande."]);
});

test("auto never throws, even when an engine does", async () => {
  const t = stubs();
  const a = t.reviewAudio.auto("word", CASA);
  t.plays[0].reject(new Error("engine blew up"));
  assert.equal(await a, undefined); // resolved, not rejected

  t.speech.cancel = () => {
    throw new Error("synth blew up");
  };
  assert.equal(await t.reviewAudio.auto("word", CASA), undefined);
});

test("prime() never throws and still primes the other engine", () => {
  const t = stubs();
  t.clipPlayer.prime = () => {
    throw new Error("NotAllowedError");
  };
  t.reviewAudio.prime();
  assert.deepEqual(t.log, ["speech.prime"]);

  t.speech.prime = () => {
    throw new Error("synth blew up");
  };
  t.reviewAudio.prime(); // must not throw
});

test("prime() bumps nothing: a pending start still completes", async () => {
  const t = stubs();
  const a = t.reviewAudio.tap("word", MESA);
  t.reviewAudio.prime(); // e.g. unmuted while a tap is still fetching
  t.plays[0].resolve(false);
  assert.equal(await a, true);
  assert.deepEqual(t.log.slice(-2), ["stop", "speak la mesa"]);
});
