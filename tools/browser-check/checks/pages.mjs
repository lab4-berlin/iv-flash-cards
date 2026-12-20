// Public pages and the sign-in links (issue #136, ADR-0012).
//
// about.html and privacy.html are static: they must be readable with no
// token and must not talk to Google. The sign-in screen links to both.
//
//   node checks/pages.mjs          HEADED=1 for a real Chrome window
//
// Exits non-zero when a check fails.

import { serve, launch, openApp, screen, checklist } from "../harness.mjs";

const { scenario, check, done } = checklist();

const server = await serve();
const browser = await launch();
console.log(`Chrome ${browser.version()}${process.env.HEADED === "1" ? "" : " (headless)"}, site/ served on ${server.origin}`);

/** Open one static page in a fresh context that has no token and no Google
 *  stub. Anything that is not this server is recorded and refused, so a
 *  stray request to Google fails the check and never leaves the machine. */
async function openPage(path) {
  const context = await browser.newContext();
  const outside = [];
  const errors = [];
  await context.route(
    (url) => url.origin !== server.origin,
    (route) => {
      outside.push(`${route.request().method()} ${route.request().url()}`);
      return route.abort();
    },
  );
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`console.error: ${message.text()}`);
  });
  const response = await page.goto(`${server.origin}/${path}`, { waitUntil: "load" });
  return { page, context, outside, errors, status: response?.status() ?? 0 };
}

/** Every link on the page, in order, as "text -> href". */
async function links(page) {
  const all = await page.locator("a").evaluateAll((anchors) =>
    anchors.map((a) => `${a.textContent} -> ${a.getAttribute("href")}`),
  );
  return all.join(" | ");
}

scenario("about.html, with no token");
{
  const { page, context, outside, errors, status } = await openPage("about.html");
  check("the page loads", status === 200, String(status));
  check("no request leaves the server", outside.length === 0, outside.join(" | "));
  const privacy = page.locator('a[href="privacy.html"]');
  check("it links to privacy.html", (await privacy.count()) >= 1);
  check(
    "its links are Open the app and Privacy, and nothing else (#142)",
    (await links(page)) === "Open the app -> / | Privacy -> privacy.html",
    await links(page),
  );
  check("no placeholder is left", (await page.locator(".page-placeholder").count()) === 0);
  check("no page error, no console.error", errors.length === 0, errors.join(" | "));
  await context.close();
}

scenario("privacy.html, with no token");
{
  const { page, context, outside, errors, status } = await openPage("privacy.html");
  check("the page loads", status === 200, String(status));
  check("no request leaves the server", outside.length === 0, outside.join(" | "));
  const about = page.locator('a[href="about.html"]');
  check("it links to about.html", (await about.count()) >= 1);
  check(
    "its links are the contact address as mailto and About, and nothing else (#142)",
    (await links(page)) ===
      "iv-flash-cards@lab4.berlin -> mailto:iv-flash-cards@lab4.berlin | About -> about.html",
    await links(page),
  );
  check("no placeholder is left", (await page.locator(".page-placeholder").count()) === 0);
  check("no page error, no console.error", errors.length === 0, errors.join(" | "));
  await context.close();
}

scenario("The sign-in screen");
{
  const { page, context, errors } = await openApp(browser, {
    origin: server.origin,
    refuseToken: true,
  });
  check("the app is on the sign-in screen", (await screen(page)) === "signin", await screen(page));
  const about = page.locator('#state-signin a[href="about.html"]');
  const privacy = page.locator('#state-signin a[href="privacy.html"]');
  check(
    'About is shown under the button',
    (await about.count()) === 1 && (await about.textContent()) === "About" && (await about.isVisible()),
    await about.textContent(),
  );
  check(
    'Privacy is shown under the button',
    (await privacy.count()) === 1 && (await privacy.textContent()) === "Privacy" && (await privacy.isVisible()),
    await privacy.textContent(),
  );
  check("no page error, no console.error", errors.length === 0, errors.join(" | "));
  await context.close();
}

await browser.close();
await server.close();
done();
