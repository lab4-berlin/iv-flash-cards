// Smoke check: the app of this working copy starts, grades and saves
// against the stubbed Google backend (issue #113). Runs against whatever
// the branch contains.
//
//   node checks/smoke.mjs          HEADED=1 for a real Chrome window
//
// Exits non-zero when a check fails.

import {
  serve,
  launch,
  createSheet,
  words,
  openApp,
  screen,
  until,
  sleep,
  wordRow,
  checklist,
  SETTINGS_HEADER,
  ACTIVITY_HEADER,
  WORDS_HEADER,
} from "../harness.mjs";

// A fixed clock: the dates the app writes are known, and the retry timer of
// the write queue can be run without waiting for it.
const NOW = "2026-12-06T10:00:00";
const TODAY = "2026-12-06";
const RETRY_MS = 30_000; // site/js/queue.js: retry timer while writes are pending

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const line = (write) => `${write.method} ${write.range ?? `addSheet ${write.addSheet}`}`;
const { scenario, check, note, done } = checklist();

const server = await serve();
const browser = await launch();
console.log(`Chrome ${browser.version()}${process.env.HEADED === "1" ? "" : " (headless)"}, site/ served on ${server.origin}`);

/** One scenario: its own devices, closed at the end; a thrown error is a
 *  failed check, and the next scenario still runs. */
async function run(name, body) {
  scenario(name);
  const contexts = [];
  const open = async (options) => {
    const app = await openApp(browser, { origin: server.origin, now: NOW, ...options });
    contexts.push(app.context);
    return app;
  };
  try {
    await body(open);
  } catch (error) {
    check("the scenario ran to its end", false, error.message.split("\n")[0]);
  } finally {
    for (const context of contexts) await context.close().catch(() => {});
  }
}

/** Nothing went wrong in the page, including shortly after the last step. */
async function quiet(errors) {
  await sleep(300);
  check("no page error, no console.error", errors.length === 0, errors.join(" | "));
}

/** Start a Cards session and grade its first card "Knew it". Returns the
 *  word and its sheet row. */
async function gradeFirstCard(page, sheet) {
  await page.click("#btn-cards");
  await page.waitForSelector("#card:not([hidden])");
  const word = await page.textContent("#word-front");
  await page.keyboard.press("Space"); // reveal
  await page.waitForSelector("#grades:not([hidden])");
  await page.keyboard.press("2"); // Knew it
  return { word, row: wordRow(sheet, word) };
}

await run("A sheet with words", async (open) => {
  const sheet = createSheet();
  const { page, errors } = await open({ sheet });
  check("the app reaches Home", (await screen(page)) === "home", await screen(page));
  check(
    "the words were read from the stubbed sheet",
    sheet.requests.some((r) => r.method === "GET" && r.target === "Words!A2:P" && r.status === 200),
  );
  await quiet(errors);
  check("starting on a sheet that is in shape writes nothing", sheet.writes.length === 0, JSON.stringify(sheet.writes));
});

await run("A sheet whose Activity tab does not exist", async (open) => {
  const sheet = createSheet({ activity: null });
  const { page, errors } = await open({ sheet });
  check("the app reaches Home", (await screen(page)) === "home", await screen(page));
  if (sheet.tabs.Activity === null) {
    note("the app on this branch does not create the Activity tab — its header and the second load are not checked");
  } else {
    check("the app created the tab with the header date | goal | correct | done", same(sheet.tabs.Activity, [ACTIVITY_HEADER]), JSON.stringify(sheet.tabs.Activity));
    const writes = sheet.writes.length;
    const second = await open({ sheet });
    check("a second load reaches Home", (await screen(second.page)) === "home", await screen(second.page));
    await quiet(second.errors);
    check(
      "a second load adds nothing",
      sheet.writes.length === writes && same(sheet.tabs.Activity, [ACTIVITY_HEADER]),
      JSON.stringify(sheet.writes.slice(writes)),
    );
  }
  await quiet(errors);
});

// The Words header before #143: M and N still carry the historical _es.
const OLD_WORDS_HEADER = WORDS_HEADER.map((cell) =>
  cell === "audio_word" ? "audio_word_es" : cell === "audio_phrase" ? "audio_phrase_es" : cell,
);

await run("A blank Words tab gets the header of #143", async (open) => {
  const sheet = createSheet({ words: [] });
  const { page, errors } = await open({ sheet });
  check("the app gets past the blank sheet", ["home", "empty"].includes(await screen(page)), await screen(page));
  const header = sheet.writes.find((w) => w.range === "Words!A1:P1");
  check(
    "it writes M1 audio_word and N1 audio_phrase, O1 and P1 unchanged",
    header && header.values[0][12] === "audio_word" && header.values[0][13] === "audio_phrase" &&
      header.values[0][14] === "audio_word_en" && header.values[0][15] === "audio_phrase_en",
    JSON.stringify(header?.values),
  );
  await quiet(errors);
});

await run("A sheet with the headers of before #143 (audio_word_es, audio_phrase_es)", async (open) => {
  const sheet = createSheet({ words: [OLD_WORDS_HEADER, ...words().slice(1)] });
  const { page, errors } = await open({ sheet });
  check("the app reaches Home", (await screen(page)) === "home", await screen(page));
  const { word, row } = await gradeFirstCard(page, sheet);
  await until(() => sheet.writes.some((w) => (w.range ?? "").startsWith("Words!G")), { what: "the grade" }).catch(() => {});
  check(
    `a grade of "${word}" is written to its row`,
    sheet.writes.some((w) => w.range === `Words!G${row}:L${row}`),
    sheet.writes.map(line).join(", "),
  );
  check("row 1 is not written and keeps the old headers", !sheet.writes.some((w) => (w.range ?? "").startsWith("Words!A1")) && same(sheet.tabs.Words[0], OLD_WORDS_HEADER), JSON.stringify(sheet.tabs.Words[0]));
  await quiet(errors);
});

await run("A sheet whose learning_language is en, from before #143", async (open) => {
  const sheet = createSheet({
    words: words({ word: "apple", language: "en" }, { word: "house", language: "en" }),
    settings: [SETTINGS_HEADER, ["learning_language", "en"]],
  });
  const { page, errors } = await open({ sheet });
  check("the app reaches Home, not the picker", (await screen(page)) === "home", await screen(page));
  check("nothing was written to Settings", !sheet.writes.some((w) => (w.range ?? "").startsWith("Settings")), JSON.stringify(sheet.writes));
  await quiet(errors);
});

await run("A sheet whose Settings tab does not exist", async (open) => {
  const sheet = createSheet({ settings: null });
  const { page, errors } = await open({ sheet });
  check("the app asks for the learning language", (await screen(page)) === "onboard-language", await screen(page));
  const offered = await page.locator("#ob-menu button:not(#ob-continue)").allTextContents();
  check(
    "the picker offers five languages, not English (#143)",
    same(offered, ["Spanish", "French", "German", "Italian", "Portuguese"]),
    JSON.stringify(offered),
  );
  check(
    "the read of the missing tab was answered with 400",
    sheet.requests.some((r) => r.method === "GET" && r.target === "Settings!A1:B1" && r.status === 400),
  );
  check("the app added the tab with the header key | value", same(sheet.tabs.Settings, [SETTINGS_HEADER]), JSON.stringify(sheet.tabs.Settings));
  check(
    "by addSheet, then one write of the header",
    same(sheet.writes, [
      { method: "POST", range: null, values: null, addSheet: "Settings" },
      { method: "PUT", range: "Settings!A1:B1", values: [SETTINGS_HEADER] },
    ]),
    JSON.stringify(sheet.writes),
  );
  await quiet(errors);
});

await run("Grading one card", async (open) => {
  const sheet = createSheet();
  const { page, errors } = await open({ sheet });
  const before = sheet.tabs.Words.map((row) => [...row]);
  const start = sheet.writes.length; // whatever starting wrote is not the grade's
  const { word, row } = await gradeFirstCard(page, sheet);
  await until(() => sheet.writes.length > start, { what: "the grade to reach the sheet" });
  await sleep(200); // anything else the grade might send
  const sent = sheet.writes.slice(start);
  check(
    `the grade of "${word}" is one write, to its own range: PUT Words!G${row}:L${row}`,
    same(sent.map(line), [`PUT Words!G${row}:L${row}`]),
    sent.map(line).join(", "),
  );
  check("the write is one row of six values", sent[0].values?.length === 1 && sent[0].values[0].length === 6, JSON.stringify(sent[0].values));
  const after = sheet.tabs.Words[row - 1];
  check(
    "the row now says: shown 1, right 1, wrong 0, reviewed today",
    same(after.slice(6, 10), ["1", "1", "0", TODAY]),
    JSON.stringify(after.slice(6, 12)),
  );
  check("the word's text (A:F) and clip (M:P) cells are untouched", same(after.slice(0, 6), before[row - 1].slice(0, 6)) && same(after.slice(12), before[row - 1].slice(12)));
  check(
    "no other row changed",
    sheet.tabs.Words.every((cells, i) => i === row - 1 || same(cells, before[i])),
  );
  check("the sync banner stays hidden", await page.isHidden("#banner"));
  await quiet(errors);
});

await run("Writes failing, then working again", async (open) => {
  const sheet = createSheet();
  const { page, context, errors } = await open({ sheet });
  const pending = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? "[]"), `iv-flash-cards.pending-writes.${sheet.id}`);

  const start = sheet.writes.length;
  sheet.failWrites(503);
  const { word, row } = await gradeFirstCard(page, sheet);
  const shown = await page.waitForSelector("#banner:not([hidden])", { timeout: 5000 }).then(() => true, () => false);
  check("a grade that cannot be saved shows the sync banner", shown);
  check(
    `the write of "${word}" (Words!G${row}:L${row}) was sent and refused`,
    sheet.refused.length >= 1 && sheet.refused.every((w) => w.range === `Words!G${row}:L${row}`),
    sheet.refused.map((w) => w.range).join(", "),
  );
  check("nothing reached the sheet", sheet.writes.length === start && same(sheet.tabs.Words[row - 1].slice(6, 12), ["", "", "", "", "", ""]));
  check("the grade is kept as one pending write", same((await pending()).map((entry) => entry.rowIndex), [row]), JSON.stringify(await pending()));

  sheet.failWrites(false);
  await context.clock.runFor(RETRY_MS); // the queue's retry timer comes due
  await until(() => sheet.writes.length > start, { what: "the pending write to be sent again" }).catch(() => {});
  check(
    `when writes work again the pending write goes through: PUT Words!G${row}:L${row}`,
    same(sheet.writes.slice(start).map(line), [`PUT Words!G${row}:L${row}`]),
    sheet.writes.slice(start).map(line).join(", ") || "nothing was written",
  );
  check("with the values of the grade", same(sheet.tabs.Words[row - 1].slice(6, 10), ["1", "1", "0", TODAY]), JSON.stringify(sheet.tabs.Words[row - 1].slice(6, 12)));
  const hidden = await page.waitForSelector("#banner", { state: "hidden", timeout: 5000 }).then(() => true, () => false);
  check("the banner disappears", hidden);
  check("no pending write is left", same(await pending(), []), JSON.stringify(await pending()));
  await quiet(errors);
});

await browser.close();
await server.close();
done();
