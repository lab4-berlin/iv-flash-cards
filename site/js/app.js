// App shell: home screen + navigation (issue #42) around the review session
// state machine (issue #15). Wires auth, sheets, scheduler and the
// write-back queue into the UI designed in design/home-screen.md and
// design/flashcard-review.md.
//
// States: loading → signin? → onboarding? → (empty | home) → reviewing →
// done → home; Import (issue #37, importscreen.js), Listen (issue #41,
// listenscreen.js) and the challenge finish screen (issue #110,
// finishscreen.js) are their own screens. Error screen on startup read
// failure; sync banner driven by the two pending queues.
//
// Home shows the streak and the Daily challenge (issue #101/#108,
// ADR-0010): the day history lives in `activity` (activitystore.js), read
// with the words at startup and again whenever Home comes to the front.
//
// A session is a Practice session (one mode, the due queue) or the daily
// challenge (issue #109): the same two screens, with the format chosen per
// word. The rules of the challenge are in dailyset.js and challenge.js;
// this file only connects them to the screens.
//
// Startup resolves the user's sheet by discovery (ADR-0008, #76): config.js
// keeps only the OAuth client ID.

import * as config from "./config.js";
import * as auth from "./auth.js";
import {
  setSpreadsheetId,
  ensureHeader,
  ensureTabs,
  loadWords,
  writeStats,
  appendWords,
  writeAudioRefs,
  writePhrase,
  writePhraseTranslation,
  readActivityRows,
  appendActivityRow,
  updateActivityRow,
} from "./sheets.js";
import { readSettings, writeLearningLanguage } from "./settings.js";
import { forLanguage } from "./model.js";
import {
  buildQueue,
  buildAheadQueue,
  grade,
  requeue,
  nextDue,
} from "./scheduler.js";
import {
  createWriteQueue,
  createPendingQueue,
  STORAGE_KEY as REVIEW_QUEUE_KEY,
} from "./queue.js";
import {
  DEFAULT_GOAL,
  parseGoal,
  todayStatus,
  streak,
  strip,
  everFinished,
} from "./activity.js";
import { createActivityStore, PENDING_KEY, MIRROR_KEY } from "./activitystore.js";
import { challengeButton, finishStreak } from "./homeflow.js";
import { selectDailySet, wordFormat } from "./dailyset.js";
import { createChallenge, counterText } from "./challenge.js";
import { renderStreakBlock } from "./streakblock.js";
import { initFinishScreen } from "./finishscreen.js";
import { choicesAvailable, buildQuestion } from "./distractors.js";
import * as speech from "./speech.js";
import * as apikey from "./apikey.js";
import { enrichWord, translatePhrase } from "./gemini.js";
import { synthesize } from "./tts.js";
import {
  ensureFolder,
  uploadClip,
  fetchClip,
  ensureSpreadsheet,
  resetSpreadsheetCache,
} from "./drive.js";
import { createImporter } from "./importer.js";
import { initImportScreen } from "./importscreen.js";
import { createPlayer } from "./player.js";
import { initListenScreen } from "./listenscreen.js";
import { createClipPlayer, cardClipIds } from "./clipplayer.js";
import { createReviewAudio } from "./reviewaudio.js";
import { createMutePref } from "./mutepref.js";
import { nextStep } from "./onboardflow.js";
import { initOnboardScreen } from "./onboardscreen.js";

const $ = (id) => document.getElementById(id);

const els = {
  banner: $("banner"),
  progress: $("progress"),
  progressCount: $("progress-count"),
  progressFill: $("progress-fill"),
  card: $("card"),
  cardFront: $("card-front"),
  cardBack: $("card-back"),
  newTag: $("new-tag"),
  wordFront: $("word-front"),
  wordBack: $("word-back"),
  translation: $("translation"),
  phraseRow: $("phrase-row"),
  phrase: $("phrase"),
  hint: $("hint"),
  grades: $("grades"),
  keys: $("keys"),
  btnWrong: $("btn-wrong"),
  btnRight: $("btn-right"),
  btnSignin: $("btn-signin"),
  signinHint: $("signin-hint"),
  btnRetry: $("btn-retry"),
  btnDone: $("btn-done"),
  btnClose: $("btn-close"),
  btnMute: $("btn-mute"),
  linkSheet: $("link-sheet"),
  homeStreak: $("home-streak"),
  homeFirst: $("home-first"),
  btnChallenge: $("btn-challenge"),
  challengeLine1: $("challenge-line1"),
  challengeLine2: $("challenge-line2"),
  challengeDone: $("challenge-done"),
  challengeDoneLine1: $("challenge-done-line1"),
  challengeDoneLine2: $("challenge-done-line2"),
  homeStatus: $("home-status"),
  btnCards: $("btn-cards"),
  btnChoices: $("btn-choices"),
  choicesCaption: $("choices-caption"),
  btnListen: $("btn-listen"),
  btnImport: $("btn-import"),
  btnImportEmpty: $("btn-import-empty"),
  doneStats: $("done-stats"),
  doneWarn: $("done-warn"),
  choiceBack: $("choice-back"),
  phraseChoice: $("phrase-choice"),
  options: $("options"),
  btnNext: $("btn-next"),
  speakWordFront: $("speak-word-front"),
  speakWordBack: $("speak-word-back"),
  speakPhrase: $("speak-phrase"),
  speakPhraseChoice: $("speak-phrase-choice"),
  voiceCaption: $("voice-caption"),
};

const optionButtons = [...els.options.querySelectorAll(".opt")];

// Everything below the progress row. In a challenge the fade between two
// words covers all of it as one unit (design/daily-challenge.md §2).
const FADE_UNIT = [els.card, els.options, els.btnNext, els.grades, els.keys];

const MESSAGE_STATES = [
  "state-loading",
  "state-signin",
  "state-error",
  "state-home",
  "state-finish",
  "state-listen",
  "state-empty",
  "state-done",
  "state-import",
  "state-onboard-setup",
  "state-onboard-language",
  "state-onboard-key",
  "state-onboard-error",
];

const FADE_MS = 150;

// Challenge only: a word takes no answer for this long after it appeared
// (design/daily-challenge.md §2).
const ANSWER_DELAY_MS = 300;

let words = []; // the loaded vocabulary; grading mutates its entries

// The active learning language (#65/#78): `Settings!learning_language`,
// read once per visit by `begin` (default "es" when unset). Every
// `loadWords` result is filtered through model.js `forLanguage` with this
// code — the ONE place the language rule applies; everything downstream
// (scheduler, distractors, playlists, home counts, import dedupe,
// backfill) consumes `words` and needs no filter of its own.
let learningLanguage = "es";

/** Record the active language wherever it gets decided (startup read or
 *  the onboarding picker) and point the Web Speech fallback at it. */
function setLearningLanguage(code) {
  learningLanguage = code || "es";
  speech.setLanguage(learningLanguage);
}
// The running session, or null:
// - Practice:  { kind: "practice", mode: "cards" | "choices", queue, today,
//                knew, didnt }
// - challenge: { kind: "challenge", day, goal, challenge, choicesOk,
//                answers, streakBefore } — `day` is taken once, at the
//   start, and is the day of every grade and every `Activity` write of the
//   sitting, also after midnight (ADR-0010 §8); `challenge` is the sitting
//   of challenge.js.
let session = null;
// The format of the word on screen, set by renderWord: in Practice the
// session's mode for every word, in a challenge chosen per word
// (ADR-0010 §5).
let format = "cards";
let revealed = false; // card: back face shown
let question = null; // choices: { word, options, correctIndex }
let answered = false; // choices: an option was picked
// Challenge only.
let shownAt = 0; // when the word on screen appeared (performance.now())
let leaving = false; // the word on screen was dismissed; the next is on its way
let currentState = null; // the visible MESSAGE_STATES id, or "card"

// ------------------------------------------------------------ access token

// The one silent token request that is running, or null (bug #119).
// auth.requestToken() replaces the token client's callback on every call,
// so of two overlapping requests the first would never settle. Everything
// that needs a token without a click therefore shares this one request:
// freshToken() and the refreshAuth of both pending queues.
let silentRequest = null;

/** The silent token request that is already running, else a new one. */
function silentToken() {
  if (silentRequest === null) {
    const request = auth.requestToken({ silent: true }).finally(() => {
      if (silentRequest === request) silentRequest = null;
    });
    silentRequest = request;
  }
  return silentRequest;
}

/** A valid token: the one in memory, or a silently refreshed one when it
 *  has run out (the OAuth token lives for an hour; an import run, an open
 *  end screen or Home left overnight outlive it). Rejects when no token
 *  can be had without a click. */
async function freshToken() {
  return auth.getToken() ?? silentToken();
}

/** The one silent re-auth attempt of a pending queue. It is called after
 *  a 401, so it asks for a new token even when the one in memory still
 *  looks valid. Resolves true when a fresh token is there. */
async function refreshAuth() {
  try {
    await silentToken();
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------- write-back queue

// What the review queue keeps on the device belongs to one spreadsheet
// (#120): it is created in `begin()`, once the spreadsheet is known, under a
// key that carries its ID. One queue per page load.
let writeQueue = null;

/** Create the review queue of the spreadsheet `id` and hook up the banner.
 *  The unsuffixed key of before #120 is taken over by the first spreadsheet
 *  that gets here — its entries do not say which account wrote them. */
function createReviewQueue(id) {
  writeQueue = createWriteQueue({
    writeStats: async (entry) => {
      const token = auth.getToken();
      if (!token) {
        throw Object.assign(new Error("Not signed in"), { status: 401 });
      }
      return writeStats(token, entry);
    },
    refreshAuth,
    storageKey: `${REVIEW_QUEUE_KEY}.${id}`,
    adoptKey: REVIEW_QUEUE_KEY,
  });
  // The Practice end screen's "N unsaved reviews" line counts reviews only.
  writeQueue.onStatusChange(({ pendingCount }) => {
    renderBanner();
    renderDoneWarn(pendingCount);
  });
}

// ------------------------------------------ day history (ADR-0010, #108)

// The days of the daily challenge: memory + every `Activity` read and
// write (activitystore.js). Created in `begin()`, once the spreadsheet is
// known, because what it keeps on the device (the mirror and the pending
// queue) belongs to one spreadsheet. One store per page load.
let activity = null;
let activitySheetId = null; // the spreadsheet `activity` was created for

// `Settings!daily_goal` (ADR-0010 §3): set in `begin()`, read again
// whenever Home comes to the front. The app never writes it.
let dailyGoal = DEFAULT_GOAL;

/** Create the day store of the spreadsheet `id` and hook up the banner. */
function createActivity(id) {
  activitySheetId = id;
  activity = createActivityStore({
    sheet: {
      readRows: async () => readActivityRows(await freshToken()),
      appendRow: async (values) => appendActivityRow(await freshToken(), values),
      updateRow: async (rowIndex, values) =>
        updateActivityRow(await freshToken(), rowIndex, values),
    },
    createQueue: (write) =>
      createPendingQueue({
        storageKey: `${PENDING_KEY}.${id}`,
        keyOf: (e) => e.date,
        isEntry: (e) => typeof e?.date === "string",
        write,
        refreshAuth,
      }),
    mirrorKey: `${MIRROR_KEY}.${id}`,
  });
  activity.onStatusChange(renderBanner);
}

/** Today's challenge for Home and the session: `{ state, goal, correct }`
 *  (activity.js `todayStatus`). */
function challengeStatus(today = localToday()) {
  return todayStatus(activity.days(), today, {
    dailyGoal,
    wordCount: words.length,
  });
}

// ---------------------------------------------------------------- sync banner

/** Writes waiting in either pending queue: review stats and day history. */
function pendingTotal() {
  return (writeQueue?.pendingCount() ?? 0) + (activity?.pendingCount() ?? 0);
}

/** The sync banner is visible while either queue holds a write. */
function renderBanner() {
  els.banner.hidden = pendingTotal() === 0;
}

// ------------------------------------------------------------------- helpers

function isoLocal(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function localToday() {
  return isoLocal(new Date());
}

function localTomorrow() {
  const date = new Date();
  date.setDate(date.getDate() + 1);
  return isoLocal(date);
}

/** Show one screen; everything else (incl. the card chrome) follows. */
function showState(name) {
  currentState = name;
  for (const id of MESSAGE_STATES) $(id).hidden = id !== name;
  els.card.hidden = name !== "card";
  els.progress.hidden = name !== "card";
  if (name !== "card") {
    els.grades.hidden = true;
    els.keys.hidden = true;
    els.options.hidden = true;
    els.btnNext.hidden = true;
  }
  // A click leaves the keyboard focus on its button, and the button is
  // hidden with its screen. The browser takes the focus away from a hidden
  // element only a moment later; an Enter before that would press the
  // button again — Next in Choices would start the session anew (bug #132).
  const focused = document.activeElement;
  if (focused && focused !== document.body && focused.getClientRects().length === 0) {
    focused.blur();
  }
}

let fadeCount = 0; // fades started so far; tells the latest one

/**
 * 150ms opacity fade on card reveal/advance (the only animation). The
 * update is dropped when the session it was scheduled for is gone by then
 * (✕ during the fade): a card must not render — or auto-play (#100) —
 * onto Home.
 *
 * In Practice the card fades. In a challenge everything below the progress
 * row fades as one unit (issue #109): a Card and a question put different
 * parts on screen, and no part of the old word may stay visible beside the
 * new one.
 */
function withFade(update) {
  const scheduledFor = session;
  const fade = ++fadeCount;

  if (scheduledFor?.kind !== "challenge") {
    els.card.classList.add("fading");
    setTimeout(() => {
      if (session === scheduledFor) update();
      els.card.classList.remove("fading");
    }, FADE_MS);
    return;
  }

  for (const el of FADE_UNIT) el.classList.add("fading");
  setTimeout(() => {
    if (session !== scheduledFor) {
      // ✕ during the fade. The card stays with a later fade, if one runs.
      for (const el of FADE_UNIT) {
        if (el !== els.card || fade === fadeCount) el.classList.remove("fading");
      }
      return;
    }
    update();
    if (fade !== fadeCount) return; // a later fade of this session ends it
    // The unit comes back together, every part from 0 in the same frame:
    // - This timer can come a frame before the fade-out is over. A part
    //   caught on its way would turn back at once, ahead of the others —
    //   so the fade-out is ended first.
    // - A part the update has just put on screen was not displayed until
    //   now. Reading the layout makes it start transparent.
    for (const el of FADE_UNIT) {
      for (const animation of el.getAnimations?.() ?? []) animation.finish();
    }
    void els.card.offsetWidth;
    for (const el of FADE_UNIT) el.classList.remove("fading");
  }, FADE_MS);
}

// ------------------------------------------------------------------ rendering

/**
 * The word the session is at: the head of the Practice queue, or the
 * current word of the challenge (null once it is finished). The one place
 * the renderers, grading and audio take their word from.
 */
function currentWord() {
  if (session.kind === "challenge") {
    return session.challenge.current()?.word ?? null;
  }
  return session.queue[0];
}

/**
 * Progress row. Practice: the position in the queue. Challenge: the words
 * answered correctly out of today's goal, plus the words waiting to be
 * repeated (challenge.js `counterText`); the bar is the same fraction.
 */
function renderProgress() {
  if (session.kind === "challenge") {
    const counter = session.challenge.counter();
    els.progressCount.textContent = counterText(counter);
    els.progressFill.style.width = `${(counter.correct / counter.goal) * 100}%`;
    return;
  }
  const graded = session.knew + session.didnt;
  const total = graded + session.queue.length;
  els.progressCount.textContent = `${graded + 1} / ${total}`;
  els.progressFill.style.width = `${(graded / total) * 100}%`;
}

/**
 * Show the word the session is at, in its format. Practice: the session's
 * mode. Challenge: dailyset.js `wordFormat` decides per word — Card or
 * Choices, and whether the card carries the "NEW WORD" tag.
 */
function renderWord() {
  const word = currentWord();
  let newTag = false;
  if (session.kind === "challenge") {
    const { returning } = session.challenge.current();
    ({ format, newTag } = wordFormat(word, {
      returning,
      choicesOk: session.choicesOk,
    }));
  } else {
    format = session.mode;
  }
  leaving = false;
  shownAt = performance.now();
  if (format === "choices") renderChoice(word);
  else renderCard(word, newTag);
}

/**
 * Render the front of a card. `newTag`: the "NEW WORD" tag of the
 * challenge (front only; never in Practice).
 */
function renderCard(word, newTag) {
  revealed = false;
  prepareAudio(word);
  els.newTag.hidden = !newTag;
  els.wordFront.textContent = word.word;
  els.wordBack.textContent = word.word;
  els.translation.textContent = word.translation;
  els.phraseRow.hidden = word.example === null;
  els.phrase.textContent = word.example ?? "";
  els.cardFront.hidden = false;
  els.cardBack.hidden = true;
  els.choiceBack.hidden = true;
  els.hint.hidden = false;
  els.grades.hidden = true;
  els.keys.hidden = true;
  els.options.hidden = true;
  els.btnNext.hidden = true;
  els.card.classList.remove("choices", "answered");
  els.card.style.cursor = "pointer";
  renderProgress();
  void reviewAudio.auto("word", word);
}

/** Render a multiple-choice question (design/multiple-choice.md). */
function renderChoice(word) {
  answered = false;
  // Availability is checked at session start and the vocabulary doesn't
  // change mid-session, so a question always exists here.
  question = { word, ...buildQuestion(words, word, Math.random) };
  prepareAudio(word);
  els.newTag.hidden = true;
  els.wordFront.textContent = word.word;
  els.cardFront.hidden = false;
  els.cardBack.hidden = true;
  els.choiceBack.hidden = true;
  els.hint.hidden = true;
  els.grades.hidden = true;
  els.keys.hidden = true;
  els.card.classList.add("choices");
  els.card.classList.remove("answered");
  els.card.style.cursor = "default"; // the card is not tappable pre-answer
  for (const [i, button] of optionButtons.entries()) {
    button.classList.remove("correct", "wrong", "faded");
    button.disabled = false;
    button.querySelector(".label").textContent = question.options[i];
  }
  els.options.hidden = false;
  els.btnNext.hidden = true;
  renderProgress();
  void reviewAudio.auto("word", word);
}

/** Words answered in this session so far. */
function answersSoFar() {
  return session.kind === "challenge"
    ? session.answers
    : session.knew + session.didnt;
}

function reveal() {
  if (!session || revealed) return;
  revealed = true;
  const word = currentWord();
  const answersBefore = answersSoFar();
  withFade(() => {
    els.cardFront.hidden = true;
    els.cardBack.hidden = false;
    els.newTag.hidden = true; // the tag belongs to the front
    els.hint.hidden = true;
    els.grades.hidden = false;
    els.keys.hidden = false;
    els.card.style.cursor = "default";
    // Graded during the fade (Space, then 1/2 right away): the card has
    // already left, so its phrase must not start.
    if (answersSoFar() === answersBefore) {
      void reviewAudio.auto("phrase", word);
    }
  });
}

function renderDoneWarn(pendingCount) {
  els.doneWarn.hidden = pendingCount === 0;
  els.doneWarn.textContent =
    pendingCount === 1
      ? "1 unsaved review — retrying in the background"
      : `${pendingCount} unsaved reviews — retrying in the background`;
}

function showDone() {
  const reviewed = session.knew + session.didnt;
  els.doneStats.textContent = `${reviewed} reviewed · ${session.knew} knew · ${session.didnt} didn't`;
  renderDoneWarn(writeQueue?.pendingCount() ?? 0);
  session = null;
  reviewAudio.stop();
  showState("state-done");
}

// ------------------------------------------------- home (design/home-screen.md)

/**
 * Home status line: "N due · M words", or in the nothing-due state
 * "Nothing due · next 12 tomorrow" (date form when it isn't tomorrow).
 */
function homeStatusText(dueCount, today) {
  if (dueCount > 0) {
    const noun = words.length === 1 ? "word" : "words";
    return `${dueCount} due · ${words.length} ${noun}`;
  }
  const info = nextDue(words, today);
  if (!info) return "Nothing due";
  const when = info.date === localTomorrow() ? "tomorrow" : `on ${info.date}`;
  return `Nothing due · next ${info.count} ${when}`;
}

/**
 * The Daily challenge control for a homeflow `challengeButton` view: the
 * solid button with its second line and accessible name (start /
 * continue), or — once today is done — the panel that takes its place.
 * The panel is text, not a button, so it cannot be focused or activated.
 */
function renderChallenge(view) {
  const done = view?.state === "done";
  els.btnChallenge.hidden = !view || done;
  els.challengeDone.hidden = !done;
  if (!view) return;
  if (done) {
    els.challengeDoneLine1.textContent = view.line1;
    els.challengeDoneLine2.textContent = view.line2;
  } else {
    els.challengeLine1.textContent = view.line1;
    els.challengeLine2.textContent = view.line2;
    els.btnChallenge.setAttribute("aria-label", view.name);
  }
}

/**
 * Render Home from memory — the (locally graded) word list and the days in
 * `activity` — for the device's today (issue #108, design/home-screen.md):
 * the streak block, the first-time message while no challenge was ever
 * finished, the Daily challenge in its state, and the Practice group with
 * its status line. No Practice button is ever solid; Choices disables
 * (with a persistent caption) while the vocabulary can't fill a 4-option
 * question. Reads nothing from the network.
 */
function showHome() {
  session = null;
  reviewAudio.stop();
  const today = localToday();
  const days = activity.days();
  const dueQueue = buildQueue(words, today);
  const nothingDue = dueQueue.length === 0;
  const available = choicesAvailable(words);

  renderStreakBlock(els.homeStreak, {
    count: streak(days, today),
    strip: strip(days, today),
  });
  els.homeFirst.hidden = everFinished(days);
  renderChallenge(challengeButton(challengeStatus(today)));

  els.homeStatus.textContent = homeStatusText(dueQueue.length, today);
  els.btnChoices.classList.toggle("outline", available);
  els.btnChoices.classList.toggle("disabled", !available);
  els.btnChoices.disabled = !available;
  els.choicesCaption.hidden = available;
  showState("state-home");

  // Warm the clips of the first card either session button would open, so
  // its word starts as the card opens (#100): the head of the due queue,
  // or of the review-ahead queue when nothing is due — as in startSession.
  const firstCard = (nothingDue ? buildAheadQueue(words, today) : dueQueue)[0];
  if (firstCard) clipPlayer.preload(cardClipIds(firstCard));

  prepareChallenge();
}

// ------------------- challenge finish screen (issue #110, ADR-0010 §8)

// The screen itself is finishscreen.js. Its buttons are Home's: Done
// returns Home from memory, and the Practice row calls the start functions
// Home's row calls, inside the tap or key press, so audio priming and
// availability are the same.
const finishScreen = initFinishScreen({
  onDone: () => showHome(),
  onCards: () => startSession("cards"),
  onChoices: () => startChoices(),
  onListen: () => openListen(),
  // `activity` exists only once the spreadsheet is known, long before the
  // first challenge can end.
  isPending: (day) => activity.isPending(day),
  onStatusChange: (callback) => activity.onStatusChange(callback),
});

/**
 * The screen after the last answer of a challenge. The session (#109) calls
 * it and it ends the session.
 *
 * `day` is the day the sitting started on, and the streak block is rendered
 * for that day, not for the device's today: a sitting that crossed midnight
 * shows the day it counted for (ADR-0010 §8). The block opens as it was
 * before the finishing answer (`streakBefore`, today's mark open) and then
 * changes to what `activity` holds now; the "not saved yet" line follows
 * the save of that day.
 *
 * The Practice row is Home's and its buttons start what Home's start, so
 * its status line and Choices' availability are those of the device's
 * today — what Home shows after Done.
 *
 * @param {object} finish
 * @param {string} finish.day ISO date the session started on
 * @param {number} finish.streakBefore `streak(activity.days(), day)` taken
 *   before the finishing answer was recorded
 */
function showFinish({ day, streakBefore }) {
  session = null;
  reviewAudio.stop();
  const days = activity.days();
  const today = localToday();
  const dueQueue = buildQueue(words, today);

  showState("state-finish");
  finishScreen.open({
    day,
    ...finishStreak({
      count: streak(days, day),
      strip: strip(days, day),
      streakBefore,
    }),
    status: homeStatusText(dueQueue.length, today),
    choicesAvailable: choicesAvailable(words),
  });

  // Warm the clips of the first card a Practice button would open, as Home
  // does, so its word starts as the card opens (#100).
  const firstCard = (dueQueue.length === 0 ? buildAheadQueue(words, today) : dueQueue)[0];
  if (firstCard) clipPlayer.preload(cardClipIds(firstCard));
}

// ------------------------------------- Home shows today (ADR-0010 §7, #108)

let homeRefreshing = false; // one re-read of the day at a time

/**
 * Home came to the front (`visibilitychange` to visible, `pageshow`). While
 * Home is the visible screen:
 * 1. Re-render at once — a day change needs no network.
 * 2. Read `Activity` and `Settings` again, take `daily_goal`, and re-render
 *    if Home is still the visible screen: a challenge finished on another
 *    device, or a new goal, shows without a reload.
 * A failed read — or no token to be had — is silent and changes nothing;
 * the next time Home comes to the front tries again. Only `daily_goal` is
 * taken from the settings: a language change still needs a reload.
 */
async function onHomeToFront() {
  if (currentState !== "state-home") return;
  showHome();
  if (homeRefreshing) return;
  homeRefreshing = true;
  try {
    const token = await freshToken(); // once, before the two reads (#119)
    const [refreshed, settings] = await Promise.all([
      activity.refresh(),
      readSettings(token),
    ]);
    if (!refreshed) return;
    dailyGoal = parseGoal(settings.daily_goal);
    if (currentState === "state-home") showHome();
  } catch {
    // Home keeps what it shows.
  } finally {
    homeRefreshing = false;
  }
}

// --------------------------------------------------- word import (issue #37)

// The orchestrator (#36) with its real dependencies: Gemini text + TTS use
// the user-supplied key (ADR-0004), rows and clips go through the OAuth
// token (sheets.js / drive.js, ADR-0005).
const importer = createImporter({
  enrich: (word, vocabulary, language) =>
    enrichWord(apikey.getKey(), word, vocabulary, language),
  appendWord: async (word) => appendWords(await freshToken(), [word]),
  writeAudioRefs: async (word) => writeAudioRefs(await freshToken(), word),
  // Active code into column F, enrichment prompts and target-language
  // clips (#78); a getter because the language is read after wiring.
  language: () => learningLanguage,
  synthesize: (text, language, voice) =>
    synthesize(apikey.getKey(), text, language, voice),
  uploadClip: async (filename, blob) => {
    const token = await freshToken();
    return uploadClip(token, await ensureFolder(token), filename, blob);
  },
  // Backfill-only writers/translator (#72): single user-text cells C/D.
  writePhrase: async (word) => writePhrase(await freshToken(), word),
  writePhraseTranslation: async (word) =>
    writePhraseTranslation(await freshToken(), word),
  translatePhrase: (phrase, language) =>
    translatePhrase(apikey.getKey(), phrase, language),
});

// Created lazily on first open: its "Open sheet" link needs the sheet URL,
// which exists only after startup resolution (discovery, ADR-0008) — and
// Import is only reachable from Home/empty, well past that point.
let importScreen = null;

function openImport() {
  importScreen ??= initImportScreen({
    importer,
    getVocabulary: () => words.map((w) => w.word),
    getWords: () => words,
    reloadWords: async () => {
      // The language rule, same single spot as startup (#65).
      words = forLanguage(await loadWords(await freshToken()), learningLanguage);
      return words;
    },
    fetchClip: async (fileId) => fetchClip(await freshToken(), fileId),
    apiKey: apikey,
    sheetUrl,
    // Leaving import lands wherever makes sense with the (reloaded) words.
    onExit: () => (words.length === 0 ? showState("state-empty") : showHome()),
    // The import screen may borrow the sync banner for failed sheet appends
    // (design/word-import.md); null restores the pending queues' own
    // display.
    setBanner: (text) => {
      if (text) {
        els.banner.textContent = text;
        els.banner.hidden = false;
      } else {
        els.banner.textContent = "Couldn't save progress \u2014 retrying";
        renderBanner();
      }
    },
  });
  showState("state-import");
  importScreen.open();
}

// --------------------------------------------------- listen mode (issue #41)

// The continuous player (#40, ADR-0006) with its real browser defaults;
// clips come from Drive through the OAuth token (ADR-0005). Listening
// writes no stats — nothing here touches the scheduler or the write queue.
const player = createPlayer({
  fetchClip: async (fileId) => fetchClip(await freshToken(), fileId),
});

const listenScreen = initListenScreen({
  player,
  getWords: () => words,
  // Leaving lands wherever makes sense with the current words (like import).
  onExit: () => (words.length === 0 ? showState("state-empty") : showHome()),
  onImport: () => openImport(),
});

function openListen() {
  showState("state-listen");
  listenScreen.open();
}

// ------------------------------------------------------------ session start

/**
 * Start a review session from Home in the given mode ("cards" or
 * "choices"): the due queue, or — when nothing is due — the review-ahead
 * queue (issue #42). Grading ahead-of-schedule words uses the normal
 * rules. One mode per session (issue #31); tapping the button *is* the
 * choice — nothing is selected or remembered (issue #69).
 */
function startSession(mode) {
  const today = localToday();
  let queue = buildQueue(words, today);
  if (queue.length === 0) queue = buildAheadQueue(words, today);
  if (queue.length === 0) return; // unreachable while Home requires words

  // Autoplay unlock (ADR-0009): must run synchronously inside the tap or
  // key press that got us here, before anything async.
  reviewAudio.prime();

  session = { kind: "practice", mode, queue, today, knew: 0, didnt: 0 };
  renderWord();
  showState("card");
}

/** Choices needs 4 distinct translations; the button is disabled below
 *  that, but the keyboard shortcut must check too. */
function startChoices() {
  if (!choicesAvailable(words)) return;
  startSession("choices");
}

// ------------------------------------------- the daily challenge (issue #109)

// The set drawn when Home was rendered, with the day and the size it was
// drawn for: `{ day, size, set }`, or null. Home warms the clips of its
// first word; starting the challenge uses the draw when it still fits
// (architecture.md "V3: daily challenge and streak" → "Flow").
let keptDraw = null;

/**
 * Home is on show: while today's challenge can be started or continued,
 * draw its set for the places that are left and warm the clips of the
 * first word, so that the word starts as the session opens (ADR-0009).
 * Otherwise forget the draw that was kept.
 */
function prepareChallenge() {
  const today = localToday();
  const { state, goal, correct } = challengeStatus(today);
  if (state !== "not-started" && state !== "in-progress") {
    keptDraw = null;
    return;
  }
  const size = goal - correct;
  const set = selectDailySet(words, today, size, Math.random);
  keptDraw = { day: today, size, set };
  if (set[0]) clipPlayer.preload(cardClipIds(set[0]));
}

/**
 * Start or continue today's challenge, from the button on Home or its key.
 * Does nothing unless the challenge can be started or continued.
 */
function startChallenge() {
  // The day of the sitting, taken once (ADR-0010 §8).
  const day = localToday();
  const { state, goal, correct } = challengeStatus(day);
  if (state !== "not-started" && state !== "in-progress") return;

  // Autoplay unlock (ADR-0009): must run synchronously inside the tap or
  // key press that got us here, before anything async.
  reviewAudio.prime();

  const choicesOk = choicesAvailable(words);
  let kept = keptDraw;
  keptDraw = null;
  const challenge = createChallenge({
    goal,
    correct,
    // The draw Home made, once, when it is for this day and this many
    // words; otherwise a new one.
    draw: (n) => {
      const fits = kept !== null && kept.day === day && kept.size === n;
      const set = fits ? kept.set : selectDailySet(words, day, n, Math.random);
      kept = null;
      return set;
    },
  });
  if (!challenge.current()) return; // unreachable while Home requires words

  session = {
    kind: "challenge",
    day,
    goal,
    challenge,
    choicesOk,
    answers: 0,
    streakBefore: 0,
  };
  renderWord();
  showState("card");
}

/**
 * Whether the word on screen takes an answer now: not for the first 300 ms
 * after it appeared, and not once it was dismissed. A second tap meant for
 * the last word, or a second press of its key, would otherwise answer a
 * word the learner has not read — the two formats put different controls
 * in the same places. Revealing a card is not an answer and is not held.
 */
function takesAnswer() {
  return !leaving && performance.now() - shownAt >= ANSWER_DELAY_MS;
}

/**
 * One answer of the challenge: graded exactly as in Practice, counted by
 * the sitting, and — when correct — recorded for the day. A miss writes
 * nothing to `Activity`.
 */
function answerChallenge(word, knewIt) {
  const { challenge, day, goal } = session;
  gradeWord(word, knewIt, day);
  session.answers += 1;
  challenge.answer(knewIt);
  if (!knewIt) return;
  // The finishing answer: keep the streak as it was before the day is
  // recorded as done, for the finish screen.
  if (challenge.finished()) {
    session.streakBefore = streak(activity.days(), day);
  }
  activity.record({ date: day, goal, correct: challenge.counter().correct });
}

/** The word on screen has left: the finish screen, or the next word. */
function continueChallenge() {
  const { challenge } = session;
  if (challenge.finished()) {
    finishChallenge();
  } else if (!challenge.current()) {
    showHome(); // nothing left to draw
  } else {
    withFade(renderWord);
  }
}

/** The sitting is over: end the session and hand over to the finish screen. */
function finishChallenge() {
  const { day, streakBefore } = session;
  session = null;
  reviewAudio.stop();
  showFinish({ day, streakBefore });
}

// ------------------------------------------------------------------- grading

/**
 * Grade a word: scheduling + stats + write-back. The one grading path —
 * Practice and the daily challenge both go through it, and a correct pick
 * in Choices is exactly "Knew it" (issue #31 acceptance).
 */
function gradeWord(word, knewIt, today) {
  const next = grade(word, knewIt, today);
  word.timesShown += 1;
  if (knewIt) word.timesRight += 1;
  else word.timesWrong += 1;
  word.lastReviewed = today;
  word.intervalDays = next.intervalDays;
  word.dueDate = next.dueDate;

  // Optimistic UI: the write (or its pending-queue fallback) is async.
  void writeQueue.recordGrade(word);
}

/**
 * A grade in a Practice session: the shared grading, plus the session
 * counters and the queue advance/re-queue.
 */
function applyGrade(word, knewIt) {
  gradeWord(word, knewIt, session.today);

  if (knewIt) session.knew += 1;
  else session.didnt += 1;
  session.queue = session.queue.slice(1);
  if (!knewIt) session.queue = requeue(session.queue, word); // ADR-0002 rule 3
}

function onGrade(knewIt) {
  if (!session || !revealed) return;

  if (session.kind === "challenge") {
    if (!takesAnswer()) return;
    leaving = true;
    reviewAudio.stop(); // the card leaves at the tap, before the fade
    answerChallenge(currentWord(), knewIt);
    continueChallenge();
    return;
  }

  reviewAudio.stop(); // the card leaves at the tap, before the fade
  applyGrade(currentWord(), knewIt);

  if (session.queue.length === 0) {
    showDone();
  } else {
    withFade(renderWord);
  }
}

// --------------------------------------------- choices answering (issue #31)

/**
 * An option was picked: immediate monochrome feedback (correct always
 * revealed solid ✓, a wrong pick ✕ + strikethrough, the rest faded), the
 * card expands with the phrase, and the grade is recorded right away —
 * advancing is explicit (Next / card tap / Space), never timed.
 */
function onPick(index) {
  if (!session || format !== "choices" || answered) return;
  const inChallenge = session.kind === "challenge";
  if (inChallenge && !takesAnswer()) return;
  answered = true;
  const { word, options, correctIndex } = question;
  const knewIt = index === correctIndex;

  for (const [i, button] of optionButtons.entries()) {
    button.disabled = true; // inert after the pick — no second guessing
    if (i === correctIndex) {
      button.classList.add("correct");
      button.querySelector(".label").textContent = `\u2713 ${options[i]}`;
    } else if (i === index) {
      button.classList.add("wrong");
      button.querySelector(".label").textContent = `\u2715 ${options[i]}`;
    } else {
      button.classList.add("faded");
    }
  }

  els.choiceBack.hidden = word.example === null;
  els.phraseChoice.textContent = word.example ?? "";
  els.card.classList.add("answered");
  els.card.style.cursor = "pointer"; // tapping the card advances now
  els.btnNext.hidden = false;

  if (inChallenge) {
    answerChallenge(word, knewIt);
    renderProgress(); // the counter changes while the feedback is on screen
  } else {
    applyGrade(word, knewIt);
  }
  void reviewAudio.auto("phrase", word); // alongside the feedback, never awaited
}

function advanceChoice() {
  if (!session || !answered) return;

  if (session.kind === "challenge") {
    if (leaving) return; // a second Next within the fade
    leaving = true;
    reviewAudio.stop(); // the card leaves at the tap, before the fade
    continueChallenge();
    return;
  }

  reviewAudio.stop(); // the card leaves at the tap, before the fade
  if (session.queue.length === 0) {
    showDone();
  } else {
    withFade(renderWord);
  }
}

// -------------------------------------------------------------------- startup
//
// After auth, `begin` resolves which spreadsheet this account uses
// (ADR-0008): discovery via ensureSpreadsheet. Then onboardflow's
// resume rules route the visit: a returning user (learning_language set)
// goes straight to Home with zero new screens; a first run walks
// design/onboarding.md's two steps.

// The header check runs once per app load (issue #56): a brand-new blank
// sheet gets its header row written before the first read. ensureTabs
// covers it on the discovery path.
let headerEnsured = false;

// Whether discovery found the sheet at the start of this visit (false =
// the app created it this visit) — the session constant onboardflow's
// resume rules key on.
let sheetExisted = true;

// "Open sheet" targets, known once the sheet is resolved.
let sheetUrl = "";

function applySheetId(id) {
  setSpreadsheetId(id);
  sheetUrl = `https://docs.google.com/spreadsheets/d/${id}`;
  els.linkSheet.href = sheetUrl;
}

/** The sign-in screen, saying why it is back. */
function showSessionExpired() {
  els.signinHint.textContent = "Your session expired — sign in again.";
  showState("state-signin");
}

/**
 * Load the sheet and land on Home (or the empty/signin/error states). The
 * words and the day history are read in parallel and Home is shown only
 * when both are there, so its first paint already has the streak, the
 * strip and today's challenge (ADR-0010 "Flow").
 */
async function loadAndBegin() {
  showState("state-loading");

  // One token for the reads, fetched silently when the one in memory has
  // run out — "Done" on an end screen left open for an hour (bug #119).
  let token;
  try {
    token = await freshToken();
  } catch {
    showSessionExpired(); // no token without a click: as for a 401
    return;
  }

  try {
    if (!headerEnsured) {
      await ensureHeader(token);
      headerEnsured = true;
    }
    const [loaded] = await Promise.all([loadWords(token), activity.load()]);
    // The language rule (#65), applied at the load boundary: every mode
    // downstream sees only active-language words (blank F counts as a
    // match); other-language rows wait untouched in the sheet.
    words = forLanguage(loaded, learningLanguage);
  } catch (error) {
    if (error?.status === 401) {
      showSessionExpired();
    } else {
      showState("state-error");
    }
    return;
  }

  void writeQueue.flush(); // replay pending writes from a previous session

  if (words.length === 0) {
    showState("state-empty");
    return;
  }

  showHome();
}

/**
 * Route to the onboarding step (or Home) that nextStep decided. A
 * "settingUp" result here means the sheet was just created — that screen
 * already showed while creation ran — so the language step is next either
 * way.
 */
function route(step) {
  if (step === "home") {
    void loadAndBegin();
  } else if (step === "keyOffer") {
    onboard.showKeyOffer();
  } else {
    onboard.showLanguage();
  }
}

/** Resolve the sheet, read settings, and route the visit. */
async function begin() {
  showState("state-loading");

  let settings;
  try {
    const token = auth.getToken();
    const id = await ensureSpreadsheet(token, {
      // Shown only when discovery found nothing and creation actually
      // runs; a found sheet skips straight past it (design/onboarding.md).
      onCreate: () => {
        sheetExisted = false;
        onboard.showSettingUp();
      },
    });
    // The day store and the review queue are one per page load, and each
    // belongs to one spreadsheet (#108, #120): if this run resolved another
    // one — another account signed in on the sign-in screen — what is in
    // memory belongs to the other person (days, unsaved reviews). Start
    // over instead of going on. The same ID again (Retry) keeps them.
    if (activitySheetId !== null && activitySheetId !== id) {
      location.reload();
      return;
    }
    applySheetId(id);
    if (!activity) {
      createReviewQueue(id);
      createActivity(id);
    }
    await ensureTabs(token);
    headerEnsured = true; // ensureTabs starts with the Words header
    settings = await readSettings(token);
  } catch (error) {
    if (error?.status === 401) {
      els.signinHint.textContent = "Your session expired — sign in again.";
      showState("state-signin");
    } else {
      // Retry re-runs the whole resolution: find-or-create and ensureTabs
      // are idempotent, so this never duplicates anything (ADR-0008).
      onboard.showError(() => void begin());
    }
    return;
  }

  // The visit's active language (#65): every subsequent loadWords filters
  // to it; unset (mid-onboarding) falls back to "es" until the picker runs.
  setLearningLanguage(settings.learning_language);

  // The size of a challenge that has not been started (ADR-0010 §3).
  dailyGoal = parseGoal(settings.daily_goal);

  route(
    nextStep({
      sheetExisted,
      learningLanguage: settings.learning_language || null,
      hasKey: apikey.getKey() != null,
    }),
  );
}

/** Continue tapped: write learning_language, then key offer or Home. */
async function saveLanguage(code) {
  onboard.setSaving(true);
  try {
    await writeLearningLanguage(await freshToken(), code);
  } catch (error) {
    onboard.setSaving(false);
    if (error?.status === 401) {
      els.signinHint.textContent = "Your session expired — sign in again.";
      showState("state-signin");
    } else {
      // Retry re-runs only the failed write (spec: "retry re-runs only
      // the failed step") — the upsert is safe to repeat.
      onboard.showError(() => void saveLanguage(code));
    }
    return;
  }
  onboard.setSaving(false);
  setLearningLanguage(code); // the picked language is active immediately
  route(nextStep({ sheetExisted, learningLanguage: code, hasKey: apikey.getKey() != null }));
}

const onboard = initOnboardScreen({
  showScreen: showState,
  onContinue: (code) => void saveLanguage(code),
  onDone: () => void loadAndBegin(), // key set up or skipped → Home
});

async function start() {
  showState("state-loading");
  try {
    await auth.init(config.CLIENT_ID);
  } catch {
    showState("state-error");
    return;
  }
  if (!auth.getToken()) {
    try {
      await silentToken();
    } catch {
      showState("state-signin");
      return;
    }
  }
  await begin();
}

// --------------------------------------------------------------------- audio

// Review sound plays stored natural clips through the clip player (issue
// #71, part 1 of #28); Web Speech remains the fallback for rows without
// clips and on fetch/play errors. Clips come from Drive through the OAuth
// token, exactly like listen mode.
const clipPlayer = createClipPlayer({
  fetchClip: async (fileId) => fetchClip(await freshToken(), fileId),
});

// Auto-play mute, per device (#100, ADR-0009): read from localStorage once,
// here at load, so the switch shows the stored state from the first frame.
const mutePref = createMutePref();

// The only owner of what is audible in review (#100): speaker taps and
// auto-play both go through it. This file only reports moments — it never
// starts or stops playback on clipPlayer / speech itself (it still warms
// clips with clipPlayer.preload and reads voice availability).
const reviewAudio = createReviewAudio({
  clipPlayer,
  speech,
  isMuted: mutePref.isMuted,
});

// Which clip each speaker button plays: word speakers the target-language
// word clip, phrase speakers the target-language phrase clip (#71; the
// audio_*_es fields mean "target language", architecture.md §V3).
const speakerClips = [
  [els.speakWordFront, "audioWordEs"],
  [els.speakWordBack, "audioWordEs"],
  [els.speakPhrase, "audioPhraseEs"],
  [els.speakPhraseChoice, "audioPhraseEs"],
];

/**
 * Hairline/inert vs active speaker buttons (design-system disabled state).
 * A speaker is active when its clip exists OR a voice for the learning
 * language does (#71); re-run on every card render (clips are per word)
 * and on voiceschanged.
 */
function updateSpeakers() {
  const word = shownWord();
  const voice = speech.isAvailable();
  for (const [button, clipField] of speakerClips) {
    const enabled = voice || Boolean(word?.[clipField]);
    button.classList.toggle("disabled", !enabled);
    button.setAttribute("aria-disabled", String(!enabled));
  }
  if (voice) els.voiceCaption.hidden = true;
}

/** Per-render audio prep: speaker states follow the word's clips, and the
 * clips of the card on screen and of the next one in the queue are warmed,
 * so taps are instant (#28 acceptance) and the next word starts as its
 * card opens (#100). */
function prepareAudio(word) {
  updateSpeakers();
  clipPlayer.preload(cardClipIds(word));
  const next =
    session.kind === "challenge" ? session.challenge.peek() : session.queue[1];
  if (next) clipPlayer.preload(cardClipIds(next));
}

/**
 * The word currently on screen. In the Choices format the session moves on
 * at pick time (the grade is recorded immediately), so `currentWord()` is
 * already the next word — the displayed one lives on `question`.
 */
function shownWord() {
  if (!session) return null;
  return format === "choices" ? question.word : currentWord();
}

/**
 * A speaker tap: eats the event (never reveals/advances the card) and
 * plays through reviewAudio — the stored clip when there is one, Web
 * Speech on a missing clip or fetch/play error, muted or not. The "no
 * voice" caption (#5) shows only when both are absent (#71).
 */
async function onSpeakerTap(event, kind) {
  event.stopPropagation();
  const word = shownWord();
  if (!word) return;
  if (!(await reviewAudio.tap(kind, word))) els.voiceCaption.hidden = false;
}

els.speakWordFront.addEventListener("click", (e) => onSpeakerTap(e, "word"));
els.speakWordBack.addEventListener("click", (e) => onSpeakerTap(e, "word"));
els.speakPhrase.addEventListener("click", (e) => onSpeakerTap(e, "phrase"));
els.speakPhraseChoice.addEventListener("click", (e) => onSpeakerTap(e, "phrase"));

speech.onVoicesChanged(updateSpeakers);
updateSpeakers();

// ------------------------------------------- mute switch (issue #100, #102)

/** Show the stored state on the switch: pressed = muted (the CSS draws
 *  the solid box and the slashed glyph from aria-pressed), plus the hover
 *  tooltip that spells the state out (design/flashcard-review.md). */
function renderMute() {
  const muted = mutePref.isMuted();
  els.btnMute.setAttribute("aria-pressed", String(muted));
  els.btnMute.title = muted
    ? "Auto-play off \u2014 speaker buttons still play (M)"
    : "Auto-play on \u2014 click to mute (M)";
}

/**
 * The mute switch or the M key: takes effect at once. Muting stops
 * whatever is playing; switching sound back on replays nothing (each audio
 * plays once per appearance) but primes the engines inside this gesture,
 * so the next appearance may start without one (ADR-0009).
 */
function toggleMute() {
  const muted = !mutePref.isMuted();
  mutePref.setMuted(muted);
  if (muted) reviewAudio.stop();
  else reviewAudio.prime();
  renderMute();
}

renderMute(); // before the progress row is ever shown — no flash of "sound on"

// --------------------------------------------------------------------- wiring

// The "Open sheet" link gets its href in applySheetId, after resolution.

els.card.addEventListener("click", () => {
  if (session && format === "choices") {
    advanceChoice(); // no-op until answered; the card isn't tappable before
    return;
  }
  if (!revealed) reveal();
});

for (const [i, button] of optionButtons.entries()) {
  button.addEventListener("click", () => onPick(i));
}
els.btnNext.addEventListener("click", () => advanceChoice());

els.btnWrong.addEventListener("click", () => onGrade(false));
els.btnRight.addEventListener("click", () => onGrade(true));
// Retry re-reads the resolved sheet; before resolution (auth.init failed)
// it restarts from the top.
els.btnRetry.addEventListener("click", () => (sheetUrl ? loadAndBegin() : start()));
els.btnDone.addEventListener("click", () => loadAndBegin()); // refetch, lands Home

// Home navigation (issue #42). ✕ abandons the current card ungraded; words
// already graded this session keep their (optimistically written) state.
els.btnClose.addEventListener("click", () => showHome());
els.btnMute.addEventListener("click", (event) => {
  toggleMute();
  // Chrome leaves keyboard focus on a button clicked with the mouse; the
  // next Enter (Choices: advance) would then also press the switch and
  // flip it back. A pointer click (detail > 0) gives the focus up again;
  // a switch reached with Tab and pressed with Enter (detail 0) keeps it.
  if (event.detail > 0) els.btnMute.blur();
});
els.btnChallenge.addEventListener("click", () => startChallenge());
els.btnCards.addEventListener("click", () => startSession("cards"));
els.btnChoices.addEventListener("click", () => startChoices());
els.btnListen.addEventListener("click", () => openListen());
els.btnImport.addEventListener("click", () => openImport());
els.btnImportEmpty.addEventListener("click", () => openImport());

// Home shows today (ADR-0010 §7): re-render and re-read the day whenever
// Home comes to the front — the tab or the installed app is shown again,
// or the page comes back from the back/forward cache.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") void onHomeToFront();
});
window.addEventListener("pageshow", () => void onHomeToFront());

els.btnSignin.addEventListener("click", async () => {
  try {
    // The popup takes over the token client's callback, so a silent
    // request it overlaps will never settle: don't hand it out again.
    silentRequest = null;
    await auth.requestToken(); // interactive popup — needs the user gesture
    // The popup can bring another Google account, and the spreadsheet ID
    // drive.js keeps belongs to the account it was found with (bug #123).
    // Forget it, so begin() finds the spreadsheet of this token: the same
    // one goes on, another one reloads the page there.
    resetSpreadsheetCache();
    await begin(); // resolution + routing: a first sign-in starts onboarding
  } catch {
    els.signinHint.textContent = "Sign-in failed — try again.";
  }
});

document.addEventListener("keydown", (event) => {
  if (event.metaKey || event.ctrlKey || event.altKey) return;

  // Home: Enter/Space = the Daily challenge (start or continue; nothing
  // once it is done), F = Cards, C = Choices, L = Listen, I = Import.
  if (currentState === "state-home") {
    if (event.key === "Enter" || event.key === " ") {
      // A focused button/link activates natively — don't double-fire.
      if (document.activeElement?.closest("button, a")) return;
      event.preventDefault(); // don't scroll
      const { state } = challengeStatus();
      if (state === "not-started" || state === "in-progress") startChallenge();
      return;
    }
    const key = event.key.toLowerCase();
    if (key === "f") startSession("cards");
    else if (key === "c") startChoices();
    else if (key === "l") openListen();
    else if (key === "i") openImport();
    return;
  }

  if (!session) return;

  // Any session, any state: M = mute / unmute auto-play (#100). One press,
  // one toggle — a held key does not flip it back and forth.
  if (event.key.toLowerCase() === "m") {
    if (!event.repeat) toggleMute();
    return;
  }
  // Enter on the keyboard-focused mute switch presses the switch (natively)
  // — it must not advance the card as well (same rule as Home).
  if (event.key === "Enter" && document.activeElement === els.btnMute) return;

  // Challenge: a held key never answers and never reveals (issue #109).
  // The key that graded a card can be the digit of an option of the
  // question that follows, and the Space that started the challenge or
  // pressed Next would reveal the card that follows.
  const held = session.kind === "challenge" && event.repeat;

  // A question: 1–4 pick an option, Space/Enter advance after answering.
  if (format === "choices") {
    if (event.key === " ") event.preventDefault(); // don't scroll
    if (!answered && ["1", "2", "3", "4"].includes(event.key)) {
      if (!held) onPick(Number(event.key) - 1);
    } else if (answered && (event.key === " " || event.key === "Enter")) {
      advanceChoice();
    }
    return;
  }

  // A card: Space = reveal, 1/← and 2/→ = grade.
  if (event.key === " ") {
    event.preventDefault(); // don't scroll, also while the key is held
    if (!held) reveal();
  } else if (revealed && (event.key === "1" || event.key === "ArrowLeft")) {
    if (!held) onGrade(false);
  } else if (revealed && (event.key === "2" || event.key === "ArrowRight")) {
    if (!held) onGrade(true);
  }
});

start();
