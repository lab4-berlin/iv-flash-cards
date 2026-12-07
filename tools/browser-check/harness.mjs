// Browser-check harness (ADR-0011, issue #113).
//
// Drives the REAL page of this working copy in the system's Google Chrome,
// with only the Google side replaced:
//   - js/config.js                          -> a stub client ID
//   - accounts.google.com/gsi/client        -> a token client that hands
//                                              out a dummy token, or
//                                              refuses to (refuseToken)
//   - Drive and Sheets REST calls           -> one in-memory spreadsheet
//                                              per account and silent WAV
//                                              clips
// Nothing under site/ is modified or patched. An init script only OBSERVES
// the page: every <audio> element, speechSynthesis, object URLs, keys and
// clicks are logged with timestamps.
//
// A request the stub does not know is answered with HTTP 500, reported in
// `errors`, printed, and makes the process exit non-zero: a missing case
// must fail a check, never pass silently.
//
// How to use it: README.md in this folder.

import http from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ===================================================================== server

const SITE_DIR = fileURLToPath(new URL("../../site/", import.meta.url));

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".wav": "audio/wav",
  ".txt": "text/plain; charset=utf-8",
};

/**
 * Serve this working copy's `site/` on a free port. Nothing has to be
 * running already and port 8000 is not used, so two worktrees (or two runs)
 * can check at the same time.
 *
 * @returns {Promise<{ origin: string, close: () => Promise<void> }>}
 */
export async function serve() {
  const server = http.createServer(async (request, response) => {
    try {
      const { pathname } = new URL(request.url, "http://localhost");
      let file = path.join(SITE_DIR, decodeURIComponent(pathname));
      if (!file.startsWith(SITE_DIR)) throw new Error("outside site/");
      if (pathname.endsWith("/")) file = path.join(file, "index.html");
      const body = await readFile(file);
      response.writeHead(200, {
        "content-type": MIME[path.extname(file)] ?? "application/octet-stream",
        // Every load reads the working copy as it is now.
        "cache-control": "no-store",
      });
      response.end(body);
    } catch {
      response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      response.end("Not found");
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve); // port 0 = any free port
  });
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

// ==================================================================== browser

/**
 * Launch the system's Google Chrome (no browser download). `HEADED=1` opens
 * a real window; otherwise the same Chrome build runs headless. Audio
 * output is muted either way: `--mute-audio` silences the output device
 * only, playback state and the autoplay policy stay real.
 */
export async function launch() {
  return chromium.launch({
    channel: "chrome",
    headless: process.env.HEADED !== "1",
    args: ["--mute-audio"],
  });
}

// =================================================================== fixtures

/** Header rows of the three tabs (docs/sheet-template.md, ADR-0010 §1). */
export const WORDS_HEADER = [
  "word", "translation", "example", "phrase_translation", "date_added", "language",
  "times_shown", "times_right", "times_wrong", "last_reviewed", "interval_days", "due_date",
  "audio_word_es", "audio_phrase_es", "audio_word_en", "audio_phrase_en",
];
export const SETTINGS_HEADER = ["key", "value"];
export const ACTIVITY_HEADER = ["date", "goal", "correct", "done"];

/**
 * The vocabulary of the #102 harness, as specs for {@link words}: eight new
 * words; "el sol" has no phrase and "la mesa" has no clips.
 */
export const VOCABULARY = [
  { word: "la casa", translation: "house", example: "La casa es grande.", phraseTranslation: "The house is big." },
  { word: "el perro", translation: "dog", example: "El perro corre.", phraseTranslation: "The dog runs." },
  { word: "el sol", translation: "sun", example: null },
  { word: "la mesa", translation: "table", example: "La mesa es nueva.", phraseTranslation: "The table is new.", clips: false },
  { word: "la luna", translation: "moon", example: "La luna brilla.", phraseTranslation: "The moon shines." },
  { word: "el gato", translation: "cat", example: "El gato duerme.", phraseTranslation: "The cat sleeps." },
  { word: "el libro", translation: "book", example: "El libro es largo.", phraseTranslation: "The book is long." },
  { word: "la flor", translation: "flower", example: "La flor es roja.", phraseTranslation: "The flower is red." },
];

const STAT_KEYS = ["due", "lastReviewed", "interval", "shown", "right", "wrong"];

function addDays(isoDate, days) {
  const [year, month, day] = isoDate.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

/**
 * Build a `Words` tab (header row included) for {@link createSheet}.
 *
 * Each argument is one word: a string (just the word) or a spec object.
 * With no argument the result is {@link VOCABULARY}.
 *
 * | Key | Default |
 * |---|---|
 * | `word` | required |
 * | `translation` | `"<word> (en)"` |
 * | `example` | `"Frase con <word>."`; `null` = no phrase |
 * | `phraseTranslation` | `"Phrase with <word>."` when there is a phrase |
 * | `added` | `2026-01-01` for the first word, one day later for each next |
 * | `language` | `"es"` |
 * | `due`, `lastReviewed`, `interval`, `shown`, `right`, `wrong` | none of them = a new word (blank `G:L`). Any of them = a reviewed word: `due` is then required, `interval` 1, `wrong` 0, `right` `shown - wrong` or 1, `shown` `right + wrong`, `lastReviewed` `due - interval` |
 * | `clips` | `true`: clip IDs `w<n>`, `p<n>`, `we<n>`, `pe<n>` (`<n>` = position, phrase clips only with a phrase). `false`: none. An object `{ word, phrase, wordEn, phraseEn }` sets single IDs; `null` = that clip is missing |
 *
 * @param {...(string|object)} specs
 * @returns {string[][]} the tab, header row first
 */
export function words(...specs) {
  if (specs.length === 1 && Array.isArray(specs[0])) specs = specs[0];
  if (specs.length === 0) specs = VOCABULARY;
  const rows = specs.map((given, index) => {
    const spec = typeof given === "string" ? { word: given } : given;
    if (!spec || typeof spec.word !== "string" || spec.word === "") {
      throw new TypeError(`words(): entry ${index + 1} has no word`);
    }
    const n = index + 1;
    const hasPhrase = spec.example !== null && spec.example !== "";
    const example = hasPhrase ? (spec.example ?? `Frase con ${spec.word}.`) : "";
    const phraseTranslation = hasPhrase ? (spec.phraseTranslation ?? `Phrase with ${spec.word}.`) : "";

    let stats = ["", "", "", "", "", ""];
    if (STAT_KEYS.some((key) => spec[key] !== undefined)) {
      if (!spec.due) {
        throw new TypeError(`words(): "${spec.word}" has stats, so it needs a due date ("due")`);
      }
      const interval = spec.interval ?? 1;
      const wrong = spec.wrong ?? 0;
      const right = spec.right ?? (spec.shown !== undefined ? spec.shown - wrong : 1);
      const shown = spec.shown ?? right + wrong;
      stats = [shown, right, wrong, spec.lastReviewed ?? addDays(spec.due, -interval), interval, spec.due];
    }

    const defaults = { word: `w${n}`, phrase: hasPhrase ? `p${n}` : null, wordEn: `we${n}`, phraseEn: hasPhrase ? `pe${n}` : null };
    const none = { word: null, phrase: null, wordEn: null, phraseEn: null };
    const clips =
      spec.clips === false ? none : spec.clips === true || spec.clips === undefined ? defaults : { ...defaults, ...spec.clips };

    return [
      spec.word,
      spec.translation ?? `${spec.word} (en)`,
      example,
      phraseTranslation,
      spec.added ?? addDays("2026-01-01", index),
      spec.language ?? "es",
      ...stats,
      clips.word ?? "",
      clips.phrase ?? "",
      clips.wordEn ?? "",
      clips.phraseEn ?? "",
    ];
  });
  return [WORDS_HEADER, ...rows].map((row) => row.map(cellText));
}

// ====================================================================== sheet

/** A cell as a values read returns it: always a string. */
function cellText(value) {
  if (value === null || value === undefined) return "";
  if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
  return String(value);
}

function copyTab(name, rows) {
  if (rows === null) return null;
  if (!Array.isArray(rows) || !rows.every(Array.isArray)) {
    throw new TypeError(`createSheet(): "${name}" must be an array of rows (header row included) or null`);
  }
  return rows.map((row) => row.map(cellText));
}

const DEFAULT_SHEET_ID = "stub-sheet";
const DEFAULT_TOKEN = "stub-token";
const DEFAULT_FOLDER_ID = "stub-folder";

/**
 * One in-memory spreadsheet: the stubbed Google account of a check. Pass
 * the same sheet to two {@link openApp} calls for two devices.
 *
 * Each tab is an array of rows, header row included; `null` means the tab
 * does not exist yet. Left out, a tab gets its default: `Words` the
 * {@link VOCABULARY}, `Settings` the header and `learning_language = es`,
 * `Activity` the header only.
 *
 * `id` is the spreadsheet's ID, `"stub-sheet"` when left out. A second
 * account is a sheet with an ID of its own (letters, digits, `-`, `_`);
 * {@link useAccount} signs it in on a device.
 *
 * The returned object:
 * - `id`: the spreadsheet's ID.
 * - `token`: the access token of this account: `"stub-token"` for the
 *   default ID, `"stub-token-<id>"` for any other.
 * - `tabs`: `{ Words, Settings, Activity, … }`, the live cells (strings, as
 *   a read returns them); a missing tab is `null`. A check may edit them.
 * - `writes`: every write that was applied, in order, as
 *   `{ method, range, values }` — `values` as the app sent them. An append
 *   also has `updatedRange`; an added tab is
 *   `{ method: "POST", range: null, values: null, addSheet: title }`.
 * - `failWrites(status)`: the switch. From now on every write is refused
 *   with this HTTP status and changes nothing; `failWrites(false)` lets
 *   writes through again. `failing` is the current status or `null`.
 * - `refused`: the writes that were refused by the switch, as `writes`.
 * - `requests`: every request the stub saw, as `{ method, target, status }`.
 * - `clips`: the clip downloads. `fetched` lists the clip IDs in order;
 *   `delay[id] = ms` delays one clip; `fail[id] = true` (or a status) fails
 *   it.
 *
 * @param {{ words?: any[][]|null, settings?: any[][]|null, activity?: any[][]|null, id?: string }} [tabs]
 */
export function createSheet({ words: wordsTab, settings, activity, id = DEFAULT_SHEET_ID } = {}) {
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]+$/.test(id)) {
    throw new TypeError("createSheet(): `id` must be a spreadsheet ID of letters, digits, \"-\" and \"_\"");
  }
  let failing = null;
  return {
    id,
    token: id === DEFAULT_SHEET_ID ? DEFAULT_TOKEN : `${DEFAULT_TOKEN}-${id}`,
    tabs: {
      Words: copyTab("words", wordsTab === undefined ? words() : wordsTab),
      Settings: copyTab("settings", settings === undefined ? [SETTINGS_HEADER, ["learning_language", "es"]] : settings),
      Activity: copyTab("activity", activity === undefined ? [ACTIVITY_HEADER] : activity),
    },
    writes: [],
    refused: [],
    requests: [],
    clips: { fetched: [], delay: {}, fail: {} },
    failWrites(status = 503) {
      if (status === false || status === null) {
        failing = null;
      } else if (Number.isInteger(status) && status >= 400 && status <= 599) {
        failing = status;
      } else {
        throw new TypeError("failWrites(): pass an HTTP status from 400 to 599, or false");
      }
    },
    get failing() {
      return failing;
    },
  };
}

/** 1-based row of a word in the `Words` tab, or `null`. */
export function wordRow(sheet, word) {
  const index = (sheet.tabs.Words ?? []).findIndex((row, i) => i > 0 && row[0] === word);
  return index === -1 ? null : index + 1;
}

// ----------------------------------------------------------------- A1 ranges

function columnIndex(letters) {
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

function columnName(index) {
  let name = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  }
  return name;
}

const quoteTab = (tab) => (/^[A-Za-z0-9_]+$/.test(tab) ? tab : `'${tab.replaceAll("'", "''")}'`);

/**
 * Parse the A1 ranges the app uses: `Tab`, `Tab!C5`, `Tab!A1:P1`,
 * `Tab!A2:P`, `Tab!A:D`. Bounds are 0-based and inclusive; an open end is
 * `Infinity`. Anything else is `null` (the stub then reports the request
 * as unknown instead of guessing).
 */
function parseA1(a1) {
  const m = /^(?:'((?:[^']|'')+)'|([^'!]+))(?:!([A-Za-z]+)([1-9]\d*)?(?::([A-Za-z]+)([1-9]\d*)?)?)?$/.exec(a1);
  if (!m) return null;
  const tab = m[1] !== undefined ? m[1].replaceAll("''", "'") : m[2];
  if (m[3] === undefined) return { tab, r0: 0, c0: 0, r1: Infinity, c1: Infinity };
  const c0 = columnIndex(m[3]);
  const r0 = m[4] ? Number(m[4]) - 1 : 0;
  let c1 = c0;
  let r1 = m[4] ? r0 : Infinity; // "A5" is one cell, "A" the whole column
  if (m[5] !== undefined) {
    c1 = columnIndex(m[5]);
    r1 = m[6] ? Number(m[6]) - 1 : Infinity;
  }
  if (c1 < c0 || r1 < r0) return null;
  return { tab, r0, c0, r1, c1 };
}

function formatA1(tab, r0, c0, r1, c1) {
  return `${quoteTab(tab)}!${columnName(c0)}${r0 + 1}:${columnName(c1)}${r1 + 1}`;
}

/** The cells of a range as Google returns them: trailing empty cells and
 *  trailing empty rows are left out. */
function readCells(rows, range) {
  const out = [];
  const last = Math.min(range.r1, rows.length - 1);
  for (let r = range.r0; r <= last; r += 1) {
    const cells = (rows[r] ?? []).slice(range.c0, range.c1 === Infinity ? undefined : range.c1 + 1).map(cellText);
    while (cells.length > 0 && cells.at(-1) === "") cells.pop();
    out.push(cells);
  }
  while (out.length > 0 && out.at(-1).length === 0) out.pop();
  return out;
}

/** Write a block of values with its top-left cell at (r0, c0). A `null`
 *  leaves its cell as it is, like Google. */
function writeCells(rows, r0, c0, values) {
  values.forEach((cells, i) => {
    while (rows.length <= r0 + i) rows.push([]);
    const row = rows[r0 + i];
    cells.forEach((value, j) => {
      if (value === null || value === undefined) return;
      while (row.length < c0 + j) row.push("");
      row[c0 + j] = cellText(value);
    });
  });
}

const widthOf = (values) => values.reduce((max, cells) => Math.max(max, cells.length), 0);

// ------------------------------------------------------------------- clips

const RATE = 24000;

/** A silent 16-bit mono WAV of `ms` milliseconds. */
function wav(ms) {
  const data = Math.round((ms / 1000) * RATE) * 2;
  const b = Buffer.alloc(44 + data);
  b.write("RIFF", 0);
  b.writeUInt32LE(36 + data, 4);
  b.write("WAVE", 8);
  b.write("fmt ", 12);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(RATE, 24);
  b.writeUInt32LE(RATE * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36);
  b.writeUInt32LE(data, 40);
  return b;
}

const wavSize = (ms) => 44 + Math.round((ms / 1000) * RATE) * 2;

// Word clips ~1.5 s, phrases ~3 s, English ~1 s and ~2 s: long enough to
// still be playing when a check cuts them off.
const CLIP_BASE_MS = [1500, 3000, 1000, 2000]; // columns M, N, O, P

/**
 * Length in ms of every clip the `Words` tab refers to (`M:P`). Each clip
 * ID gets its own length, so the page-side log can name an object URL
 * after its clip by the blob's size. (Unique: the offset is `row * 4 +
 * column`, and the base lengths differ by multiples of 4.)
 * @returns {Map<string, number>}
 */
function clipLengths(sheet) {
  const lengths = new Map();
  (sheet.tabs.Words ?? []).forEach((row, r) => {
    if (r === 0) return;
    for (let k = 0; k < 4; k += 1) {
      const id = row[12 + k];
      if (id && !lengths.has(id)) lengths.set(id, CLIP_BASE_MS[k] + (r - 1) * 4 + k);
    }
  });
  return lengths;
}

/** Length in ms of one stub clip, or `undefined` when the sheet has no such clip. */
export function clipLength(sheet, id) {
  return clipLengths(sheet).get(id);
}

// ================================================================== the stubs

const SPREADSHEET_MIME = "application/vnd.google-apps.spreadsheet";
const FOLDER_MIME = "application/vnd.google-apps.folder";

const CONFIG_STUB = 'export const CLIENT_ID = "stub-client-id";\n';

// The page-side name of the question "what does this token request get?".
// openApp answers it per device (see `refuseToken` and `useAccount`).
const TOKEN_ANSWER = "__tokenAnswer";

// The device is asked at the moment of the request, so the switches count
// as they are then. The answer is delivered by a timer, as before: a check
// that stops the clock holds the answer back.
const GIS_STUB = `
  window.google = { accounts: { oauth2: { initTokenClient(config) {
    return {
      callback: config.callback,
      error_callback: config.error_callback,
      requestAccessToken() {
        const asked = window.${TOKEN_ANSWER}();
        setTimeout(async () => {
          const { token } = await asked;
          if (token === null) {
            // What auth.js handles for a popup the browser blocked.
            this.error_callback?.({ type: "popup_failed_to_open" });
          } else {
            this.callback({ access_token: token, expires_in: 3600 });
          }
        }, 0);
      },
    };
  } } } };
`;

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "*",
  "access-control-allow-methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
};

const ERROR_STATUS = { 400: "INVALID_ARGUMENT", 401: "UNAUTHENTICATED", 404: "NOT_FOUND", 500: "INTERNAL", 503: "UNAVAILABLE" };

const ok = (json) => ({ status: 200, json });
const googleError = (status, message) => ({
  status,
  json: { error: { code: status, message, status: ERROR_STATUS[status] ?? "UNKNOWN" } },
});

function safeDecode(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

function parseJson(text) {
  try {
    return JSON.parse(text ?? "");
  } catch {
    return undefined;
  }
}

/**
 * Decide what a request is. Returns `{ sheet, target, unknown }` for a
 * request the stub has no answer for, else
 * `{ sheet, target, write, open, notFound, run }`:
 * `sheet` is the account the request went to (and whose `requests` list
 * it), `target` names the request in logs (the A1 range for a values
 * call), `write` marks the calls the failure switch applies to, `open` the
 * one call that needs no token, `notFound` is the message for a caller
 * whose token belongs to another account, and `run()` produces the answer.
 *
 * `caller` is the account of the request's token, or `null`. A request
 * that names no spreadsheet and no clip belongs to the caller; without
 * one, to the account the device is set to.
 */
function plan(state, caller, method, url, bodyText) {
  const home = caller ?? state.account;
  if (url.href === "https://accounts.google.com/gsi/client" && method === "GET") {
    return { sheet: home, target: "sign-in script", open: true, run: () => ({ status: 200, script: GIS_STUB }) };
  }
  if (url.hostname === "www.googleapis.com") return planDrive(state, home, method, url);
  if (url.hostname === "sheets.googleapis.com") {
    const named = /^\/v4\/spreadsheets\/([^/:]+)(.*)$/.exec(url.pathname);
    const sheet = named ? state.accounts.find((account) => account.id === named[1]) : undefined;
    if (!sheet) {
      return { sheet: home, target: `Sheets ${safeDecode(url.pathname)}${safeDecode(url.search)}`, unknown: "not the spreadsheet of an account on this device" };
    }
    return { sheet, notFound: "Requested entity was not found.", ...planSheets(sheet, named[2], method, url, bodyText) };
  }
  return { sheet: home, target: url.href, unknown: "not a Google endpoint the app uses" };
}

function planDrive(state, home, method, url) {
  const clip = /^\/drive\/v3\/files\/([^/]+)$/.exec(url.pathname);
  if (method === "GET" && clip && url.searchParams.get("alt") === "media") {
    const id = safeDecode(clip[1]);
    const target = `Drive clip ${id}`;
    // A clip belongs to the sheet that names it: the caller's own first.
    const sheet = [home, ...state.accounts].find((account) => clipLengths(account).has(id));
    if (!sheet) return { sheet: home, target, unknown: "no cell of Words!M:P holds this clip ID" };
    const ms = clipLengths(sheet).get(id);
    return {
      sheet,
      target,
      notFound: `File not found: ${id}.`,
      run: async () => {
        sheet.clips.fetched.push(id);
        if (sheet.clips.delay[id]) await sleep(sheet.clips.delay[id]);
        const failure = sheet.clips.fail[id];
        if (failure) return googleError(failure === true ? 500 : failure, `Stub: clip ${id} is set to fail`);
        return { status: 200, wav: wav(ms) };
      },
    };
  }
  if (method === "GET" && url.pathname === "/drive/v3/files") {
    const mime = /mimeType='([^']+)'/.exec(url.searchParams.get("q") ?? "")?.[1];
    // Discovery finds what the account of the token owns.
    const found = (id) => ok({ files: [{ id, createdTime: "2026-01-01T00:00:00.000Z" }] });
    if (mime === SPREADSHEET_MIME) return { sheet: home, target: "Drive files (spreadsheet)", run: () => found(home.id) };
    if (mime === FOLDER_MIME) {
      const folder = home.id === DEFAULT_SHEET_ID ? DEFAULT_FOLDER_ID : `${DEFAULT_FOLDER_ID}-${home.id}`;
      return { sheet: home, target: "Drive files (folder)", run: () => found(folder) };
    }
  }
  return { sheet: home, target: `Drive ${safeDecode(url.pathname)}${safeDecode(url.search)}`, unknown: "only discovery and clip downloads are stubbed" };
}

/** A call on the spreadsheet of `sheet`; `rest` is the path after its ID. */
function planSheets(sheet, rest, method, url, bodyText) {
  const params = Object.fromEntries(url.searchParams);
  const body = parseJson(bodyText);
  const other = (reason) => ({ target: `Sheets ${safeDecode(url.pathname)}${safeDecode(url.search)}`, unknown: reason });

  // ---- :batchUpdate — addSheet only
  if (rest === ":batchUpdate" && method === "POST") {
    const requests = Array.isArray(body?.requests) ? body.requests : [];
    const kinds = requests.flatMap((request) => Object.keys(request ?? {}));
    const titles = requests.map((request) => request?.addSheet?.properties?.title);
    const target = `:batchUpdate ${kinds.join(", ") || "(no requests)"}`;
    if (requests.length === 0 || kinds.some((kind) => kind !== "addSheet") || kinds.length !== requests.length) {
      return { target, unknown: "only addSheet is stubbed" };
    }
    if (titles.some((title) => typeof title !== "string" || title === "")) {
      return { target, unknown: "addSheet without a title" };
    }
    return {
      target: `:batchUpdate ${titles.map((title) => `addSheet ${title}`).join(", ")}`,
      write: true,
      record: titles.map((title) => ({ method, range: null, values: null, addSheet: title })),
      run: () => {
        // All or nothing, like Google.
        const exists = (title) => Object.hasOwn(sheet.tabs, title) && sheet.tabs[title] !== null;
        const taken = titles.find((title, i) => exists(title) || titles.indexOf(title) !== i);
        if (taken !== undefined) {
          return googleError(400, `Invalid requests[${titles.indexOf(taken)}].addSheet: A sheet with the name "${taken}" already exists. Please enter another name.`);
        }
        for (const title of titles) sheet.tabs[title] = [];
        return ok({
          spreadsheetId: sheet.id,
          replies: titles.map((title) => ({
            addSheet: { properties: { title, sheetType: "GRID", gridProperties: { rowCount: 1000, columnCount: 26 } } },
          })),
        });
      },
    };
  }

  // ---- values: GET, PUT (update), POST …:append
  if (!rest.startsWith("/values/")) return other("only values calls and :batchUpdate are stubbed");
  let spec = rest.slice("/values/".length);
  const append = method === "POST" && spec.endsWith(":append");
  if (append) spec = spec.slice(0, -":append".length);
  const a1 = safeDecode(spec);
  const target = append ? `${a1}:append` : a1;
  const unknown = (reason) => ({ target: `${target}${safeDecode(url.search)}`, unknown: reason });

  if (method === "POST" && !append) return unknown("for POST only …:append is stubbed");
  const range = parseA1(a1);
  if (!range) return unknown("a range the stub cannot read");
  const tabRows = () => (Object.hasOwn(sheet.tabs, range.tab) ? sheet.tabs[range.tab] : null);
  // What Google answers for a tab that does not exist. The app relies on it.
  const noTab = () => googleError(400, `Unable to parse range: ${a1}`);
  const extra = (allowed) => Object.keys(params).filter((key) => !allowed.includes(key));

  if (method === "GET") {
    if (extra([]).length > 0) return unknown(`query parameter "${extra([])[0]}" is not stubbed`);
    return {
      target,
      run: () => {
        const rows = tabRows();
        if (!rows) return noTab();
        const values = readCells(rows, range);
        // An empty range has no `values` field at all.
        return ok({ range: a1, majorDimension: "ROWS", ...(values.length > 0 ? { values } : {}) });
      },
    };
  }

  if (method === "PUT" || append) {
    const allowed = append ? ["valueInputOption", "insertDataOption"] : ["valueInputOption"];
    if (extra(allowed).length > 0) return unknown(`query parameter "${extra(allowed)[0]}" is not stubbed`);
    if (params.valueInputOption !== undefined && params.valueInputOption !== "RAW") {
      return unknown("only valueInputOption=RAW is stubbed");
    }
    if (params.insertDataOption !== undefined && !["INSERT_ROWS", "OVERWRITE"].includes(params.insertDataOption)) {
      return unknown("this insertDataOption is not stubbed");
    }
    if (body?.majorDimension !== undefined && body.majorDimension !== "ROWS") {
      return unknown("only majorDimension=ROWS is stubbed");
    }
    const values = body?.values;
    return {
      target,
      write: true,
      record: [{ method, range: a1, values }],
      run: () => {
        if (params.valueInputOption === undefined) {
          return googleError(400, "'valueInputOption' is required but not specified");
        }
        if (!Array.isArray(values) || !values.every(Array.isArray)) {
          return googleError(400, 'Invalid JSON payload: "values" must be a list of rows');
        }
        const rows = tabRows();
        if (!rows) return noTab();
        const height = values.length;
        const width = widthOf(values);

        if (append) {
          // After the last row that holds anything, never above the range.
          let last = -1;
          rows.forEach((row, r) => {
            if (row.some((cell) => cell !== "")) last = r;
          });
          const at = Math.max(last + 1, range.r0);
          writeCells(rows, at, range.c0, values);
          const updates = { spreadsheetId: sheet.id, updatedRows: height, updatedColumns: width, updatedCells: height * width };
          if (height > 0 && width > 0) {
            updates.updatedRange = formatA1(range.tab, at, range.c0, at + height - 1, range.c0 + width - 1);
          }
          return { ...ok({ spreadsheetId: sheet.id, updates }), extra: { updatedRange: updates.updatedRange } };
        }

        // Google refuses an update that does not fit its range.
        if (range.r0 + height - 1 > range.r1) {
          return googleError(400, `Requested writing within range [${a1}], but tried writing to row [${range.r1 + 2}]`);
        }
        if (range.c0 + width - 1 > range.c1) {
          return googleError(400, `Requested writing within range [${a1}], but tried writing to column [${columnName(range.c1 + 1)}]`);
        }
        writeCells(rows, range.r0, range.c0, values);
        return ok({
          spreadsheetId: sheet.id,
          updatedRange: height > 0 && width > 0 ? formatA1(range.tab, range.r0, range.c0, range.r0 + height - 1, range.c0 + width - 1) : a1,
          updatedRows: height,
          updatedColumns: width,
          updatedCells: height * width,
        });
      },
    };
  }

  return unknown("this method is not stubbed");
}

/** Answer one request to anything that is not the served origin. */
async function answer(route, state) {
  const { errors } = state;
  const request = route.request();
  const method = request.method();
  const url = new URL(request.url());
  // The stub answers by token: whose it is decides what the call may see.
  const authorization = await request.headerValue("authorization");
  const caller = state.accounts.find((account) => authorization === `Bearer ${account.token}`) ?? null;
  const step = plan(state, caller, method, url, request.postData());
  const { sheet } = step;
  const log = (status) => sheet.requests.push({ method, target: step.target, status });
  const reply = ({ status, json, script, wav: clip }) => {
    if (script !== undefined) return route.fulfill({ status, headers: CORS, contentType: "text/javascript", body: script });
    if (clip !== undefined) return route.fulfill({ status, headers: CORS, contentType: "audio/wav", body: clip });
    return route.fulfill({ status, headers: CORS, contentType: "application/json", body: JSON.stringify(json) });
  };

  // Route interception answers before the network, so the browser's offline
  // mode does not reach these requests by itself (see openApp).
  if (state.offline) {
    log("offline");
    return route.abort("internetdisconnected");
  }

  if (step.unknown) {
    const message = `stub: unknown request ${method} ${step.target} — ${step.unknown} (${url.href})`;
    errors.push(message);
    console.error(`browser-check ${message}`);
    process.exitCode = 1; // loud even when the check does not look at `errors`
    log(500);
    return reply(googleError(500, `browser-check ${message}`));
  }

  // Google refuses a call without a valid access token.
  if (!step.open && caller === null) {
    log(401);
    return reply(googleError(401, "Request had invalid authentication credentials."));
  }

  // A file of another account does not exist for this caller.
  if (!step.open && sheet !== caller) {
    log(404);
    return reply(googleError(404, step.notFound));
  }

  if (step.write && sheet.failing !== null) {
    sheet.refused.push(...step.record);
    log(sheet.failing);
    return reply(googleError(sheet.failing, "Stub: writes are set to fail"));
  }

  const result = await step.run();
  if (step.write && result.status === 200) {
    sheet.writes.push(...step.record.map((entry) => ({ ...entry, ...result.extra })));
  }
  log(result.status);
  return reply(result);
}

// ====================================================== the page-side observer

// Runs before any page script. Observation only: nothing the app sees
// behaves differently, except that speech is spoken at volume 0 and, with
// `noVoices`, the browser reports no voices.
function observer({ sizeToId, noVoices }) {
  const log = [];
  window.__log = log;
  const t0 = performance.now();
  const now = () => Math.round(performance.now() - t0);

  /** What the learner is looking at right now. */
  const screen = () => {
    const visible = (el) => Boolean(el) && !el.hidden;
    const shown = (id) => visible(document.getElementById(id));
    const card = document.getElementById("card");
    if (visible(card)) {
      const back = shown("card-back") || shown("choice-back") || card.classList.contains("answered");
      return `card[${document.getElementById("word-front")?.textContent}]${back ? ":back" : ":front"}`;
    }
    for (const el of document.querySelectorAll('[id^="state-"]')) {
      if (visible(el)) return el.id.slice("state-".length);
    }
    return "?";
  };
  window.__screen = screen;
  const push = (entry) => log.push({ t: now(), screen: screen(), ...entry });

  // Object URLs -> clip names (every stub clip has its own size).
  const labels = new Map();
  const origCreate = URL.createObjectURL.bind(URL);
  URL.createObjectURL = (blob) => {
    const url = origCreate(blob);
    labels.set(url, sizeToId[blob.size] ?? (blob.size < 4000 ? "silence" : `blob(${blob.size})`));
    return url;
  };
  const label = (src) => labels.get(src) ?? (src ? src.slice(0, 40) : "(none)");

  // Negative control for the autoplay policy: a play() with no user
  // gesture, on its own element, before the app boots.
  const OrigAudio = window.Audio;
  {
    const probe = new OrigAudio("data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAwF0AAIC7AAACABAAZGF0YQAAAAA=");
    window.__control = probe.play().then(() => "allowed", (e) => e.name);
  }

  // Every <audio> the app creates, in creation order: #0 = listen mode
  // (player.js), #1 = review (clipplayer.js).
  window.__audios = [];
  window.Audio = function (...args) {
    const el = new OrigAudio(...args);
    const n = window.__audios.push(el) - 1;
    for (const type of ["playing", "pause", "ended", "error"]) {
      el.addEventListener(type, () =>
        push({ k: "audio", n, ev: type, clip: label(el.src), at: +el.currentTime.toFixed(3) }),
      );
    }
    const origPause = el.pause.bind(el);
    el.pause = () => {
      if (!el.paused && !el.ended) push({ k: "audio", n, ev: "pause() cuts", clip: label(el.src), at: +el.currentTime.toFixed(3) });
      return origPause();
    };
    const origPlay = el.play.bind(el);
    el.play = () => {
      const clip = label(el.src);
      push({ k: "audio", n, ev: "play()", clip });
      const p = origPlay();
      p.then(
        () => {},
        (e) => push({ k: "audio", n, ev: "play() rejected", clip, why: e.name }),
      );
      return p;
    };
    return el;
  };
  window.Audio.prototype = OrigAudio.prototype;

  // Web Speech: log speak/cancel and the utterance lifecycle; spoken at
  // volume 0 so the check does not talk out loud.
  const synth = window.speechSynthesis;
  if (synth) {
    if (noVoices) synth.getVoices = () => [];
    const origSpeak = synth.speak.bind(synth);
    const origCancel = synth.cancel.bind(synth);
    synth.speak = (u) => {
      push({ k: "speech", ev: "speak()", text: u.text, lang: u.lang });
      u.volume = 0;
      for (const type of ["start", "end", "error"]) {
        u.addEventListener(type, (e) =>
          push({ k: "speech", ev: type, text: u.text, ...(e.error ? { why: e.error } : {}) }),
        );
      }
      return origSpeak(u);
    };
    synth.cancel = () => {
      if (synth.speaking || synth.pending) push({ k: "speech", ev: "cancel()" });
      return origCancel();
    };
  }

  // The learner's input, as the page receives it (capture phase).
  document.addEventListener("keydown", (e) => push({ k: "input", ev: `key ${e.key === " " ? "Space" : e.key}` }), true);
  document.addEventListener("click", (e) => {
    const el = e.target.closest?.("button, a, #card");
    push({ k: "input", ev: `click ${el?.id || el?.className || e.target.tagName}` });
  }, true);
}

// ==================================================================== openApp

/**
 * What openApp set up in a context, the device:
 * `{ origin, sheet, accounts, account, refuseToken, errors, offline }`.
 * `sheet` is the account the device was opened with, `accounts` every
 * account it has been told about, `account` the one the next token request
 * is for.
 */
const contexts = new WeakMap();

function device(context, caller) {
  const state = contexts.get(context);
  if (!state) throw new Error(`${caller}(): \`context\` must come from an openApp() call`);
  return state;
}

/**
 * The switch for a token that cannot be had, for one device (a `context`
 * from {@link openApp}): the Google session has ended, or the browser
 * blocked the popup. While it is on, a token request on that device gets
 * no token: the token client calls
 * `error_callback({ type: "popup_failed_to_open" })` and not `callback`.
 * `refuseToken(context, false)` lets token requests succeed again.
 *
 * It can be changed while the page is open. To have it on before the app
 * starts, pass `refuseToken: true` to `openApp`. A token the app already
 * holds stays valid until its hour is over.
 */
export function refuseToken(context, on = true) {
  device(context, "refuseToken").refuseToken = Boolean(on);
}

/**
 * The switch for the account of one device: from now on a token request on
 * that device is for the account of `sheet` (from {@link createSheet},
 * with an `id` of its own). It can be changed while the page is open; the
 * token the app already holds stays the one it got.
 *
 * A device knows the account it was opened with and every account named
 * here, from that call on. The stub answers by token: a token of an
 * account the device does not know is a 401; a call with one account's
 * token on the spreadsheet or on a clip of another is a 404.
 */
export function useAccount(context, sheet) {
  const state = device(context, "useAccount");
  if (!state.accounts.includes(sheet)) {
    if (typeof sheet?.id !== "string" || typeof sheet?.token !== "string") {
      throw new TypeError("useAccount(): pass a sheet from createSheet()");
    }
    if (state.accounts.some((known) => known.id === sheet.id)) {
      throw new Error(
        `useAccount(): this device already has another account with the spreadsheet "${sheet.id}" — give the second one its own: createSheet({ id: "…" })`,
      );
    }
    state.accounts.push(sheet);
  }
  state.account = sheet;
}

// Screens the app only passes through while it starts.
const PASSING = ["?", "loading", "onboard-setup"];

/**
 * Open the app with the stubs installed and wait until it has left the
 * loading screen: Home, or the screen the sheet leads to (`empty`, the
 * onboarding steps, `signin`, `error`).
 *
 * A call without `context` creates a fresh browser context: a new device
 * with an empty `localStorage`. Two devices on one account are two calls
 * with the same `sheet`. A call with the `context` of an earlier call opens
 * another tab on that device (same `localStorage`, sheet and clock).
 *
 * - `origin`: from {@link serve}.
 * - `sheet`: from {@link createSheet}; a default sheet when left out. It
 *   is the account that is signed in on the device, until
 *   {@link useAccount} names another.
 * - `refuseToken`: `true` starts with token requests refused, so the first
 *   silent request of the app fails ({@link refuseToken}). Together with
 *   `context` it sets the switch of that device.
 * - `viewport`: default 1024x768.
 * - `now`: the page's date and time at the start (a `Date`, a timestamp or
 *   a string such as `"2026-12-06T10:00:00"`, local time). Installs the
 *   driver's clock: time runs on from there, and the check moves it with
 *   `context.clock` (README, "The clock"). Without `now` the page has the
 *   real time and `context.clock` is not installed.
 * - `noVoices`: the browser reports no speech voices.
 *
 * @returns {Promise<{ page, context, sheet, errors: string[] }>} `errors`
 *   collects, for the whole context: page errors, `console.error`, failed
 *   loads from the served origin, and requests the stub did not know.
 *   Google calls the stub refused on purpose (a missing tab, the failure
 *   switch, another account's file, offline) are not errors. `sheet` is
 *   the account the device was opened with.
 */
export async function openApp(browser, { origin, sheet, viewport = { width: 1024, height: 768 }, now, noVoices = false, refuseToken: refused, context } = {}) {
  let state = context ? contexts.get(context) : undefined;
  if (context && !state) throw new Error("openApp(): `context` must come from an earlier openApp() call");
  if (state && sheet && sheet !== state.sheet) throw new Error("openApp(): this context already uses another sheet");
  if (state && refused !== undefined) state.refuseToken = Boolean(refused);

  if (!state) {
    if (!origin) throw new Error("openApp(): `origin` is required — pass the one from serve()");
    const first = sheet ?? createSheet();
    state = { origin, sheet: first, accounts: [first], account: first, refuseToken: Boolean(refused), errors: [], offline: false };
    context = await browser.newContext({ viewport });
    contexts.set(context, state);
    // A step that cannot be done fails after 10 s, not after the driver's 30.
    context.setDefaultTimeout(10_000);

    // The stub answers before the network does, so it has to know when the
    // check took the context offline.
    const setOffline = context.setOffline.bind(context);
    context.setOffline = async (offline) => {
      state.offline = Boolean(offline);
      await setOffline(offline);
    };

    if (now !== undefined) await context.clock.install({ time: now });

    // The audio log names clips after the sheet the device was opened with.
    const sizeToId = Object.fromEntries([...clipLengths(state.sheet)].map(([id, ms]) => [wavSize(ms), id]));
    await context.addInitScript(observer, { sizeToId, noVoices });

    // What the stubbed sign-in script asks for each token request.
    await context.exposeBinding(TOKEN_ANSWER, () => ({ token: state.refuseToken ? null : state.account.token }));

    await context.route(`${origin}/js/config.js`, (route) =>
      state.offline ? route.abort("internetdisconnected") : route.fulfill({ contentType: "text/javascript", body: CONFIG_STUB }),
    );
    // Everything that is not the served origin is the stub's: a check never
    // talks to the internet.
    await context.route(
      (url) => url.protocol.startsWith("http") && url.origin !== origin,
      (route) => answer(route, state),
    );
  }

  const { errors } = state;
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    // Chrome logs every failed request. For the stubbed hosts the stub
    // itself says what counts as an error (see `answer`).
    const from = message.location().url ?? "";
    if (message.text().startsWith("Failed to load resource") && !from.startsWith(`${state.origin}/`)) return;
    errors.push(`console.error: ${message.text()}${from ? ` (${from})` : ""}`);
  });

  await page.goto(`${state.origin}/`);
  try {
    await page.waitForFunction((passing) => !passing.includes(window.__screen()), PASSING, { timeout: 10_000 });
  } catch {
    const where = await screen(page).catch(() => "?");
    throw new Error(
      `openApp(): the app was still on "${where}" after 10 s` +
        (errors.length > 0 ? `\n  ${errors.join("\n  ")}` : ""),
    );
  }
  return { page, context, sheet: state.sheet, errors };
}

// ============================================================ reading the page

/** The screen on show: `home`, `empty`, `done`, `listen`, `signin`, …, or
 *  `card[<word>]:front` / `card[<word>]:back` in a session. */
export async function screen(page) {
  return page.evaluate(() => window.__screen());
}

/**
 * Wait until `probe()` returns something truthy and return it. For
 * conditions outside the page (the sheet, a log); inside the page use the
 * driver's own waits.
 */
export async function until(probe, { timeout = 5000, what = "the condition" } = {}) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() >= deadline) throw new Error(`Timed out after ${timeout} ms waiting for ${what}`);
    await sleep(20);
  }
}

/** Take (and clear) the page's observation log. */
export async function take(page) {
  return page.evaluate(() => window.__log.splice(0));
}

/** One line per log entry, for reading. */
export function fmt(entries, { input = true } = {}) {
  return entries
    .filter((e) => input || e.k !== "input")
    .map((e) => {
      const t = String(e.t).padStart(6);
      if (e.k === "audio") return `${t}  audio#${e.n} ${e.ev.padEnd(15)} ${e.clip}${e.at ? ` @${e.at}s` : ""}${e.why ? ` (${e.why})` : ""}   [${e.screen}]`;
      if (e.k === "speech") return `${t}  speech  ${e.ev.padEnd(15)} ${e.text !== undefined ? JSON.stringify(e.text) : ""}${e.lang ? ` ${e.lang}` : ""}${e.why ? ` (${e.why})` : ""}   [${e.screen}]`;
      return `${t}  > ${e.ev}   [${e.screen}]`;
    })
    .join("\n");
}

/** The audible starts in a log: clips that reached "playing" on the review
 *  element (#1) and utterances that were handed to speech synthesis. */
export function sounds(entries) {
  return entries
    .filter((e) => (e.k === "audio" && e.n === 1 && e.ev === "playing" && e.clip !== "silence") ||
      (e.k === "speech" && e.ev === "speak()" && e.text !== ""))
    .map((e) => (e.k === "audio" ? e.clip : `voice:${e.text}`));
}

/** Review-audio state right now. */
export async function audioState(page) {
  return page.evaluate(() => {
    const a = window.__audios[1];
    const mute = document.getElementById("btn-mute");
    return {
      screen: window.__screen(),
      playing: Boolean(a) && !a.paused && !a.ended,
      speaking: window.speechSynthesis.speaking,
      pressed: mute?.getAttribute("aria-pressed") ?? null,
      title: mute?.title ?? null,
      stored: localStorage.getItem("iv-flash-cards.autoplay-muted"),
      focus: document.activeElement?.id || document.activeElement?.tagName,
    };
  });
}

// ================================================================== reporting

/**
 * PASS/FAIL lines for a check script, and its exit code.
 *
 *   const { scenario, check, note, done } = checklist();
 *   scenario("Home");
 *   check("reaches Home", where === "home", where);   // 3rd: shown on FAIL
 *   done();   // prints the total; a failure makes the process exit non-zero
 */
export function checklist() {
  let total = 0;
  const failed = [];
  let current = "";
  return {
    scenario(name) {
      current = name;
      console.log(`\n${name}`);
    },
    check(name, pass, detail = "") {
      total += 1;
      if (!pass) failed.push(current ? `${current}: ${name}` : name);
      console.log(`  ${pass ? "PASS" : "FAIL"}  ${name}${!pass && detail !== "" ? `  — ${detail}` : ""}`);
      return Boolean(pass);
    },
    note(text) {
      console.log(`  note  ${text}`);
    },
    done() {
      console.log(`\n${total - failed.length} of ${total} checks pass${failed.length > 0 ? `; failed:\n  ${failed.join("\n  ")}` : ""}`);
      if (failed.length > 0) process.exitCode = 1;
      return failed.length === 0;
    },
  };
}
