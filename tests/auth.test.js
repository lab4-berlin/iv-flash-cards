import { test } from "node:test";
import assert from "node:assert/strict";

// auth.js talks to Google's sign-in library. The test stands that library
// in, so init() creates the token client without loading a script.
let created = null;
const google = {
  accounts: {
    oauth2: {
      initTokenClient(config) {
        created = config;
        return { callback: config.callback, requestAccessToken() {} };
      },
    },
  },
};
globalThis.window = { google };
globalThis.google = google;

const { init } = await import("../site/js/auth.js");

test("the token client asks for drive.file only and does not take earlier grants", async () => {
  await init("client-id");

  assert.equal(created.client_id, "client-id");
  assert.equal(created.scope, "https://www.googleapis.com/auth/drive.file");
  assert.equal(created.include_granted_scopes, false);
});
