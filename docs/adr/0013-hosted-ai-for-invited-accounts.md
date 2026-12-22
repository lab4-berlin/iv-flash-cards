# ADR-0013: Hosted AI for invited accounts, behind a small function of ours

**Status:** Accepted
**Date:** 2026-12-22
**Deciders:** Ilya (product owner), Maya (architect)
**Related issues:** #62 (onboarding), #64 (key setup), #137 (owner checklist)
**Changes:** ADR-0001 ("no server"), ADR-0004 (the own key is no longer
the only way), ADR-0012 (the scopes and the privacy facts)

## Context

Import and "Generate missing audio" need a Gemini key that the user creates
in Google AI Studio and pastes into the app once per device (ADR-0004).
For an inexperienced user this is the hardest step of the whole app. The
owner wants the people he invites, friends and family at first, to sign in
with Google and have everything work. He pays for their AI use from his
own Google Cloud project.

Two things decide the shape of the solution:

- **A key in the page is public.** A GitHub secret keeps a value out of
  the repository, not out of the page: the deploy job would write the key
  into `config.js`, as it does with the OAuth client ID, and every visitor
  could read it. A referrer restriction does not protect it: a script
  outside a browser sends whatever referrer it likes. ADR-0004 left the
  key with the user for this reason. With billing attached, a key in the
  page is the owner's money in the open.
- **The app is published** (ADR-0012). Any Google account can sign in.
  "Signed in" therefore says nothing about who may spend the owner's
  money.

So the key has to be somewhere the page cannot read, and something has to
know who is invited.

What the AI is used for (code): per imported word one text request
(translation, example phrase, translation of the phrase) and four speech
requests. The backfill sends what is missing. Nothing else.

## Decision

The product owner decided points 1, 2 and 6 on 22 Dec 2026. In the
review of this record on the same day he confirmed points 3, 5 and 7,
and changed point 4: an invited person chooses between the app's AI and
their own key.

### 1. A small function in the owner's Google Cloud project

One Cloud Run service in the project that already holds the OAuth client.
It holds the Gemini key and offers four operations. The page never sees
the key.

| Request | Body | Answer |
|---|---|---|
| `GET /access` | none | `{ "hosted": true }` or `{ "hosted": false }` |
| `POST /enrich` | `{ word, vocabulary, language }` | `{ translation, phraseEs, phraseEn }` |
| `POST /translate` | `{ phrase, language }` | `{ phraseEn }` |
| `POST /speak` | `{ text, language, voice }` | the clip, `audio/wav`, 24 kHz, 16 bit, mono |

- **No free prompt.** The function builds the prompt itself and fixes the
  models. It cannot be used as a general Gemini for other purposes.
- **Limits on what it accepts:** a word of at most 100 characters, a
  phrase or a text of at most 500, a vocabulary of at most 300 entries, a
  language from `languages.js`, a voice from `voices.js`, a body of at
  most 64 KB. Anything else is `400`.
- **Errors:** `401` for a missing, expired or foreign token, `403` for an
  account that is not invited, `429` when Google's rate limit is reached,
  `502` for any other failure on Google's side. A used-up month is
  reported on its own, see point 5.
- **One source for the prompts.** The function is Node 22 with no
  dependency. It imports `gemini.js`, `tts.js`, `languages.js` and
  `voices.js` from `site/js/`, the same files the page loads. These
  modules are pure or use only `fetch`, which Node has. There is no
  second copy of a prompt or a parser.
- **Browser access:** the function answers CORS requests from
  `https://flash-cards.lab4.berlin` and `http://localhost:8000`. This is
  not the protection; point 2 is.
- **It keeps nothing.** No database, no file. It writes no request body,
  no word and no email address to its log.

### 2. Who may call it: a list of email addresses

The owner keeps a list of invited email addresses. It lives next to the
key in the project's Secret Manager, not in the repository and not in
GitHub. Inviting somebody is adding their address and starting a new
revision of the service.

For every request the function asks Google who the caller is
(`https://oauth2.googleapis.com/tokeninfo`) and goes on only if all of
this holds:

- `aud` is the app's OAuth client ID. A token that another app obtained
  for the same person is refused.
- The token carries no scope besides `openid` and the email address. A
  token that could open Drive is refused, see point 3.
- `email_verified` is true and `email`, in lower case, is on the list.

It remembers the answer for a token in memory until the token expires,
so a word does not cost five lookups.

(From Google's documentation, read on 22 Dec 2026: the fields of
`tokeninfo` for an access token. Google describes the endpoint as
"for diagnostic purposes". Not tried.)

### 3. The function never receives the Drive token

The sign-in of the app asks for `drive.file`, `openid` and `email`, in one
consent screen. The page then holds two tokens:

- the **Drive token**, as today. It goes to the Sheets and Drive APIs and
  nowhere else.
- an **identity token**: a second access token requested for `openid
  email` only, with `include_granted_scopes: false`, without a prompt. It
  goes to the function and nowhere else. The most anybody can do with it
  is read the email address.

Both are kept in the page's memory only. `auth.js` already allows one
silent request at a time (#119); the identity request joins that queue.

`openid` and `email` are non-sensitive. The app stays free of Google's
full verification, and the three hurdles of ADR-0012 do not come back.

(From Google's documentation: a token requested with
`include_granted_scopes: false` covers only the scopes of that request,
and a scope that was granted before needs no new prompt. Not tried. The
first task tries it with a real account. If it does not hold, this point
is decided again: the choices are Google's ID token from "Sign in with
Google", which costs a second Google screen, or sending the Drive token,
which the privacy page would have to say.)

### 4. Which way a request goes

Decided in one pure module from three facts: what `/access` said,
whether a key is stored on the device, and what an invited person chose.

| `/access` | Own key on the device | Choice | AI requests go |
|---|---|---|---|
| invited | no | any | to the function |
| invited | yes | "the app's AI" | to the function |
| invited | yes | "my own key", or none made | to Google directly, with the own key |
| not invited | yes | none offered | to Google directly, with the own key (ADR-0004, unchanged) |
| not invited | no | none offered | nowhere: the key offer, as today |
| no answer | yes | none offered | to Google directly, with the own key |
| no answer | no | none offered | nowhere; asked again when Import or Listen is opened |

- **An invited person has the choice** between the app's AI and their own
  key. A person who is not invited has none. (Product owner, 22 Dec
  2026.) The two names are working names; the words on the screen are a
  design task.
- **Without a key on the device the app's AI is used.** An invited
  person meets no key offer in onboarding and no blocked state on Import
  or Listen.
- **Nothing changes for a person until they choose.** Somebody who had a
  key on the device before they were invited goes on with it. Their words
  do not start to pass through our server without an action of theirs.
- **Where the choice is made:** on Import, where "Change key" is today.
  Choosing "my own key" without a key opens the key guide of #64.
  Removing the key brings the app's AI back.
- **Where the choice is kept:** on the device, in `localStorage`, like
  the key it belongs to. Another device starts without a key and
  therefore with the app's AI.
- **No switch by itself.** When the function refuses, the words fail. The
  app does not fall back to the own key on its own; the person can switch
  by hand, and an import can be retried.
- The page asks `/access` once after sign-in, next to the discovery of
  the sheet. Home does not wait for it. Onboarding, Import and Listen
  wait for it, at most five seconds.
- A person who is not invited sees exactly what everybody sees today.
- Every place that asks "is there a key?" asks "is AI available?"
  instead: `nextStep` in `onboardflow.js`, the import sub-screen, the
  empty state of Listen.
- The hosted client throws the error classes of `gemini.js` and `tts.js`
  (`RateLimitError` for `429`). `importer.js` does not change.
- The address of the function is in `config.js` (`AI_URL`), written by
  the deploy job like the client ID. It is not a secret.

### 5. What limits the bill

Three limits, all set by the owner in Google's consoles, none in code:

- **A spend cap** on the Gemini API of the project: a monthly amount,
  after which Google pauses the API for the rest of the month. Google
  says it acts with a delay of about ten minutes.
- **A lower requests-per-day quota** for the two models, so that one bad
  day cannot use up the month.
- **At most two instances** of the service.

There is no limit per person. The function keeps no state, so it cannot
count. The product owner accepted this on 22 Dec 2026: one invited person
can use up the day or the month for the others. A counter per person
would need a database and is left out until it is needed.

**When the month is used up, the app's AI refuses everybody until the
next month, the owner included.** Nobody is let through, and nothing in
the code lifts the cap. The owner can raise or lift it in the console.

- A person's own key belongs to their own Google project and their own
  bill. The cap does not touch it, so an invited person with a key can
  switch to it (point 4).
- A key from the owner's project is the same bill. Google counts the use
  of all keys of a project toward the project's spend cap and pauses
  them together. Once billing is attached to the project, a key the
  owner pasted into the app from that project is a paid key.
- The function has to say "used up" differently from "too fast", so that
  the page does not retry and can tell the person. What Google answers
  while the API is paused was not found in its documentation. The
  deployment task reads it once, with a cap of a small amount, and fixes
  the status code of the function then.

The server key is a new key, restricted to the Generative Language API.
It has no referrer restriction: the caller is a server. It is never the
key a person pasted into the app.

(From Google's documentation, read on 22 Dec 2026: spend cap budgets
cover the Gemini API per project and month; the keys of a project share
the project's cap; the per-day quotas of
`generativelanguage.googleapis.com` can be lowered. Not tried.)

### 6. The own key stays, for Google only

The path of ADR-0004 stays, unchanged: as the only way for people who
are not invited, and as a choice for people who are (point 4). A choice
of other AI providers was looked at and
dropped: the path needs text and speech from the browser with one key,
and on 22 Dec 2026 only Google offers both.

### 7. Models, and a smaller word list

Prices of the paid tier per million tokens, from Google's price list on
22 Dec 2026. Several double on 1 Jan 2027:

| Model | Until 31 Dec 2026 | From 1 Jan 2027 |
|---|---|---|
| `gemini-3.8-flash` (text today) | $0.75 in, $3.75 out | $1.50 in, $7.50 out |
| `gemini-3.5-flash-lite` | $0.30 in, $2.50 out | no change listed |
| `gemini-3.8-flash-tts` (speech today) | $9 audio out | $18 audio out |
| `gemini-3.8-flash-lite-tts` | $6 audio out | $12 audio out |

- **Text moves to `gemini-3.5-flash-lite`**, for both paths, because both
  use the same module. Google lists it for translation, and it is free on
  a free key too. Before the switch, 20 words in two languages are
  enriched with both models and the owner compares the results.
- **Speech stays on `gemini-3.8-flash-tts`** until the owner has compared
  both models by ear. Pronunciation is the product. The switch is one
  constant.
- **At most 300 words of the vocabulary go into a request**, chosen at
  random per import, on both paths. Today the whole list is sent with
  every new word, so the cost of a word grows with the vocabulary. The
  function enforces the same number. This is not a limit on an import:
  any number of words can be imported at once. A phrase may use fewer
  known words than it could with the whole list; this was not measured.

An estimate at the prices of January, not measured: 8 seconds of audio
per word (200 audio tokens) and a prompt of about 1,050 tokens give about
$0.004 per imported word, $4 per 1,000 words. $3.60 of that is speech.

### 8. Deployment

- The function lives in `server/`, its tests in `tests/server/`, run by
  the existing `node --test` step.
- The container is built from the repository root, so that it contains
  `server/` and the four modules of point 1.
- A second deploy job in the CI workflow deploys it on a push to `main`,
  after the tests. It signs in to Google Cloud with Workload Identity
  Federation. No Google credential is stored in GitHub.
- The service runs in `europe-west1` under its own service account, which
  may read the two secrets and nothing else. It is open to the internet;
  point 2 is the check.
- The browser checks (ADR-0011) get a stub of the function: invited, not
  invited, no answer.

### 9. What the privacy page has to say

ADR-0012 stays the rule: the page says what is true, and it changes in
the same pull request as the code that makes a sentence untrue. That is
the pull request of the page's client change, not this one.

Sentences of today's page that become untrue:

- "There is no server of ours and no database." There is a server of
  ours. There is still no database.
- "The app never asks for your name or your email address." It asks for
  the email address. It still does not ask for the name.
- "The maker of the app cannot see them." True for the progress, the
  clips and the files. Not for the words of an invited person who uses
  the app's AI, on their way to it.
- "The app asks for one permission."
- "Nothing of the Gemini requests: they belong to your own key."

What the page has to say in addition. Each item names its source, as in
ADR-0012; "decided" means this ADR, not yet code:

- **Sign-in:** the app asks Google for the email address. It uses it for
  one thing: to ask the maker's server whether the account is invited.
  The address goes there inside a short-lived Google token, for every
  person who signs in, invited or not. The server compares it with the
  list and keeps nothing of it. (decided)
- **The list:** the maker keeps a list of the email addresses of the
  people he invited, in his Google Cloud project. An address stays until
  he removes it. (decided)
- **The choice:** an invited person can use the app's AI or their own
  key. With no key on the device it is the app's AI. With a key it is the
  key, until the person chooses the app's AI. (decided)
- **For an invited person who uses the app's AI,** what went to Google's
  Gemini API under the own key goes to the maker's server instead: the
  word, the name of the language, up to 300 words of the vocabulary, the
  texts to be spoken.
  The server adds the maker's key and passes them on to Google. It stores
  none of it and writes none of it to a log. (decided)
- **What Google does with these requests:** they are requests of the
  paid tier. Google says it does not use them to improve its products,
  keeps them for a limited time to detect abuse, and may process them in
  any country where it has facilities. (docs)
- **The server's request log:** Google Cloud records each request to the
  server: time, address of the function, status, size, duration, IP
  address and browser name. Not the body and not the token. How long it
  is kept is a setting of the project. (Written from what is known of
  Cloud Run, not read on 22 Dec 2026. The fields and the retention have
  to be looked at in the console of the deployed service before the page
  says them.)
- **What the maker can see:** for the people who use the app's AI, how
  many AI requests the server got and how many tokens Google counted, not
  per person. He could change the server to read the words. The code that
  runs is the code in the repository. (decided, docs)
- **On the device:** one more entry in `localStorage`, the choice of an
  invited person, from the moment it is made. An invited person who uses
  the app's AI needs no Gemini key there. (decided)
- **For a person who is not invited, and for an invited person who uses
  their own key,** everything about the own key stays as the page says
  today.
- The host of the function joins the list of hosts the code names.

### 10. The order of the rollout

1. In the Google console the owner adds `openid` and the email address
   to the scopes of the app. #137 asks Google for brand verification.
   Google says it verifies again when the configuration of the consent
   screen changes after a verified one; whether two more non-sensitive
   scopes count as such a change is not known. So this step comes before
   that request or together with it.
2. The try-out of point 3 with a real account.
3. The function, its tests and its deployment. It is live and nobody
   calls it. The owner sets the key, the list and the limits of point 5.
4. The client change, with the privacy page, About and the README.
5. One pass by a person with a real account (ADR-0011), three times:
   invited with the app's AI, invited with an own key, and not invited.
6. Only then the owner tells the invited people.

## Consequences

- An invited person signs in, picks a language and imports words. They
  need no key, and meet one only if they look for the choice.
- The app has a server. Somebody has to deploy it, watch its bill and
  keep the list. When it is down or a cap is reached, Import and
  "Generate missing audio" fail for the people who use the app's AI,
  until they switch to an own key. Reviewing, the daily challenge and
  Listen with stored clips go on.
- Invited people without a key depend on the owner. When he stops
  paying, they are back at the key offer.
- Import has one more thing on it, the choice, and the app one more
  state to keep per device.
- Everybody is asked for one more permission, the email address. People
  who use the app today are asked to agree once more at their next
  sign-in.
- The email address of a person who is not invited also reaches the
  server, once per visit, to be compared and dropped. There is no way to
  check a list that the page must not contain without sending the
  address.
- The page talks to one more host. The two paths are two things to test
  for every change to Import.
- The maker now handles personal data of other people: a list of email
  addresses, and words on their way through. Whether the privacy page
  then needs more than the facts of point 9 (a legal basis, the rights of
  the person) is a legal question that this ADR does not answer.
- For people outside the EEA, Switzerland and the UK who use the app's
  AI, the privacy gets better in one respect: on a free key Google uses
  the requests to improve its products, on the paid tier it does not.
- Google's terms allow only the paid tier for an app offered to people in
  the EEA, Switzerland or the UK. The hosted path is the paid tier.

## Alternatives considered

- **The key in the page, behind a GitHub secret and a referrer
  restriction.** See Context. Rejected.
- **Firebase AI Logic**, Google's own proxy for calls from a page, with
  no server code of ours. It checks that a request comes from the real
  page (App Check with reCAPTCHA), not who the person is. No list of
  invited people was found in its documentation, its limit per person is
  one number for everybody, and the prompt comes from the page. It also
  brings the Firebase SDK and reCAPTCHA into the page. Rejected.
- **A Cloudflare Worker.** It would do the same as the function. It adds
  a second company that the words pass through. Rejected.
- **Gemini with the user's own Google sign-in instead of a key.**
  Google's guide for it asks for the scopes `cloud-platform` and
  `generative-language.retriever` and says that sign-in then shows
  "Google hasn't verified this app". The warning screen of ADR-0012
  would come back. Rejected.
- **Anyone who signs in, with a cap for everybody together.** No email
  address would be needed. Any stranger could use up the day for the
  invited people. Rejected by the product owner.
- **An invite code instead of the email address.** No address would be
  read, but the person has something to paste again, and a code can be
  passed on. Rejected by the product owner.
- **An invited account always uses the function,** even with a key on
  the device. One rule less and no choice to design. Rejected by the
  product owner: whoever wants their own key can use it.
- **Remove the own key.** One path and a shorter privacy page, but a
  person who is not invited would lose the AI features they have today.
  Rejected by the product owner.
- **A choice of AI providers for the own key.** See point 6.
