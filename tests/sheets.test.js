import { test, describe, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";

import {
  setSpreadsheetId,
  ensureHeader,
  ensureTabs,
  loadWords,
  readWordsFrom,
  readActivityRows,
  appendActivityRow,
  updateActivityRow,
  SheetsAuthError,
  SheetsError,
  HEADER_ROW,
  ACTIVITY_HEADER,
} from "../site/js/sheets.js";

const realFetch = globalThis.fetch;

/** Stub fetch with a queue of responses; records every call. */
function stubFetch(...responses) {
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push({ url: new URL(url), options });
    return responses.shift();
  };
  return calls;
}

const json = (payload) => new Response(JSON.stringify(payload), { status: 200 });

/** The values-API range a call addressed, decoded: "<id>/values/<range>". */
const target = (call) =>
  decodeURIComponent(call.url.pathname).replace("/v4/spreadsheets/", "");

beforeEach(() => setSpreadsheetId("sheet-1"));
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("setSpreadsheetId injection (ADR-0008)", () => {
  test("Sheets calls fail with a clear error before injection", async () => {
    setSpreadsheetId(null);
    const calls = stubFetch();

    await assert.rejects(loadWords("tok"), /setSpreadsheetId/);
    assert.equal(calls.length, 0); // fails before any network call
  });

  test("every call addresses the injected spreadsheet", async () => {
    const calls = stubFetch(json({ values: [] }));

    await loadWords("tok");

    assert.equal(target(calls[0]), "sheet-1/values/Words!A2:P");
    assert.equal(calls[0].options.headers.Authorization, "Bearer tok");
  });

  test("re-injection switches the target spreadsheet", async () => {
    const calls = stubFetch(json({ values: [] }));

    setSpreadsheetId("sheet-2");
    await loadWords("tok");

    assert.equal(target(calls[0]), "sheet-2/values/Words!A2:P");
  });
});

describe("loadWords", () => {
  test("maps rows to Words carrying their 1-based rowIndex", async () => {
    stubFetch(json({ values: [["hola", "hello"], ["adiós", "bye"]] }));

    const words = await loadWords("tok");

    assert.equal(words.length, 2);
    assert.equal(words[0].word, "hola");
    assert.equal(words[0].translation, "hello");
    assert.equal(words[0].rowIndex, 2);
    assert.equal(words[1].rowIndex, 3);
  });

  test("401 surfaces as SheetsAuthError", async () => {
    stubFetch(new Response("", { status: 401 }));

    await assert.rejects(loadWords("expired"), SheetsAuthError);
  });
});

describe("readWordsFrom (migration read path, ADR-0008)", () => {
  test("reads Words!A2:P of the explicit ID, not the injected one", async () => {
    const calls = stubFetch(json({ values: [["hola", "hello"]] }));

    const words = await readWordsFrom("tok", "legacy-sheet");

    assert.equal(target(calls[0]), "legacy-sheet/values/Words!A2:P");
    assert.equal(words[0].word, "hola");
    assert.equal(words[0].rowIndex, 2);
  });

  test("works without any injected ID", async () => {
    setSpreadsheetId(null);
    stubFetch(json({}));

    assert.deepEqual(await readWordsFrom("tok", "legacy-sheet"), []);
  });
});

describe("ensureHeader (issue #56)", () => {
  test("blank sheet gets the header row written", async () => {
    const calls = stubFetch(json({}), json({}));

    await ensureHeader("tok");

    assert.equal(calls.length, 2);
    assert.equal(calls[1].options.method, "PUT");
    assert.equal(target(calls[1]), "sheet-1/values/Words!A1:P1");
    assert.equal(calls[1].url.searchParams.get("valueInputOption"), "RAW");
    assert.deepEqual(JSON.parse(calls[1].options.body).values, [HEADER_ROW]);
  });

  test("any row-1 content is left untouched", async () => {
    const calls = stubFetch(json({ values: [["word"]] }));

    await ensureHeader("tok");

    assert.equal(calls.length, 1);
  });
});

describe("ensureTabs (ADR-0008, supersedes ensureHeader)", () => {
  const settingsOk = () => json({ values: [["key", "value"]] });
  const activityOk = () => json({ values: [ACTIVITY_HEADER] });

  test("all tabs in shape → three reads, no writes", async () => {
    const calls = stubFetch(json({ values: [HEADER_ROW] }), settingsOk(), activityOk());

    await ensureTabs("tok");

    assert.equal(calls.length, 3);
    assert.equal(target(calls[0]), "sheet-1/values/Words!A1:P1");
    assert.equal(target(calls[1]), "sheet-1/values/Settings!A1:B1");
    assert.equal(target(calls[2]), "sheet-1/values/Activity!A1:D1");
    assert.equal(calls[0].options.method, "GET");
    assert.equal(calls[1].options.method, "GET");
    assert.equal(calls[2].options.method, "GET");
  });

  test("blank Words sheet gets the A1:P1 header (ensureHeader behavior)", async () => {
    const calls = stubFetch(json({}), json({}), settingsOk(), activityOk());

    await ensureTabs("tok");

    assert.equal(calls[1].options.method, "PUT");
    assert.equal(target(calls[1]), "sheet-1/values/Words!A1:P1");
    assert.deepEqual(JSON.parse(calls[1].options.body).values, [HEADER_ROW]);
  });

  test("missing Settings tab (400) → addSheet, then key|value header", async () => {
    const calls = stubFetch(
      json({ values: [HEADER_ROW] }),
      new Response("", { status: 400 }), // values read of a missing tab
      json({}), // batchUpdate addSheet
      json({}), // header write
      activityOk(),
    );

    await ensureTabs("tok");

    assert.equal(calls.length, 5);
    const batch = calls[2];
    assert.equal(batch.options.method, "POST");
    assert.equal(decodeURIComponent(batch.url.pathname), "/v4/spreadsheets/sheet-1:batchUpdate");
    assert.deepEqual(JSON.parse(batch.options.body).requests, [
      { addSheet: { properties: { title: "Settings" } } },
    ]);
    const header = calls[3];
    assert.equal(header.options.method, "PUT");
    assert.equal(target(header), "sheet-1/values/Settings!A1:B1");
    assert.equal(header.url.searchParams.get("valueInputOption"), "RAW");
    assert.deepEqual(JSON.parse(header.options.body).values, [["key", "value"]]);
  });

  test("Settings tab exists but is blank → only the header is written", async () => {
    const calls = stubFetch(
      json({ values: [HEADER_ROW] }),
      json({}),
      json({}),
      activityOk(),
    );

    await ensureTabs("tok");

    assert.equal(calls.length, 4);
    assert.equal(calls[2].options.method, "PUT");
    assert.equal(target(calls[2]), "sheet-1/values/Settings!A1:B1");
  });

  test("Settings tab with any row-1 content is left untouched", async () => {
    const calls = stubFetch(
      json({ values: [HEADER_ROW] }),
      json({ values: [["custom"]] }),
      activityOk(),
    );

    await ensureTabs("tok");

    assert.equal(calls.length, 3);
    assert.equal(calls[2].options.method, "GET");
  });

  test("non-400 Settings failures are not swallowed", async () => {
    stubFetch(json({ values: [HEADER_ROW] }), new Response("", { status: 500 }));

    await assert.rejects(ensureTabs("tok"), (error) => {
      assert.ok(error instanceof SheetsError);
      assert.equal(error.status, 500);
      return true;
    });
  });

  test("401 surfaces as SheetsAuthError, not as a missing tab", async () => {
    stubFetch(json({ values: [HEADER_ROW] }), new Response("", { status: 401 }));

    await assert.rejects(ensureTabs("expired"), SheetsAuthError);
  });
});

describe("ensureTabs — the Activity tab (ADR-0010)", () => {
  const wordsOk = () => json({ values: [HEADER_ROW] });
  const settingsOk = () => json({ values: [["key", "value"]] });

  test("ACTIVITY_HEADER is date | goal | correct | done", () => {
    assert.deepEqual(ACTIVITY_HEADER, ["date", "goal", "correct", "done"]);
  });

  test("missing Activity tab (400) → addSheet, then the A1:D1 header", async () => {
    const calls = stubFetch(
      wordsOk(),
      settingsOk(),
      new Response("", { status: 400 }), // values read of a missing tab
      json({}), // batchUpdate addSheet
      json({}), // header write
    );

    await ensureTabs("tok");

    assert.equal(calls.length, 5);
    assert.equal(calls[2].options.method, "GET");
    assert.equal(target(calls[2]), "sheet-1/values/Activity!A1:D1");
    const batch = calls[3];
    assert.equal(batch.options.method, "POST");
    assert.equal(decodeURIComponent(batch.url.pathname), "/v4/spreadsheets/sheet-1:batchUpdate");
    assert.deepEqual(JSON.parse(batch.options.body).requests, [
      { addSheet: { properties: { title: "Activity" } } },
    ]);
    const header = calls[4];
    assert.equal(header.options.method, "PUT");
    assert.equal(target(header), "sheet-1/values/Activity!A1:D1");
    assert.equal(header.url.searchParams.get("valueInputOption"), "RAW");
    assert.deepEqual(JSON.parse(header.options.body).values, [ACTIVITY_HEADER]);
  });

  test("Activity tab exists but is blank → only the header is written", async () => {
    const calls = stubFetch(wordsOk(), settingsOk(), json({}), json({}));

    await ensureTabs("tok");

    assert.equal(calls.length, 4);
    assert.equal(calls[3].options.method, "PUT");
    assert.equal(target(calls[3]), "sheet-1/values/Activity!A1:D1");
    assert.deepEqual(JSON.parse(calls[3].options.body).values, [ACTIVITY_HEADER]);
  });

  test("Activity tab with any row-1 content is left untouched", async () => {
    const calls = stubFetch(wordsOk(), settingsOk(), json({ values: [["custom"]] }));

    await ensureTabs("tok");

    assert.equal(calls.length, 3);
  });

  test("a sheet with neither tab gets Settings first, then Activity", async () => {
    const calls = stubFetch(
      wordsOk(),
      new Response("", { status: 400 }),
      json({}),
      json({}),
      new Response("", { status: 400 }),
      json({}),
      json({}),
    );

    await ensureTabs("tok");

    const added = calls
      .filter((call) => call.url.pathname.endsWith(":batchUpdate"))
      .map((call) => JSON.parse(call.options.body).requests[0].addSheet.properties.title);
    assert.deepEqual(added, ["Settings", "Activity"]);
    assert.equal(calls.length, 7);
  });

  test("non-400 Activity failures are not swallowed", async () => {
    stubFetch(wordsOk(), settingsOk(), new Response("", { status: 500 }));

    await assert.rejects(ensureTabs("tok"), (error) => {
      assert.ok(error instanceof SheetsError);
      assert.equal(error.status, 500);
      return true;
    });
  });

  test("401 surfaces as SheetsAuthError, not as a missing tab", async () => {
    stubFetch(wordsOk(), settingsOk(), new Response("", { status: 401 }));

    await assert.rejects(ensureTabs("expired"), SheetsAuthError);
  });
});

describe("readActivityRows (ADR-0010)", () => {
  test("returns the raw rows of Activity!A2:D", async () => {
    const rows = [
      ["2026-12-05", "10", "10", "1"],
      ["2026-12-06", "10", "4"],
    ];
    const calls = stubFetch(json({ values: rows }));

    assert.deepEqual(await readActivityRows("tok"), rows);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].options.method, "GET");
    assert.equal(target(calls[0]), "sheet-1/values/Activity!A2:D");
    assert.equal(calls[0].options.headers.Authorization, "Bearer tok");
  });

  test("no rows → []", async () => {
    stubFetch(json({}));

    assert.deepEqual(await readActivityRows("tok"), []);
  });

  test("a missing Activity tab (400) → [], not an error", async () => {
    stubFetch(new Response("", { status: 400 }));

    assert.deepEqual(await readActivityRows("tok"), []);
  });

  test("other errors are thrown", async () => {
    stubFetch(new Response("", { status: 500 }));

    await assert.rejects(readActivityRows("tok"), (error) => {
      assert.ok(error instanceof SheetsError);
      assert.equal(error.status, 500);
      return true;
    });
  });

  test("401 surfaces as SheetsAuthError", async () => {
    stubFetch(new Response("", { status: 401 }));

    await assert.rejects(readActivityRows("expired"), SheetsAuthError);
  });
});

describe("appendActivityRow (ADR-0010)", () => {
  test("appends one RAW row with INSERT_ROWS and returns the row it landed on", async () => {
    const calls = stubFetch(json({ updates: { updatedRange: "Activity!A7:D7" } }));

    const row = await appendActivityRow("tok", ["2026-12-06", 10, 1, ""]);

    assert.equal(row, 7);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].options.method, "POST");
    assert.equal(target(calls[0]), "sheet-1/values/Activity!A2:D:append");
    assert.equal(calls[0].url.searchParams.get("insertDataOption"), "INSERT_ROWS");
    assert.equal(calls[0].url.searchParams.get("valueInputOption"), "RAW");
    assert.deepEqual(JSON.parse(calls[0].options.body), {
      values: [["2026-12-06", 10, 1, ""]],
    });
  });

  test("returns null when the response names no range", async () => {
    stubFetch(json({}));

    assert.equal(await appendActivityRow("tok", ["2026-12-06", 10, 1, ""]), null);
  });

  test("401 surfaces as SheetsAuthError", async () => {
    stubFetch(new Response("", { status: 401 }));

    await assert.rejects(
      appendActivityRow("expired", ["2026-12-06", 10, 1, ""]),
      SheetsAuthError,
    );
  });

  test("other errors surface as SheetsError", async () => {
    stubFetch(new Response("", { status: 503 }));

    await assert.rejects(appendActivityRow("tok", ["2026-12-06", 10, 1, ""]), (error) => {
      assert.ok(error instanceof SheetsError);
      assert.equal(error.status, 503);
      return true;
    });
  });
});

describe("updateActivityRow (ADR-0010)", () => {
  test("3 values → A{row}:C{row}, column D is not in the range", async () => {
    const calls = stubFetch(json({}));

    const result = await updateActivityRow("tok", 7, ["2026-12-06", 10, 4]);

    assert.equal(result, undefined);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].options.method, "PUT");
    assert.equal(target(calls[0]), "sheet-1/values/Activity!A7:C7");
    assert.equal(calls[0].url.searchParams.get("valueInputOption"), "RAW");
    assert.deepEqual(JSON.parse(calls[0].options.body), {
      values: [["2026-12-06", 10, 4]],
    });
  });

  test("4 values → A{row}:D{row}", async () => {
    const calls = stubFetch(json({}));

    await updateActivityRow("tok", 12, ["2026-12-06", 10, 10, 1]);

    assert.equal(calls[0].options.method, "PUT");
    assert.equal(target(calls[0]), "sheet-1/values/Activity!A12:D12");
    assert.equal(calls[0].url.searchParams.get("valueInputOption"), "RAW");
    assert.deepEqual(JSON.parse(calls[0].options.body), {
      values: [["2026-12-06", 10, 10, 1]],
    });
  });

  test("any other number of values throws before any network call", async () => {
    const calls = stubFetch();

    for (const values of [[], ["2026-12-06", 10], ["2026-12-06", 10, 4, 1, "x"], undefined, "abc"]) {
      await assert.rejects(updateActivityRow("tok", 7, values), /3 or 4 values/);
    }
    assert.equal(calls.length, 0);
  });

  test("401 surfaces as SheetsAuthError", async () => {
    stubFetch(new Response("", { status: 401 }));

    await assert.rejects(
      updateActivityRow("expired", 7, ["2026-12-06", 10, 4]),
      SheetsAuthError,
    );
  });

  test("other errors surface as SheetsError", async () => {
    stubFetch(new Response("", { status: 500 }));

    await assert.rejects(updateActivityRow("tok", 7, ["2026-12-06", 10, 4]), (error) => {
      assert.ok(error instanceof SheetsError);
      assert.equal(error.status, 500);
      return true;
    });
  });
});
