import { test } from "node:test";
import assert from "node:assert/strict";

import { SUPPORTED, LEARNABLE, byCode } from "../site/js/languages.js";

test("LEARNABLE is the five languages of the picker, in order, without English (#143)", () => {
  assert.deepEqual(
    LEARNABLE.map((language) => language.name),
    ["Spanish", "French", "German", "Italian", "Portuguese"],
  );
});

test("byCode still maps \"en\" to en-US for the English clips and the browser's voice", () => {
  assert.equal(byCode("en")?.ttsCode, "en-US");
});

test("SUPPORTED is the five learnable languages plus English, in order", () => {
  assert.deepEqual(SUPPORTED, [
    { code: "es", name: "Spanish", ttsCode: "es-ES" },
    { code: "fr", name: "French", ttsCode: "fr-FR" },
    { code: "de", name: "German", ttsCode: "de-DE" },
    { code: "it", name: "Italian", ttsCode: "it-IT" },
    { code: "pt", name: "Portuguese", ttsCode: "pt-PT" },
    { code: "en", name: "English", ttsCode: "en-US" },
  ]);
});

test("byCode finds a language by its code", () => {
  assert.deepEqual(byCode("de"), { code: "de", name: "German", ttsCode: "de-DE" });
});

test("byCode returns null for an unknown code", () => {
  assert.equal(byCode("xx"), null);
  assert.equal(byCode(""), null);
});
