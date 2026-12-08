const fs = require("node:fs");
const path = require("node:path");

const publicDir = path.join(__dirname, "..", "public");
const landing = fs.readFileSync(path.join(publicDir, "index.html"), "utf8");
const app = fs.readFileSync(path.join(publicDir, "app.js"), "utf8");
const style = fs.readFileSync(path.join(publicDir, "style.css"), "utf8");
const privacy = fs.readFileSync(path.join(publicDir, "privacy.html"), "utf8");

function requireText(name, document, pattern) {
  if (!pattern.test(document)) throw new Error(`Missing ${name}`);
  process.stdout.write(`${name}: present\n`);
}

function forbidText(name, document, pattern) {
  if (pattern.test(document)) throw new Error(`Unexpected ${name}`);
  process.stdout.write(`${name}: absent\n`);
}

requireText("dependency-free landing controls", landing, /app\.js/);
requireText("Android release panel", landing, /id="android-releases"[^>]*role="tabpanel"/);
requireText("iOS release panel", landing, /id="ios-releases"[^>]*role="tabpanel"/);
// TASK-293. These two lines used to REQUIRE the internal-testing copy, which is how a claim that
// was false for over a month survived a green test suite: the guard pinned the defect instead of
// the invariant. Both apps are in production on both stores, so the assertion is now inverted.
forbidText("internal-testing claim", landing, /internal test/i);
forbidText("not-yet-available release badge", landing, /status-label status-coming/);
// Sliced, not spanned. A lazy [\s\S]*? from id="android-releases" runs straight through the
// Android block into the iOS panel's identical badge, so the assertion passed even with the
// Android badge deleted — the same "guard pins the wrong thing" failure this file just had.
const androidPanel = landing.slice(
  landing.indexOf('id="android-releases"'),
  landing.indexOf('id="ios-releases"'),
);
if (androidPanel.length < 100) throw new Error("Could not isolate the Android release panel");
requireText("Android live-in-production badge", androidPanel, /<span class="status-label status-live">Live in Production<\/span>/);
requireText("Google Play store icon", landing, /assets\/store\/google-play-48\.png/);
requireText("App Store icon", landing, /assets\/store\/app-store-48\.png/);
requireText("clickable App Store handoff", landing, /<a[^>]*href="https:\/\/apps\.apple\.com\/app\/id6800161248"[^>]*data-download-platform="ios"/);
// Version numbers in the release panels are what went stale. The panels now carry no version at
// all — the history under each tab is generated from the published releases — so the page cannot
// outrun the store by construction rather than by anyone remembering to edit a string.
forbidText("hardcoded store version in a release panel", landing, /<h3>(?:Google Play|Apple App Store)[^<]*\(v\d/);
forbidText("stale New in 1.9.3 badges", landing, /New in 1\.9\.3/i);
requireText("desktop QR handoff card", landing, /id="desktopQrCard"[\s\S]*https:\/\/trackme\.shvms\.in\/get\?utm_source=landing&amp;utm_medium=desktop_qr&amp;utm_campaign=homepage[\s\S]*id="desktopQrManualInput"/);
requireText("landing CTA keepalive telemetry", landing, /keepalive:\s*true[\s\S]*cta_location/);
requireText("milestone trust poster band", landing, /id="milestone"[\s\S]*1,000\+[\s\S]*200\+[\s\S]*Material 3[\s\S]*Liquid Glass/);
if (!fs.existsSync(path.join(publicDir, "assets", "milestone-road-bg.webp"))) {
  throw new Error("Missing milestone poster background asset: assets/milestone-road-bg.webp");
}
process.stdout.write("milestone poster road background asset: present\n");
requireText("pinned Android 1.8.6 release", app, /tag_name: 'v1\.8\.6'/);
requireText("pinned iOS 1.8.6 release", app, /'track-me-ios': \[[\s\S]*tag_name: 'v1\.8\.6'/);
// The page has claimed an unreleased build as live before, and copy that outruns the store is the
// exact failure this check exists to catch. Kept as a version-agnostic shape check so it cannot
// itself go stale.
forbidText("unsubmitted iOS availability claim in fallback", app, /'track-me-ios': \[[\s\S]*tag_name: 'v1\.8\.7'/);
forbidText("version-pinned availability claim in prose", landing, /(?:version|v)\s*\d+\.\d+\.\d+[^<]{0,40}(?:available|live|in TestFlight)/i);
// TASK-293. SOS was retired in 1.6.4/1.6.5, and TASK-309 removed the last of its code in 1.8.7.
// Marketing a deleted feature is how an install becomes a disappointed uninstall.
forbidText("retired SOS marketing", landing, /\bSOS\b|emergency|rescue/i);
forbidText("legacy showcase JPEGs", landing, /assets\/showcase\/(live-share|post-ride-reveal|weekly-recap)\.jpg/i);
// Pinning two filenames here made a rename look like a regression while a genuinely broken
// <img> would still have passed. The invariant is: the page shows several 1.8.7 showcase
// images, and every one it references actually exists. Same lesson as the two comments above.
const showcaseRefs = [...new Set(
  [...landing.matchAll(/assets\/showcase\/([a-z0-9-]+\.(?:png|webp))/g)].map((m) => m[1]),
)];
if (showcaseRefs.length < 4) {
  throw new Error(`Expected at least 4 showcase assets, found ${showcaseRefs.length}`);
}
for (const name of showcaseRefs) {
  const asset = path.join(publicDir, "assets", "showcase", name);
  if (!fs.existsSync(asset)) {
    throw new Error(`Showcase asset referenced but missing on disk: ${name}`);
  }
}
process.stdout.write(`1.8.7 showcase assets: ${showcaseRefs.length} referenced, all on disk\n`);
requireText("share/export showcase", landing, /assets\/showcase\/share-[a-z]+\.(?:png|webp)/);
forbidText("CSS merge-conflict markers", style, /^(<<<<<<<|=======|>>>>>>>)/m);
requireText("pinned release de-duplication", app, /normalizeReleaseTag/);
requireText("accessible release tab switching", app, /setupReleaseTabs[\s\S]*ArrowLeft[\s\S]*ArrowRight/);
requireText("scrollable release archive", landing, /class="release-history"/);
// The pinned fallback used to be prepended unconditionally, so a stale constant put an OLD release
// at index 0 — the row that renders expanded. Sorting by date means a stale pin can only ever be
// missing, never misleading, and this pins that behaviour so it cannot regress.
requireText("releases ordered by date, not by source", app, /sort\(\(a, b\) => new Date\(b\.published_at\) - new Date\(a\.published_at\)\)/);
// TASK-305: the replay video burns https://trackme.shvms.in/r/<id> into every frame. That URL
// had no rewrite and no Android app-link, so it 404'd — a share artifact carrying a dead link is
// worse than one carrying none, and every video already shared has it. The route must exist, and
// the landing page must recognise an arrival on it rather than filing it under "direct".
const vercel = fs.readFileSync(path.join(__dirname, "..", "vercel.json"), "utf8");
requireText("replay deep-link route", vercel, /"source":\s*"\/r\/:path\*"/);
requireText("shared-artifact attribution", landing, /shared_artifact/);

requireText("privacy data inventory", privacy, /id="data-we-handle"/);
requireText("privacy service providers", privacy, /Firebase[\s\S]*PostHog/);
requireText("privacy retention and deletion", privacy, /id="retention-deletion"/);
requireText("privacy covers Android and iOS apps", privacy, /Android application[\s\S]*iOS application/);
// TASK-309. The policy used to carry an "Emergency information (retired)" card explaining a
// feature the app had already deleted. Once the code was gone too, that card was the only place
// left where a reader could learn TrackMe ever had an SOS button — a privacy policy is a statement
// about what the app does with data now, not a changelog. The assertion is therefore inverted: the
// word must not come back, in either direction. A *positive* claim about SOS would be false, and a
// *retirement notice* keeps a dead feature alive in the one document people read most carefully.
forbidText("any SOS or emergency claim", privacy, /\bSOS\b|emergenc/i);
// Kept, and deliberately not phrased in terms of SOS: this is a standing capability statement
// ("we cannot text on your behalf"), which is worth more to a reader than the history of why.
requireText("no Android SMS permission claim", privacy, /does not request the Android SMS permission/);

// TASK-305, reopened 2026-09-08. The /r/:path* rewrite serves index.html from a nested path, and
// index.html referenced its assets relatively ("style.css", "app.js"). A browser at /r/1 resolves
// those against /r/, and the same catch-all rewrite answers /r/style.css with index.html — so the
// asset arrived as 200 text/html, the browser refused it on MIME grounds, and every shared link
// rendered unstyled with no JavaScript at all.
//
// The lost JavaScript is app.js, which is where shared_artifact attribution lives — so the failure
// silently disabled the exact measurement this route was built to provide, while a status check
// still read 200. That is why this is asserted structurally and not by fetching the URL: under a
// catch-all rewrite, 200 proves nothing.
//
// index.html is the only page served from more than one URL depth, so it is the only one where a
// relative reference is a latent bug rather than a style choice.
const relativeRefs = [...landing.matchAll(/\b(?:href|src)="([^"]+)"/g)]
  .map((m) => m[1])
  .filter((value) => !/^(https?:|\/\/|#|mailto:|data:|\/)/.test(value));
if (relativeRefs.length > 0) {
  console.error(
    `FAIL: index.html must reference assets absolutely — it is served at /r/<id> as well as /, ` +
      `and a relative path there resolves to the rewrite and returns HTML. Found: ` +
      `${[...new Set(relativeRefs)].join(", ")}`,
  );
  process.exitCode = 1;
} else {
  console.log("  ✓ every index.html asset reference is absolute");
}

// Keep the structured FAQ and raster link previews aligned with the public pages.
const assert = require("node:assert/strict");
const structuredData = landing.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
assert.ok(structuredData, "landing JSON-LD");
const graph = JSON.parse(structuredData[1])["@graph"];
const software = graph.find((item) => Array.isArray(item["@type"]) && item["@type"].includes("SoftwareApplication"));
assert.equal(software.offers.price, 0);
assert.deepEqual(software.sameAs, [
  "https://play.google.com/store/apps/details?id=in.shvms.trackme",
  "https://apps.apple.com/app/id6800161248",
]);
assert.equal(graph.filter((item) => ["Organization", "WebSite"].includes(item["@type"])).length, 2);
// Keep JSON-LD softwareVersion aligned with the top pinned public releases and App Store fallback in app.js.
assert.equal(typeof software.softwareVersion, "string", "softwareVersion must be a string");
assert.match(software.softwareVersion, /^\d+\.\d+\.\d+$/, "softwareVersion must be semver");
const androidTopPin = app.match(/'track-me-android':\s*\[\s*\{\s*tag_name:\s*'v(\d+\.\d+\.\d+)'/);
const iosTopPin = app.match(/'track-me-ios':\s*\[\s*\{\s*tag_name:\s*'v(\d+\.\d+\.\d+)'/);
const iosFallbackVer = app.match(/The latest App Store release is v(\d+\.\d+\.\d+)\./);
assert.ok(androidTopPin, "top pinned Android release tag");
assert.ok(iosTopPin, "top pinned iOS release tag");
assert.ok(iosFallbackVer, "iOS fallback version string");
assert.equal(androidTopPin[1], software.softwareVersion, "Android pinned top release matches JSON-LD softwareVersion");
assert.equal(iosTopPin[1], software.softwareVersion, "iOS pinned top release matches JSON-LD softwareVersion");
assert.equal(iosFallbackVer[1], software.softwareVersion, "iOS fallback text matches JSON-LD softwareVersion");
if (software.softwareVersion === "1.9.4") {
  const releasesSection = landing.match(/<section id="releases"[\s\S]*?<\/section>/);
  assert.ok(releasesSection, "releases section");
  forbidText("unreleased 1.9.5 activity-mode claim in store panels", releasesSection[0], /1-tap activity modes/i);
  forbidText("unreleased 1.9.5 pinned tag in app.js", app, /tag_name:\s*'v1\.9\.5'/);
}
const decode = { amp: "&", mdash: "—", rsquo: "’", rarr: "→" };
const visibleText = (markup) => markup.replace(/<[^>]*>/g, "").replace(/&([a-z]+);/g, (entity, key) => decode[key] ?? entity);
const faq = graph.find((item) => item["@type"] === "FAQPage").mainEntity;
const support = landing.match(/<section id="support"[\s\S]*?<\/section>/)[0];
const visibleFaq = [...support.matchAll(/<details><summary>(.*?)<\/summary><p>(.*?)<\/p><\/details>/g)];
assert.equal(visibleFaq.length, 7);
assert.deepEqual(
  faq.map((question) => [question.name, question.acceptedAnswer.text]),
  visibleFaq.map(([, question, answer]) => [visibleText(question), visibleText(answer)]),
);

const socialCard = fs.readFileSync(path.join(publicDir, "assets/trackme-social-card.png"));
assert.deepEqual(socialCard.subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
assert.equal(socialCard.readUInt32BE(16), 1200);
assert.equal(socialCard.readUInt32BE(20), 630);
for (const page of ["index", "tracker", "get", "privacy", "blogs", "blog/group-ride-architecture"]) {
  const html = fs.readFileSync(path.join(publicDir, page + ".html"), "utf8");
  requireText(page + " Open Graph image", html, /property="og:image"[^>]*content="https:\/\/trackme\.shvms\.in\/assets\/trackme-social-card\.png"/);
  requireText(page + " Twitter image", html, /name="twitter:image"[^>]*content="https:\/\/trackme\.shvms\.in\/assets\/trackme-social-card\.png"/);
}
const tracker = fs.readFileSync(path.join(publicDir, "tracker.html"), "utf8");
const robots = fs.readFileSync(path.join(publicDir, "robots.txt"), "utf8");
const sitemap = fs.readFileSync(path.join(publicDir, "sitemap.xml"), "utf8");
requireText("live viewer noindex", tracker, /<meta name="robots" content="noindex, nofollow">/);
forbidText("stale live viewer license claim", tracker, /open-source/i);
forbidText("live viewer crawler block", robots, /^Disallow:\s*\/live(?:\/|$)/m);
assert.deepEqual(
  [...sitemap.matchAll(/<loc>https:\/\/trackme\.shvms\.in([^<]+)<\/loc>\s*<lastmod>\d{4}-\d{2}-\d{2}<\/lastmod>/g)].map(([, url]) => url),
  ["/", "/get", "/blogs", "/blogs/group-ride-architecture", "/privacy.html"],
);
