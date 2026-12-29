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
requireText("New Year 2027 seasonal theme hook", landing, /data-theme="ny2027"/);
requireText("automatic 16 Jan 2027 evergreen cutoff", landing, /new Date\(2027,\s*0,\s*16/);
forbidText("hardcoded My 2026 copy", landing, /My 2026/i);
forbidText("obsolete recap-year toggle markup", landing, /recap-year-(?:2026|evergreen)|data-recap-2026/);
requireText("legacy emergency purge in app.js", app, /emergency_config[\s\S]*emergency_logs/);
forbidText("internal-testing claim", landing, /internal test/i);
forbidText("not-yet-available release badge", landing, /status-label status-coming/);
forbidText("removed milestone band", landing, /id="milestone"/);
forbidText("removed pulse band", landing, /id="pulse"/);
forbidText("removed waitlist band", landing, /id="waitlist"/);
forbidText("removed releases wall", landing, /id="releases"/);
forbidText("removed pinnedReleases fallback", app, /pinnedReleases/);
forbidText("unverified download counts or ratings", landing, /(?:1,000\+|200\+|aggregateRating)/i);
forbidText("softwareVersion pin in landing HTML", landing, /"softwareVersion"/);
forbidText("Free/paywall claims in landing HTML", landing, /\b(?:100%\s*free|0\s*paywalls|no\s*subscriptions|free\s*offline\s*gps)\b/i);
requireText("Google Play store icon", landing, /assets\/store\/google-play-48\.png/);
requireText("App Store icon", landing, /assets\/store\/app-store-48\.png/);
requireText("clickable Play Store handoff", landing, /<a[^>]*href="https:\/\/play\.google\.com\/store\/apps\/details\?id=in\.shvms\.trackme"[^>]*data-download-platform="android"/);
requireText("clickable App Store handoff", landing, /<a[^>]*href="https:\/\/apps\.apple\.com\/app\/id6800161248"[^>]*data-download-platform="ios"/);
requireText("compact Get the app CTA card", landing, /id="get-app"/);
requireText("Phase 2 2027 Home & year recap hero copy", landing, /2027 World Home[\s\S]*year recap video[\s\S]*year recap videos/);
requireText("Phase 2 Live ride watch-or-join copy", landing, /watch or join/i);
forbidText("stale New in 1.9.3 badges", landing, /New in 1\.9\.3/i);
requireText("desktop QR handoff card", landing, /id="desktopQrCard"[\s\S]*https:\/\/trackme\.shvms\.in\/get\?utm_source=landing&amp;utm_medium=desktop_qr&amp;utm_campaign=homepage[\s\S]*id="desktopQrManualInput"/);
requireText("landing CTA keepalive telemetry", landing, /keepalive:\s*true[\s\S]*cta_location/);
forbidText("version-pinned availability claim in prose", landing, /(?:version|v)\s*\d+\.\d+\.\d+[^<]{0,40}(?:available|live|in TestFlight)/i);
forbidText("retired SOS marketing", landing, /\bSOS\b|emergency|rescue/i);
forbidText("legacy showcase JPEGs", landing, /assets\/showcase\/(live-share|post-ride-reveal|weekly-recap)\.jpg/i);

const showcaseRefs = [...new Set(
  [...landing.matchAll(/assets\/showcase\/([a-z0-9-]+\.(?:png|webp))/g)].map((m) => m[1]),
)];
if (showcaseRefs.length < 3) {
  throw new Error(`Expected at least 3 showcase assets, found ${showcaseRefs.length}`);
}
for (const name of showcaseRefs) {
  const asset = path.join(publicDir, "assets", "showcase", name);
  if (!fs.existsSync(asset)) {
    throw new Error(`Showcase asset referenced but missing on disk: ${name}`);
  }
}
process.stdout.write(`showcase assets: ${showcaseRefs.length} referenced, all on disk\n`);
requireText("share/export showcase", landing, /assets\/showcase\/share-[a-z]+\.(?:png|webp)/);
forbidText("CSS merge-conflict markers", style, /^(<<<<<<<|=======|>>>>>>>)/m);

const vercel = fs.readFileSync(path.join(__dirname, "..", "vercel.json"), "utf8");
requireText("replay deep-link route", vercel, /"source":\s*"\/r\/:path\*"/);
requireText("shared-artifact attribution", landing, /shared_artifact/);

requireText("privacy data inventory", privacy, /id="data-we-handle"/);
requireText("privacy service providers", privacy, /Firebase[\s\S]*PostHog/);
requireText("privacy retention and deletion", privacy, /id="retention-deletion"/);
requireText("privacy covers Android and iOS apps", privacy, /Android application[\s\S]*iOS application/);
forbidText("any SOS or emergency claim", privacy, /\bSOS\b|emergenc/i);
requireText("no Android SMS permission claim", privacy, /does not request the Android SMS permission/);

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
const decode = { amp: "&", mdash: "—", rsquo: "’", rarr: "→" };
const visibleText = (markup) => markup.replace(/<[^>]*>/g, "").replace(/&([a-z]+);/g, (entity, key) => decode[key] ?? entity);
const faq = graph.find((item) => item["@type"] === "FAQPage").mainEntity;
const support = landing.match(/<section id="support"[\s\S]*?<\/section>/)[0];
const visibleFaq = [...support.matchAll(/<details><summary>(.*?)<\/summary><p>(.*?)<\/p><\/details>/g)];
assert.equal(visibleFaq.length, 5);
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
