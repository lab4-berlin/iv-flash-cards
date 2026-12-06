// Review audio coordinator (issue #100, ADR-0009): the single owner of what
// is audible in a review session, for both triggers — speaker taps and
// auto-play — and both engines — stored clips (clipplayer.js) and the Web
// Speech fallback (speech.js). app.js only reports moments (a word or a
// phrase appeared, the card left, mute changed); it never starts or stops
// playback on the engines itself.
//
// One path, two triggers: a sound is always "stored clip, else Web Speech,
// else nothing" (#28). Never overlapping, never queued: one generation
// token, bumped by every start and every stop(); a start first silences
// both engines and then starts exactly one, and every async continuation
// checks its token before any side effect, so a clip (or a fallback) for a
// card that has left is dropped. See docs/architecture.md, "V2: review
// audio".
//
// The dependencies are injected so the module runs under `node --test`
// (same pattern as clipplayer.js); app.js wires the real ones.

// What each kind of sound says and which stored clip carries it. The
// audio_*_es fields mean "target language" (architecture.md §V3).
const SOURCES = {
  word: (word) => ({ text: word.word, clipId: word.audioWordEs }),
  phrase: (word) => ({ text: word.example, clipId: word.audioPhraseEs }),
};

/**
 * Create the review audio coordinator.
 *
 * @param {{
 *   clipPlayer: {
 *     play: (fileId: string | null) => Promise<boolean>,
 *     stop: () => void,
 *     prime: () => void,
 *   },
 *   speech: {
 *     isAvailable: () => boolean,
 *     speak: (text: string) => boolean,
 *     cancel: () => void,
 *     prime: () => void,
 *   },
 *   isMuted: () => boolean,
 * }} deps the clip player (clipplayer.js), the Web Speech wrapper
 *   (speech.js) and the mute preference's reader (mutepref.js)
 * @returns {{
 *   tap: (kind: "word" | "phrase", word: object) => Promise<boolean>,
 *   auto: (kind: "word" | "phrase", word: object | null) => Promise<void>,
 *   stop: () => void,
 *   prime: () => void,
 * }}
 */
export function createReviewAudio({ clipPlayer, speech, isMuted }) {
  let generation = 0; // bumped per start and per stop(); stale work yields

  function silence() {
    clipPlayer.stop();
    speech.cancel();
  }

  /**
   * The start sequence shared by both triggers. Resolves false only when
   * nothing could play (no clip played, no voice) and this start is still
   * the current one; a superseded start resolves true — the newer one
   * decides.
   */
  async function start(kind, word) {
    const { text, clipId } = SOURCES[kind](word);
    const gen = ++generation;
    silence();

    const played = await clipPlayer.play(clipId);
    if (gen !== generation) return true; // the card left, or a newer start
    if (played) return true;

    clipPlayer.stop(); // speech must not play over a clip
    if (!speech.isAvailable()) return false;
    speech.speak(text);
    return true;
  }

  /**
   * A speaker tap: plays regardless of mute and replaces anything that is
   * playing. Resolves false when the caller should show the "no voice"
   * caption (#5, #71).
   */
  function tap(kind, word) {
    return start(kind, word);
  }

  /**
   * Auto-play (#100) for a word or phrase that just appeared. Starts
   * nothing — and therefore stops nothing — while muted, without a word,
   * or when the row has no such text (no phrase: the word finishes).
   * Never throws and never reports a failure: a card without audio, or a
   * browser that declines, just opens silently.
   */
  async function auto(kind, word) {
    try {
      if (isMuted() || !word || !SOURCES[kind](word).text) return;
      await start(kind, word);
    } catch {
      // silent by design
    }
  }

  /** The card or the session left the screen, or mute was switched on:
   *  cancel a pending start and silence both engines. */
  function stop() {
    generation += 1;
    silence();
  }

  /**
   * Autoplay unlock (ADR-0009): call synchronously inside the gesture that
   * starts a session or switches sound back on. A no-op while muted — a
   * muted session must not touch the audio output at all. Never throws.
   */
  function prime() {
    if (isMuted()) return;
    try {
      clipPlayer.prime();
    } catch {
      // a refusal is not an error
    }
    try {
      speech.prime();
    } catch {
      // a refusal is not an error
    }
  }

  return { tap, auto, stop, prime };
}
