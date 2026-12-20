// The curated language list (ADR-0008, design/onboarding.md) — the single
// source for the onboarding picker, the sheet's `language` column F, and
// TTS language codes (pure module, no DOM/fetch).

/**
 * Every language the app can speak and name: the five learnable ones of
 * design/onboarding.md, in picker order, plus English. `code` is what the
 * `Settings` tab's `learning_language` and column `F` store; `ttsCode` feeds
 * `speechConfig.languageCode` and the Web Speech voice pick.
 *
 * English stays here because translations are always English: the English
 * clips are synthesized with "en" and the browser's voice looks it up, and
 * a sheet that was set to "en" before #143 still loads.
 */
export const SUPPORTED = [
  { code: "es", name: "Spanish", ttsCode: "es-ES" },
  { code: "fr", name: "French", ttsCode: "fr-FR" },
  { code: "de", name: "German", ttsCode: "de-DE" },
  { code: "it", name: "Italian", ttsCode: "it-IT" },
  { code: "pt", name: "Portuguese", ttsCode: "pt-PT" },
  { code: "en", name: "English", ttsCode: "en-US" },
];

/**
 * The languages a learner can pick in onboarding: the five of
 * design/onboarding.md, in picker order. Not English — translations are
 * always English (#143).
 */
export const LEARNABLE = SUPPORTED.filter((language) => language.code !== "en");

/**
 * Look a language up by its code.
 * @param {string} code e.g. "es"
 * @returns {{code: string, name: string, ttsCode: string}|null} the entry,
 *   or null for an unknown code
 */
export function byCode(code) {
  return SUPPORTED.find((language) => language.code === code) ?? null;
}
