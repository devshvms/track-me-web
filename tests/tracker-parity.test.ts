import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { formatElapsedDuration as formatElapsedDurationTs } from '../lib/track/duration';
import { computePathDistanceMeters as computePathDistanceMetersTs } from '../lib/track/trail';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const TrackCore = require('../public/js/tracker-core.js');

type TestCase = { name: string; fn: () => void | Promise<void> };
const tests: TestCase[] = [];

function test(name: string, fn: () => void | Promise<void>) {
  tests.push({ name, fn });
}

test('Viewer wait requires a post-arrival GPS fix and counts the 90 s deadline', () => {
  const open = 1_700_000_000_000;
  const bucket = TrackCore.firstViewerWaitBucket;
  assert.strictEqual(bucket(open, 5000, undefined), null);
  assert.strictEqual(bucket(open, 5000, open), null);
  assert.strictEqual(bucket(open, 5000, open + 5001), null);
  assert.strictEqual(bucket(open, 5000, open + 1), 'le_5s');
  assert.strictEqual(bucket(open, 30001, open + 1), 'le_60s');
  assert.strictEqual(bucket(open, 90000, open + 1), 'le_90s');
  assert.strictEqual(bucket(open, 90001, open - 1), 'over_90s');
});

function extractInlineTrackerScript(html: string): string {
  const scripts = Array.from(html.matchAll(/<script(?:\s+src="([^"]+)")?[^>]*>([\s\S]*?)<\/script>/gi));
  const inline = scripts.find((m) => !m[1] && m[2].includes('parsedLivePath'));
  assert.ok(inline, 'tracker.html must contain the main inline tracker script');
  return inline[2];
}

function runTrackerInSandbox(options: {
  pathname: string;
  search: string;
  hash?: string;
  userAgent?: string;
  share?: (payload: { title?: string; text?: string; url?: string }) => Promise<void>;
  locationPayload?: Record<string, any> | null;
  hidden?: boolean;
  busy?: { endpoint: string; status: number; retryAfter: string };
  // Later one-shot failures, answered in order after `busy` (each only by its own endpoint).
  queue?: { endpoint: string; status: number; retryAfter: string }[];
  geolocation?: any;
}) {
  const html = fs.readFileSync(path.resolve(__dirname, '../public/tracker.html'), 'utf8');
  const scriptSrc = extractInlineTrackerScript(html);

  const elements = new Map<string, any>();
  const ensureElement = (id: string) => {
    if (!elements.has(id)) {
      const attrs = new Map<string, string>();
      const classes = new Set<string>();
      elements.set(id, {
        id,
        hidden: false,
        href: '',
        innerText: '',
        textContent: '',
        className: '',
        children: [] as any[],
        style: {} as Record<string, string>,
        dataset: {} as Record<string, string>,
        listeners: {} as Record<string, Function[]>,
        replaceChildren(...nodes: any[]) {
          this.children = nodes;
          this.textContent = nodes.map((n) => n?.textContent || '').join('');
        },
        classList: {
          add(c: string) { classes.add(c); },
          remove(c: string) { classes.delete(c); },
          toggle(c: string, force?: boolean) {
            if (force === undefined) {
              if (classes.has(c)) classes.delete(c); else classes.add(c);
            } else if (force) {
              classes.add(c);
            } else {
              classes.delete(c);
            }
          },
          contains(c: string) { return classes.has(c); },
        },
        setAttribute(k: string, v: string) { attrs.set(k, String(v)); },
        getAttribute(k: string) { return attrs.get(k) || null; },
        addEventListener(ev: string, fn: Function) {
          this.listeners[ev] = this.listeners[ev] || [];
          this.listeners[ev].push(fn);
        },
        scrollIntoView() {},
      });
    }
    return elements.get(id);
  };

  for (const id of [
    'smartAppBanner', 'ogTitle', 'twTitle', 'ogDesc', 'twDesc', 'ogUrl',
    'unitToggleBtn', 'statusText', 'detailsText', 'userName', 'userNameText',
    'openAppBtn', 'smartBanner', 'smartBannerClose', 'smartBannerTitle', 'smartBannerSub',
    'smartBannerCta', 'getApp', 'getAppCopy', 'liveRideMetaRow', 'liveRideActivityPill',
    'liveRideCountsText', 'destinationBadge', 'destinationText', 'deadlineBadge', 'deadlineText',
    'mapControls', 'watchGpsBtn', 'watchLocationNote', 'directionsBtn', 'shareBtn',
    'powerSaveContainer', 'lowBatteryContainer', 'lowBatteryText', 'staleSignalContainer',
    'pausedStatusContainer', 'connectionRetryBtn',
  ]) {
    ensureElement(id);
  }

  const telemetryEvents: any[] = [];
  const fetchedUrls: string[] = [];
  const timers = new Map<number, { callback: Function; delay: number }>();
  let timerId = 0;
  let clockMs = Date.now();
  class ViewerClock extends Date {
    static now() { return clockMs; }
  }
  const docListeners = new Set<string>();
  const bodyClasses = new Set<string>();
  const hashVal = options.hash || '';
  const sandboxWindow: any = {
    location: {
      origin: 'https://trackme.shvms.in',
      pathname: options.pathname,
      search: options.search,
      hash: hashVal,
      href: `https://trackme.shvms.in${options.pathname}${options.search}${hashVal}`,
    },
    addEventListener() {},
    matchMedia() { return { matches: false }; },
    isSecureContext: false,
  };
  const makeFakeEl = (tag: string) => ({
    tagName: tag,
    children: [] as any[],
    textContent: '',
    innerHTML: '',
    className: '',
    style: {} as Record<string, string>,
    setAttribute() {},
    addEventListener() {},
    appendChild(child: any) { this.children.push(child); },
    querySelector() { return null; },
  });
  const markersCreated: any[] = [];
  const sandbox: any = {
    TrackCore,
    URLSearchParams,
    Date: ViewerClock,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Set,
    Object,
    JSON,
    encodeURIComponent,
    decodeURIComponent,
    parseInt,
    parseFloat,
    performance: { timeOrigin: Date.now(), now: () => 50 },
    setTimeout: (callback: Function, delay: number) => {
      timers.set(++timerId, { callback, delay });
      return timerId;
    },
    clearTimeout: (id: number) => timers.delete(id),
    setInterval: () => 1,
    clearInterval: () => {},
    console,
    window: sandboxWindow,
    navigator: {
      userAgent: options.userAgent || 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)',
      platform: /Android|Mac/.test(options.userAgent || '') ? 'Linux' : 'iPhone',
      maxTouchPoints: 5,
      languages: ['en-US'],
      language: 'en-US',
      ...(options.share ? { share: options.share } : {}),
      ...(options.geolocation ? { geolocation: options.geolocation } : {}),
    },
    localStorage: {
      getItem: () => null,
      setItem: () => {},
    },
    sessionStorage: {
      getItem: () => 'viewer-sandbox-1',
      setItem: () => {},
    },
    L: {
      tileLayer() {
        return { on() {}, addTo() {} };
      },
      divIcon(cfg: any) { return cfg; },
      latLngBounds(points: any) { return { points }; },
      circleMarker(pos: any, cfg: any) {
        const m: any = {
          pos, cfg, tooltip: null as any, removed: false,
          addTo() { markersCreated.push(m); return m; },
          setLatLng(p: any) { m.pos = p; },
          bindTooltip(text: string) { m.tooltip = text; return m; },
          remove() { m.removed = true; },
        };
        return m;
      },
      polyline() {
        return { addTo() { return this; }, setLatLngs() {} };
      },
      marker(pos: any, cfg: any) {
        const m = {
          pos,
          cfg,
          addTo() { markersCreated.push(m); return m; },
          setLatLng(p: any) { m.pos = p; },
          bindPopup() { return m; },
          setPopupContent() {},
          getElement() { return null; },
        };
        return m;
      },
      map() {
        return {
          cameraCalls: [] as any[],
          setView(...args: any[]) { this.cameraCalls.push(['setView', ...args]); return this; },
          fitBounds(...args: any[]) { this.cameraCalls.push(['fitBounds', ...args]); return this; },
          panTo(...args: any[]) { this.cameraCalls.push(['panTo', ...args]); },
          distance() { return 0; },
          getCenter() { return { lat: 12.97, lng: 77.59 }; },
          on() { return this; },
          getZoom() { return 15; },
          removeLayer() {},
          invalidateSize() {},
        };
      },
    },
    document: {
      readyState: 'complete',
      title: '',
      hidden: Boolean(options.hidden),
      visibilityState: options.hidden ? 'hidden' : 'visible',
      body: {
        classList: {
          add(c: string) { bodyClasses.add(c); },
          remove(c: string) { bodyClasses.delete(c); },
          toggle(c: string, force?: boolean) {
            if (force === undefined) {
              if (bodyClasses.has(c)) bodyClasses.delete(c); else bodyClasses.add(c);
            } else if (force) {
              bodyClasses.add(c);
            } else {
              bodyClasses.delete(c);
            }
          },
          contains(c: string) { return bodyClasses.has(c); },
        },
      },
      createElement: (tag: string) => makeFakeEl(tag),
      createElementNS: (_ns: string, tag: string) => makeFakeEl(tag),
      createTextNode: (text: string) => ({ textContent: text }),
      getElementById: (id: string) => ensureElement(id),
      querySelectorAll: () => [],
      addEventListener: (ev: string) => { docListeners.add(ev); },
    },
    fetch: (url: string, init?: any) => {
      fetchedUrls.push(String(url));
      if (options.busy && url.endsWith(options.busy.endpoint)) {
        const { status, retryAfter } = options.busy;
        options.busy = undefined;
        return Promise.resolve({ ok: false, status, headers: { get: () => retryAfter } });
      }
      if (options.queue?.length && url.endsWith(options.queue[0].endpoint)) {
        const { status, retryAfter } = options.queue.shift()!;
        return Promise.resolve({ ok: false, status, headers: { get: () => retryAfter } });
      }
      if (String(url).includes('/location') && options.locationPayload) {
        return Promise.resolve({ ok: true, status: 200, json: async () => options.locationPayload });
      }
      telemetryEvents.push({ url, init });
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
    },
  };
  sandbox.globalThis = sandbox;
  sandboxWindow.document = sandbox.document;
  sandboxWindow.fetch = sandbox.fetch;

  vm.runInNewContext(scriptSrc, sandbox);
  return { elements, telemetryEvents, fetchedUrls, markersCreated, bodyClasses, sandbox, timers, advance: (ms: number) => { clockMs += ms; } };
}

test('Viewer wait sends only one anonymous bucket and ignores paused anchors', () => {
  const open = 1_700_000_000_000;
  const viewer = () => {
    const page = runTrackerInSandbox({ pathname: '/live/ride_test', search: '' });
    page.sandbox.performance = { timeOrigin: open, now: () => 15_000 };
    page.telemetryEvents.length = 0;
    return page;
  };
  const page = viewer();
  page.sandbox.observeViewerFix({ sampledAtMs: open - 1 }, false);
  assert.strictEqual(page.telemetryEvents.length, 0);
  page.sandbox.observeViewerFix({ sampledAtMs: open + 1 }, false);
  page.sandbox.observeViewerFix({ sampledAtMs: open + 2 }, false);
  assert.strictEqual(page.telemetryEvents.length, 1);
  assert.deepStrictEqual(JSON.parse(page.telemetryEvents[0].init.body), {
    event: 'live_share_first_viewer_wait', properties: { wait_bucket: 'le_15s' },
  });

  const paused = viewer();
  paused.sandbox.observeViewerFix({ sampledAtMs: open + 1 }, true);
  paused.sandbox.observeViewerFix({ sampledAtMs: open + 2 }, false);
  assert.strictEqual(paused.telemetryEvents.length, 0);
});

test('TrackCore watch GPS button cycles A -> B -> C -> A and gates on permission (TASK-474)', () => {
  const V = TrackCore.LIVE_WATCH_VIEWS;
  const P = TrackCore.LIVE_WATCH_ACCESS;
  assert.strictEqual(TrackCore.nextLiveWatchView(V.HOST, P.ALLOWED), V.YOU);
  assert.strictEqual(TrackCore.nextLiveWatchView(V.YOU, P.ALLOWED), V.BOTH);
  assert.strictEqual(TrackCore.nextLiveWatchView(V.BOTH, P.ALLOWED), V.HOST);
  for (const view of [V.HOST, V.YOU, V.BOTH]) {
    assert.strictEqual(TrackCore.nextLiveWatchView(view, P.DENIED), V.HOST);
    assert.strictEqual(TrackCore.nextLiveWatchView(view, P.NOT_ASKED), V.HOST);
  }
  assert.strictEqual(TrackCore.liveWatchNeedsPermissionPrompt(V.HOST, P.NOT_ASKED), true);
  assert.strictEqual(TrackCore.liveWatchNeedsPermissionPrompt(V.HOST, P.ALLOWED), false);
  assert.strictEqual(TrackCore.liveWatchNeedsPermissionPrompt(V.HOST, P.DENIED), false);
  assert.strictEqual(TrackCore.liveWatchShowsPrivacyNote(V.HOST, P.ALLOWED), false);
  assert.strictEqual(TrackCore.liveWatchShowsPrivacyNote(V.YOU, P.ALLOWED), true);
  assert.strictEqual(TrackCore.liveWatchShowsPrivacyNote(V.BOTH, P.ALLOWED), true);
  assert.strictEqual(TrackCore.liveWatchShowsPrivacyNote(V.YOU, P.DENIED), false);
});

test('TrackCore watch labels name the next view, and bounds use only valid fixes (TASK-474)', () => {
  const V = TrackCore.LIVE_WATCH_VIEWS;
  const P = TrackCore.LIVE_WATCH_ACCESS;
  assert.strictEqual(TrackCore.liveWatchAccessibilityLabel(V.HOST, P.NOT_ASKED, 'Neha'), 'Show your location');
  assert.strictEqual(TrackCore.liveWatchAccessibilityLabel(V.YOU, P.ALLOWED, 'Neha'), 'Show everyone');
  assert.strictEqual(TrackCore.liveWatchAccessibilityLabel(V.BOTH, P.ALLOWED, ' Neha '), 'Show Neha');
  assert.strictEqual(TrackCore.liveWatchAccessibilityLabel(V.BOTH, P.ALLOWED, ''), "Show the person you're watching");
  assert.strictEqual(TrackCore.liveWatchAccessibilityLabel(V.HOST, P.DENIED, null), "Show the person you're watching");
  const host = [12.97, 77.59];
  const you = [12.95, 77.6];
  assert.deepStrictEqual(TrackCore.liveWatchPointsForBounds(V.HOST, host, you), [host]);
  assert.deepStrictEqual(TrackCore.liveWatchPointsForBounds(V.YOU, host, you), [you]);
  assert.deepStrictEqual(TrackCore.liveWatchPointsForBounds(V.BOTH, host, you), [host, you]);
  assert.deepStrictEqual(TrackCore.liveWatchPointsForBounds(V.BOTH, host, null), [host]);
  assert.deepStrictEqual(TrackCore.liveWatchPointsForBounds(V.YOU, host, [NaN, 1]), []);
  assert.deepStrictEqual(TrackCore.liveWatchPointsForBounds(V.HOST, [91, 0], you), []);
});

test('live_watch_locate carries the view and permission only, on client and server (TASK-474)', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const server = require('../lib/track/live-watch');
  assert.deepStrictEqual([...server.LIVE_WATCH_VIEW_VALUES].sort(), Object.values(TrackCore.LIVE_WATCH_VIEWS).sort());
  assert.deepStrictEqual([...server.LIVE_WATCH_PERMISSION_VALUES].sort(), Object.values(TrackCore.LIVE_WATCH_ACCESS).sort());
  assert.deepStrictEqual(TrackCore.liveWatchLocateProperties('c', 'granted'), { view: 'c', permission: 'granted' });
  assert.strictEqual(TrackCore.liveWatchLocateProperties('d', 'granted'), null);
  assert.deepStrictEqual(
    server.liveWatchLocateProperties({ view: 'b', permission: 'granted', lat: 12.9, lng: 77.5, sessionId: 's' }),
    { view: 'b', permission: 'granted' },
  );
  assert.strictEqual(server.liveWatchLocateProperties({ view: 'b', permission: 'maybe' }), null);
  assert.strictEqual(server.liveWatchLocateProperties(null), null);
});

function fakeGeolocation(result: { coords?: { latitude: number; longitude: number }; errorCode?: number }) {
  const geo: any = {
    watches: 0,
    cleared: 0,
    getCurrentPosition(ok: Function, fail: Function) {
      if (result.errorCode) fail({ code: result.errorCode }); else ok({ coords: result.coords });
    },
    watchPosition() { geo.watches += 1; return geo.watches; },
    clearWatch() { geo.cleared += 1; },
  };
  return geo;
}

test('Watcher GPS button: allowed goes A -> B -> C -> A, telemetry has no location (TASK-474)', () => {
  const geo = fakeGeolocation({ coords: { latitude: 12.95, longitude: 77.6 } });
  const res = runTrackerInSandbox({ pathname: '/live/604a0cf8-2a66-47b6-addf-0714789fda2d', search: '?name=Neha', geolocation: geo });
  const btn = res.elements.get('watchGpsBtn');
  const tap = () => btn.listeners.click[0]();
  tap();
  assert.strictEqual(btn.getAttribute('data-view'), 'b');
  assert.strictEqual(res.elements.get('watchLocationNote').textContent, "Your location stays on this device and isn't shared.");
  assert.strictEqual(res.elements.get('watchLocationNote').hidden, false);
  assert.strictEqual(geo.watches, 1, 'B starts on-device location updates');
  const you = res.markersCreated.find((m: any) => m.tooltip === 'You');
  assert.ok(you, 'B shows the You marker');
  assert.strictEqual(JSON.stringify(you.pos), '[12.95,77.6]');
  tap();
  assert.strictEqual(btn.getAttribute('data-view'), 'c');
  tap();
  assert.strictEqual(btn.getAttribute('data-view'), 'a');
  assert.strictEqual(geo.cleared, 1, 'A stops location updates');
  assert.strictEqual(you.removed, true, 'A removes the You marker');
  assert.strictEqual(res.elements.get('watchLocationNote').hidden, true);
  const locate = res.telemetryEvents.filter((e: any) => String(e.init?.body || '').includes('live_watch_locate'));
  assert.deepStrictEqual(locate.map((e: any) => JSON.parse(e.init.body)), [
    { event: 'live_watch_locate', properties: { view: 'b', permission: 'granted' } },
    { event: 'live_watch_locate', properties: { view: 'c', permission: 'granted' } },
    { event: 'live_watch_locate', properties: { view: 'a', permission: 'granted' } },
  ]);
  for (const e of res.telemetryEvents) {
    const body = String(e.init?.body || '');
    assert.ok(!body.includes('12.95') && !body.includes('77.6'), 'no request carries the watcher location');
  }
});

test('Watcher GPS button: denied stays on A with the location-off note (TASK-474)', () => {
  const geo = fakeGeolocation({ errorCode: 1 });
  const res = runTrackerInSandbox({ pathname: '/live/604a0cf8-2a66-47b6-addf-0714789fda2d', search: '?name=Neha', geolocation: geo });
  const btn = res.elements.get('watchGpsBtn');
  btn.listeners.click[0]();
  assert.strictEqual(btn.getAttribute('data-view'), 'a');
  assert.strictEqual(res.elements.get('watchLocationNote').textContent, 'Turn on location to see yourself on the map');
  assert.strictEqual(btn.getAttribute('aria-label'), 'Show Neha');
  btn.listeners.click[0]();
  assert.strictEqual(btn.getAttribute('data-view'), 'a', 'later taps only re-centre on the host');
  assert.strictEqual(geo.watches, 0);
  const locate = res.telemetryEvents.filter((e: any) => String(e.init?.body || '').includes('live_watch_locate'));
  assert.deepStrictEqual(locate.map((e: any) => JSON.parse(e.init.body).properties), [
    { view: 'a', permission: 'denied' },
    { view: 'a', permission: 'denied' },
  ]);
});

test('tracker.html drops Follow and Fit Route for the single GPS button (TASK-474)', () => {
  const html = fs.readFileSync(path.resolve(__dirname, '../public/tracker.html'), 'utf8');
  assert.ok(html.includes('id="watchGpsBtn"'));
  assert.ok(!html.includes('id="fitRouteBtn"'));
  assert.ok(!html.includes('id="followBtn"'));
  assert.ok(!html.includes('shouldResumeFollowMode('), 'dragging stops following until the next tap');
});

test('tracker.html loads /js/tracker-core.js and eliminates duplicate math/throttle definitions (M-2)', () => {
  const html = fs.readFileSync(path.resolve(__dirname, '../public/tracker.html'), 'utf8');
  assert.ok(html.includes('<script src="/js/tracker-core.js"></script>'));
  assert.ok(html.includes('TrackCore.parseLiveSessionPath'));
  assert.ok(html.includes('TrackCore.evaluateSpectatorThrottleState'));
  assert.ok(html.includes('TrackCore.decimatePolyline'));
  assert.ok(html.includes('TrackCore.computeBackoffDelay'));
  assert.ok(html.includes('TrackCore.computeViewerPingDelay'));
  assert.ok(html.includes('TrackCore.shouldSkipPresencePing'));
});

test('TrackCore matches server-side duration.ts, trail.ts, and backoff.ts implementations without drift (M-2)', () => {
  const {
    computeViewerPingDelay: computeViewerPingDelayTs,
    evaluateZeroViewerHibernation: evaluateZeroViewerHibernationTs,
  } = require('../lib/track/backoff');
  const now = 1700000000000;
  assert.strictEqual(TrackCore.formatElapsedDuration(now - 30_000, now, now), formatElapsedDurationTs(now - 30_000, now, now));
  assert.strictEqual(TrackCore.formatElapsedDuration(now - 4_500_000, now, now), formatElapsedDurationTs(now - 4_500_000, now, now));
  assert.strictEqual(TrackCore.formatElapsedDuration(now - 7_200_000, now, now), formatElapsedDurationTs(now - 7_200_000, now, now));

  const samplePath: Array<[number, number]> = [
    [12.9716, 77.5946],
    [12.9726, 77.5956],
    [12.9746, 77.5976],
  ];
  assert.strictEqual(TrackCore.computePathDistanceMeters(samplePath), computePathDistanceMetersTs(samplePath));
  // Ensure negative battery (-1 simulator fallback) does NOT trigger power-save in TrackCore (M-2 regression)
  const throttle = TrackCore.evaluateSpectatorThrottleState(false, false, now, now, false, -1, 5000, 300000);
  assert.strictEqual(throttle.isThrottled, false);
  assert.strictEqual(throttle.pollDelayMs, 5000);

  // CIE-046 parity check between TrackCore and lib/track/backoff.ts
  const noJitter = () => 0;
  assert.strictEqual(
    TrackCore.computeViewerPingDelay(2, { isLowDataMode: true }, noJitter),
    computeViewerPingDelayTs(2, { isLowDataMode: true }, noJitter),
  );
  assert.deepStrictEqual(
    TrackCore.evaluateZeroViewerHibernation({
      activeViewers: 0,
      zeroViewersSinceEpochMs: now - 600_000,
      nowEpochMs: now,
      configuredIntervalMs: 5000,
      isPowerSaveOrLowBattery: false,
    }),
    evaluateZeroViewerHibernationTs({
      activeViewers: 0,
      zeroViewersSinceEpochMs: now - 600_000,
      nowEpochMs: now,
      configuredIntervalMs: 5000,
      isPowerSaveOrLowBattery: false,
    }),
  );
});

test('tracker.html inline script renders /live/watcher?code=... with valid iOS deep link and rejects legacy inviterUid-only links (H-2, M-2)', () => {
  const valid = runTrackerInSandbox({
    pathname: '/live/watcher',
    search: '?code=abcDEF1234567890&inviterName=Alice%20Rider',
  });
  assert.strictEqual(valid.elements.get('statusText').innerText, 'Trusted Watcher Invite');
  assert.strictEqual(valid.elements.get('userNameText').innerText, 'Alice Rider wants to add you as a Trusted Watcher');
  assert.strictEqual(
    valid.elements.get('openAppBtn').href,
    'trackme://live/watcher?code=abcDEF1234567890&inviterName=Alice%20Rider',
  );
  assert.strictEqual(
    valid.elements.get('smartBannerCta').href,
    'trackme://live/watcher?code=abcDEF1234567890&inviterName=Alice%20Rider',
  );

  const legacy = runTrackerInSandbox({
    pathname: '/live/watcher',
    search: '?inviterUid=static-uid-1&inviterName=Alice',
  });
  assert.strictEqual(legacy.elements.get('statusText').innerText, 'Invite Outdated');
});

test('shareBtn passes separate caption and url to navigator.share without duplicating the URL', async () => {
  const sharedPayloads: Array<{ title?: string; text?: string; url?: string }> = [];
  const res = runTrackerInSandbox({
    pathname: '/live/604a0cf8-2a66-47b6-addf-0714789fda2d',
    search: '?name=Black%20White',
    share: async (payload) => {
      sharedPayloads.push(payload);
    },
  });
  const shareListeners = res.elements.get('shareBtn')?.listeners?.click || [];
  assert.ok(shareListeners.length >= 1, 'shareBtn should register a click handler');
  await shareListeners[0]();
  assert.strictEqual(sharedPayloads.length, 1);
  const payload = sharedPayloads[0];
  assert.strictEqual(
    payload.url,
    'https://trackme.shvms.in/live/604a0cf8-2a66-47b6-addf-0714789fda2d?name=Black%20White',
  );
  assert.strictEqual(payload.text, "Track Black White's live ride on TrackMe");
  assert.ok(!payload.text?.includes('https://'), 'share caption must not embed a second URL alongside navigator.share url');
});

test('dismissing #getApp hides banner and tapping #openAppBtn on desktop reveals it again', () => {
  const desktop = runTrackerInSandbox({
    pathname: '/live/604a0cf8-2a66-47b6-addf-0714789fda2d',
    search: '?name=Black%20White',
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36',
  });
  const closeListeners = desktop.elements.get('getAppClose')?.listeners?.click || [];
  const openAppListeners = desktop.elements.get('openAppBtn')?.listeners?.click || [];
  assert.ok(closeListeners.length >= 1, 'getAppClose should register a click handler');
  assert.ok(openAppListeners.length >= 1, 'openAppBtn should register a click handler');

  closeListeners[0]();
  assert.strictEqual(desktop.elements.get('getApp').hidden, true);

  openAppListeners[0]({ preventDefault() {} });
  assert.strictEqual(desktop.elements.get('getApp').hidden, false);
});

test('TrackCore.evaluateLivePauseState distinguishes auto-paused, manual paused, active, and stopped states', () => {
  const autoPaused = TrackCore.evaluateLivePauseState({
    status: 'active',
    isPaused: true,
    pauseReason: 'auto',
    lastLocation: { lat: 12.97, lng: 77.59, speed: 0 },
  });
  assert.strictEqual(autoPaused.isPaused, true);
  assert.strictEqual(autoPaused.pauseReason, 'auto');
  assert.strictEqual(autoPaused.statusLabel, 'Auto-Paused');
  assert.strictEqual(autoPaused.speedLabel, 'Auto-paused');
  assert.ok(autoPaused.bannerText.includes('auto-paused'));

  const manualPaused = TrackCore.evaluateLivePauseState({
    status: 'active',
    lastLocation: { lat: 12.97, lng: 77.59, isPaused: true, pauseReason: 'manual' },
  });
  assert.strictEqual(manualPaused.isPaused, true);
  assert.strictEqual(manualPaused.pauseReason, 'manual');
  assert.strictEqual(manualPaused.statusLabel, 'Ride Paused');
  assert.strictEqual(manualPaused.speedLabel, 'Paused');

  const moving = TrackCore.evaluateLivePauseState({
    status: 'active',
    isPaused: false,
    lastLocation: { lat: 12.97, lng: 77.59, speed: 5.5 },
  });
  assert.strictEqual(moving.isPaused, false);
  assert.strictEqual(moving.statusLabel, 'Live');

  const stopped = TrackCore.evaluateLivePauseState({
    status: 'stopped',
    isPaused: true,
    pauseReason: 'auto',
  });
  assert.strictEqual(stopped.isPaused, false);
  assert.strictEqual(stopped.statusLabel, 'Sharing Stopped');
});

test('tracker.html renders greyed-out paused circle marker without heading cone and suppresses paused trail growth', () => {
  const html = fs.readFileSync(path.resolve(__dirname, '../public/tracker.html'), 'utf8');
  assert.ok(html.includes('id="pausedStatusContainer"'), 'paused status banner container should exist');
  assert.ok(html.includes('.rider-pin-root.is-paused .human-marker'), 'rider badge should grey out when paused');
  assert.ok(html.includes('else if (!isRiderPaused)'), 'trailPoints should suppress drift appends when paused');

  const script = extractInlineTrackerScript(html);
  const fnMatch = script.match(/function buildHeadingConeSvg\([\s\S]*?\n {12}\}/);
  assert.ok(fnMatch, 'buildHeadingConeSvg should exist in tracker.html');
  const ctx: Record<string, any> = {};
  vm.runInNewContext(fnMatch[0], ctx);

  const pausedSvg: string = ctx.buildHeadingConeSvg(true, true);
  assert.ok(pausedSvg.includes('#94a3b8'), 'paused marker must use muted grey fill');
  assert.ok(pausedSvg.includes('<circle'), 'paused marker must render a circle');
  assert.ok(!pausedSvg.includes('<polygon'), 'paused marker must not render a heading arrow');
  assert.ok(!pausedSvg.includes('coneGrad'), 'paused marker must not render a heading cone');

  const movingSvg: string = ctx.buildHeadingConeSvg(true, false);
  assert.ok(movingSvg.includes('#00e5ff'), 'moving marker keeps active cyan fill');
  assert.ok(movingSvg.includes('<polygon'), 'moving marker renders heading arrow');
});

test('TrackCore formats paired Live ride activities, counts, and hides unknowns (TASK-471)', () => {
  assert.strictEqual(TrackCore.getLiveRideActivityCopy('walk').noun, 'live walk');
  assert.strictEqual(TrackCore.getLiveRideActivityCopy('run').noun, 'live run');
  assert.strictEqual(TrackCore.getLiveRideActivityCopy('cycle').noun, 'live ride');
  assert.strictEqual(TrackCore.getLiveRideActivityCopy('bike').noun, 'live ride');
  assert.strictEqual(TrackCore.getLiveRideActivityCopy('car').noun, 'live drive');

  assert.strictEqual(
    TrackCore.formatLiveRideCounts({ activity: 'walk', riders: 2, watchers: 3 }),
    '2 walking · 3 watching',
  );
  assert.strictEqual(
    TrackCore.formatLiveRideCounts({ activity: 'bike', riders: 2, watchers: 4 }),
    '2 riding · 4 watching',
  );
  assert.strictEqual(
    TrackCore.formatLiveRideCounts({ activity: 'car', riders: 1, watchers: null }),
    '1 driving',
  );
  assert.strictEqual(
    TrackCore.formatLiveRideCounts({ activity: 'run', riders: null, watchers: 5 }),
    '5 watching',
  );
  assert.strictEqual(
    TrackCore.formatLiveRideCounts({ activity: 'walk', riders: null, watchers: null }),
    null,
  );
});

test('Hidden tracker starts no location or presence requests', () => {
  const view = runTrackerInSandbox({ pathname: '/live/sess_live_471', search: '', hidden: true });
  assert.ok(!view.fetchedUrls.some(url => /\/(ping|location)$/.test(url)));
});

test('Busy viewer waits for successful readmission and ignores racing location results', async () => {
  for (const [endpoint, status, retryAfter, expectedMs] of [
    ['/ping', 429, '5', 60000],
    ['/location', 503, '90', 90000],
  ] as const) {
    const view = runTrackerInSandbox({
      pathname: '/live/sess_live_471', search: '', busy: { endpoint, status, retryAfter },
      locationPayload: { status: 'active' },
    });
    await new Promise(r => setImmediate(r));
    assert.match(view.elements.get('detailsText').innerText, /busy.*try again later/i);
    const polling = () => Array.from(view.timers.values()).filter(t =>
      ['fetchLocation', 'pingPresence'].includes(t.callback.name));
    assert.deepStrictEqual(polling().map(t => [t.callback.name, t.delay]), [['pingPresence', expectedMs]]);
    const start = view.fetchedUrls.length;
    view.elements.get('connectionRetryBtn').listeners.click[0]();
    assert.equal(view.fetchedUrls.length, start);
    view.advance(expectedMs);
    await polling()[0].callback();
    await new Promise(r => setImmediate(r));
    assert.deepStrictEqual(view.fetchedUrls.slice(start).filter(url => /\/(ping|location)$/.test(url)),
      ['/api/track/sess_live_471/ping', '/api/track/sess_live_471/location']);
  }
});

test('Live share time limit (29 Dec): a ping 404 lets one location fetch decide, and a time limit says sharing ended', async () => {
  const started = new Date(Date.now() - 70 * 60_000).toISOString();
  const fix = { lat: 12.9816, lng: 77.6046, speed: 22, batteryLevel: 88, timestamp: new Date(Date.now() - 10 * 60_000).toISOString() };
  const opts: any = {
    pathname: '/live/sess_limit_29', search: '',
    locationPayload: { username: 'Alex', status: 'active', startedAt: started, path: [[12.9716, 77.5946], [12.9816, 77.6046]], lastLocation: fix },
  };
  const view = runTrackerInSandbox(opts);
  await new Promise(r => setImmediate(r));
  assert.notStrictEqual(view.elements.get('statusText').innerText, 'Session Expired');

  // The paired record is past its limit: pings now answer 404 while location reads stopped/expired.
  opts.busy = { endpoint: '/ping', status: 404, retryAfter: '' };
  opts.locationPayload = { ...opts.locationPayload, status: 'stopped', stopKind: 'expired',
    endedAt: new Date(Date.now() - 10 * 60_000).toISOString(),
    stopReason: 'Sharing time limit reached. The ride may still be going.' };
  const ping = Array.from(view.timers.values()).find(t => t.callback.name === 'pingPresence');
  assert.ok(ping, 'a presence ping is scheduled');
  const before = view.fetchedUrls.length;
  await ping!.callback();
  await new Promise(r => setImmediate(r));

  const after = view.fetchedUrls.slice(before).filter(url => /\/(ping|location)$/.test(url));
  assert.deepStrictEqual(after, ['/api/track/sess_limit_29/ping', '/api/track/sess_limit_29/location']);
  assert.notStrictEqual(view.elements.get('statusText').innerText, 'Session Expired', 'the real reason wins');
  assert.strictEqual(view.elements.get('statusText').innerText, 'Sharing Time Ended');
  const allText = (el: any): string => [el?.textContent || '', el?.innerText || '', ...(el?.children || []).map(allText)].join(' ');
  assert.match(allText(view.elements.get('detailsText')), /Sharing time limit reached\. The ride may still be going/);
  assert.strictEqual(view.elements.get('getAppCopy').textContent,
    "Alex's live sharing has ended · Track your own drives, rides & walks free with TrackMe");
  assert.strictEqual(view.sandbox.document.title, "Alex's Live Share on TrackMe · Sharing Ended");
  const polling = Array.from(view.timers.values()).filter(t => ['fetchLocation', 'pingPresence'].includes(t.callback.name));
  assert.deepStrictEqual(polling, [], 'polling stops once ended');
});

test('Busy viewer (Codex, 29 Dec): a ping 404 after the capacity wait still reads the location once', async () => {
  const started = new Date(Date.now() - 70 * 60_000).toISOString();
  const fix = { lat: 12.9816, lng: 77.6046, speed: 22, batteryLevel: 88, timestamp: new Date(Date.now() - 10 * 60_000).toISOString() };
  const live = { username: 'Alex', status: 'active', startedAt: started, path: [[12.9716, 77.5946], [12.9816, 77.6046]], lastLocation: fix };
  for (const ending of ['expired', 'missing', 'still live'] as const) {
    const opts: any = { pathname: '/live/sess_busy_29', search: '', busy: { endpoint: '/ping', status: 429, retryAfter: '60' }, locationPayload: live };
    const view = runTrackerInSandbox(opts);
    await new Promise(r => setImmediate(r));
    assert.match(view.elements.get('detailsText').innerText, /busy.*try again later/i, `${ending}: starts busy`);
    const polling = () => Array.from(view.timers.values()).filter(t => ['fetchLocation', 'pingPresence'].includes(t.callback.name));

    // While the viewer waits, the record ends (or vanishes): the retry ping answers 404.
    opts.busy = { endpoint: '/ping', status: 404, retryAfter: '' };
    if (ending === 'expired') {
      opts.locationPayload = { ...live, status: 'stopped', stopKind: 'expired', endedAt: new Date(Date.now() - 5 * 60_000).toISOString(),
        stopReason: 'Sharing time limit reached. The ride may still be going.' };
    } else if (ending === 'missing') {
      opts.queue = [{ endpoint: '/location', status: 404, retryAfter: '' }];
    }
    view.advance(60000);
    const start = view.fetchedUrls.length;
    await polling()[0].callback();
    await new Promise(r => setImmediate(r));
    assert.deepStrictEqual(view.fetchedUrls.slice(start).filter(url => /\/(ping|location)$/.test(url)),
      ['/api/track/sess_busy_29/ping', '/api/track/sess_busy_29/location'], `${ending}: ping, then one location read`);

    const status = view.elements.get('statusText').innerText;
    if (ending === 'expired') {
      assert.strictEqual(status, 'Sharing Time Ended');
      assert.deepStrictEqual(polling(), [], 'expired: polling stops');
    } else if (ending === 'missing') {
      assert.strictEqual(status, 'Session Expired');
      assert.deepStrictEqual(polling(), [], 'missing: polling stops');
    } else {
      // Never admitted: a live session goes back to waiting for a ping to readmit it, with no location polling.
      assert.strictEqual(status, 'Live tracking busy');
      assert.deepStrictEqual(polling().map(t => [t.callback.name, t.delay]), [['pingPresence', 60000]]);
    }
  }
});

test('TASK-471 tracker.html shows host-only Live ride UI, activity & counts, Open in TrackMe to join, and keeps valid fragment only for native links', async () => {
  const html = fs.readFileSync(path.resolve(__dirname, '../public/tracker.html'), 'utf8');
  assert.ok(html.includes('<meta name="referrer" content="no-referrer">'), 'tracker.html must include no-referrer meta');

  const validToken = 'AbCdEfGhIjKlMnOpQrStUv';
  const livePayload = {
    username: 'Alex',
    status: 'active',
    startedAt: new Date(Date.now() - 15 * 60_000).toISOString(),
    path: [[12.9716, 77.5946], [12.9816, 77.6046]],
    lastLocation: {
      lat: 12.9816,
      lng: 77.6046,
      speed: 22,
      batteryLevel: 88,
      timestamp: new Date().toISOString(),
    },
    liveRide: {
      activity: 'bike',
      riders: 2,
      watchers: 4,
    },
  };

  // 1. Android mobile viewer with validated fragment
  const androidView = runTrackerInSandbox({
    pathname: '/live/sess_live_471',
    search: '?name=Alex',
    hash: `#${validToken}`,
    userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile',
    locationPayload: livePayload,
  });
  await new Promise((r) => setTimeout(r, 20));

  assert.ok(Array.from(androidView.timers.values()).some(t =>
    t.callback.name === 'fetchLocation' && t.delay === 15000), 'crowded ride slows location polling');
  assert.equal(TrackCore.computeViewerPingDelay(0, { isCrowded: true }), 30000);
  assert.strictEqual(androidView.elements.get('liveRideActivityPill').textContent, 'Live ride');
  assert.strictEqual(androidView.elements.get('liveRideCountsText').textContent, '2 riding · 4 watching');
  assert.strictEqual(androidView.elements.get('liveRideCountsText').hidden, false);
  assert.strictEqual(androidView.elements.get('openAppBtn').textContent, 'Open in TrackMe to join');
  assert.ok(androidView.bodyClasses.has('is-live-ride'), 'body must set is-live-ride so Open button stays visible with smartBanner');
  assert.strictEqual(androidView.elements.get('getApp').hidden, false);
  // Host marker + start marker only (2 markers total, zero guest rider markers)
  assert.strictEqual(androidView.markersCreated.length, 2);
  // Never fetch any /api/group/* endpoint on web Watch
  assert.ok(!androidView.fetchedUrls.some((u) => u.includes('/api/group/')), 'web viewer must never call /api/group');

  for (const href of [androidView.elements.get('openAppBtn').href, androidView.elements.get('smartBannerCta').href]) {
    assert.ok(href.includes(`;S.token=${validToken};`), `Android handoff missing S.token extra: ${href}`);
    const fb = href.split('S.browser_fallback_url=')[1] || '';
    assert.ok(!fb.includes(validToken), 'Play fallback URL must never leak invite token');
  }
  assert.ok(!androidView.elements.get('ogUrl').getAttribute('content').includes(validToken), 'ogUrl must strip fragment');
  for (const ev of androidView.telemetryEvents) {
    assert.ok(!String(ev.init?.body || '').includes(validToken), 'telemetry must never log invite fragment');
  }
  assert.ok(
    androidView.telemetryEvents.some((ev) => JSON.parse(ev.init?.body || '{}').event === 'live_ride_opened'),
    'paired viewer must record anonymous live_ride_opened telemetry',
  );

  // 2. iOS viewer preserves fragment only on trackme:// scheme and hides unknown counts
  const iosView = runTrackerInSandbox({
    pathname: '/live/sess_live_471',
    search: '',
    hash: `#${validToken}`,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)',
    locationPayload: {
      ...livePayload,
      liveRide: { activity: 'walk', riders: null, watchers: null },
    },
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.strictEqual(iosView.elements.get('liveRideActivityPill').textContent, 'Live walk');
  assert.strictEqual(iosView.elements.get('liveRideCountsText').hidden, true);
  assert.strictEqual(iosView.elements.get('openAppBtn').href, `trackme://live/sess_live_471?name=Alex#${validToken}`);
  assert.strictEqual(iosView.elements.get('smartBannerCta').href, `trackme://live/sess_live_471?name=Alex#${validToken}`);
  assert.ok(
    iosView.elements.get('smartAppBanner').getAttribute('content').endsWith(`/live/sess_live_471#${validToken}`),
    'iOS smart banner meta preserves validated fragment',
  );

  // 3. Invalid fragment is stripped/ignored cleanly and share links strip valid fragments
  const shared: any[] = [];
  const cleanShareDesktop = runTrackerInSandbox({
    pathname: '/live/sess_live_471',
    search: '?name=Alex',
    hash: `#${validToken}`,
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)',
    share: async (payload) => { shared.push(payload); },
    locationPayload: livePayload,
  });
  await new Promise((r) => setTimeout(r, 20));
  const clickHandlers = cleanShareDesktop.elements.get('shareBtn')?.listeners?.click || [];
  await clickHandlers[0]();
  assert.strictEqual(shared[0].url, 'https://trackme.shvms.in/live/sess_live_471?name=Alex');

  const malformed = runTrackerInSandbox({
    pathname: '/live/sess_live_471',
    search: '',
    hash: '#bad<script>token',
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)',
    locationPayload: { ...livePayload, liveRide: null },
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.strictEqual(malformed.elements.get('openAppBtn').href, 'trackme://live/sess_live_471?name=Alex');
  assert.strictEqual(malformed.elements.get('openAppBtn').textContent, 'Open in TrackMe App');
  assert.ok(!malformed.elements.get('smartAppBanner').getAttribute('content').includes('#'));

  // 4. Before first host GPS fix, paired session still renders activity, counts, Open in TrackMe to join, and store links
  const waitingView = runTrackerInSandbox({
    pathname: '/live/sess_live_471',
    search: '',
    hash: `#${validToken}`,
    userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile',
    locationPayload: {
      username: 'Alex',
      status: 'active',
      path: [],
      lastLocation: null,
      liveRide: { activity: 'run', riders: 1, watchers: 2 },
    },
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.strictEqual(waitingView.elements.get('liveRideActivityPill').textContent, 'Live run');
  assert.strictEqual(waitingView.elements.get('liveRideCountsText').textContent, '1 running · 2 watching');
  assert.strictEqual(waitingView.elements.get('detailsText').innerText, 'Session active · Waiting for host update.');
  assert.strictEqual(waitingView.elements.get('openAppBtn').textContent, 'Open in TrackMe to join');
  assert.strictEqual(waitingView.elements.get('getApp').hidden, false);
});

test('renderTelemetryDetails displays km/h directly (no *3.6) for Android and iOS 1.9.6–1.9.8 payloads', async () => {
  const collectText = (node: any): string => {
    if (!node) return '';
    const own = typeof node.textContent === 'string' ? node.textContent : '';
    const kids = Array.isArray(node.children) ? node.children.map(collectText).join(' ') : '';
    return [own, kids].filter(Boolean).join(' ');
  };

  // All six app senders convert native m/s -> km/h before POST /api/track/[sessionId]/location:
  // - Android v1.9.6 / v1.9.7 / feat/1.9.8: TrackingService.kt (location.speed * 3.6f) -> LiveShareManager.pushLocation
  // - iOS v1.9.6 / v1.9.7 / feat/1.9.8: LiveSharingManager.swift (max(loc.speed * 3.6, 0))
  const senders = [
    { name: 'Android 1.9.6', speed: 21.4, expectedMetric: '21 km/h', expectedImperial: '13 mph', staleWrong: '77 km/h' },
    { name: 'Android 1.9.7', speed: 21.4, expectedMetric: '21 km/h', expectedImperial: '13 mph', staleWrong: '77 km/h' },
    { name: 'Android 1.9.8', speed: 36.0, expectedMetric: '36 km/h', expectedImperial: '22 mph', staleWrong: '130 km/h' },
    { name: 'iOS 1.9.6', speed: 18.0, expectedMetric: '18 km/h', expectedImperial: '11 mph', staleWrong: '65 km/h' },
    { name: 'iOS 1.9.7', speed: 18.0, expectedMetric: '18 km/h', expectedImperial: '11 mph', staleWrong: '65 km/h' },
    { name: 'iOS 1.9.8', speed: 24.5, expectedMetric: '25 km/h', expectedImperial: '15 mph', staleWrong: '88 km/h' },
  ];

  const nowIso = new Date().toISOString();
  for (const s of senders) {
    const metricView = runTrackerInSandbox({
      pathname: '/track/sess_speed_check',
      search: '?units=metric',
      locationPayload: {
        username: 'Alex',
        status: 'active',
        startedAt: nowIso,
        path: [{ lat: 12.9716, lng: 77.5946, timestamp: nowIso }],
        lastLocation: { lat: 12.9716, lng: 77.5946, speed: s.speed, batteryLevel: 82, powerSaveMode: false, timestamp: nowIso },
      },
    });
    await new Promise((r) => setTimeout(r, 20));
    const metricText = collectText(metricView.elements.get('detailsText'));
    assert.ok(metricText.includes(s.expectedMetric), `${s.name} metric expected "${s.expectedMetric}" in "${metricText}"`);
    assert.ok(!metricText.includes(s.staleWrong), `${s.name} metric must not multiply by 3.6 ("${metricText}")`);

    const imperialView = runTrackerInSandbox({
      pathname: '/track/sess_speed_check',
      search: '?units=imperial',
      locationPayload: {
        username: 'Alex',
        status: 'active',
        startedAt: nowIso,
        path: [{ lat: 12.9716, lng: 77.5946, timestamp: nowIso }],
        lastLocation: { lat: 12.9716, lng: 77.5946, speed: s.speed, batteryLevel: 82, powerSaveMode: false, timestamp: nowIso },
      },
    });
    await new Promise((r) => setTimeout(r, 20));
    const imperialText = collectText(imperialView.elements.get('detailsText'));
    assert.ok(imperialText.includes(s.expectedImperial), `${s.name} imperial expected "${s.expectedImperial}" in "${imperialText}"`);
  }

  // Stationary / below 3.0 km/h threshold must not get promoted to moving by *3.6 (2.0 km/h stays 0 km/h, not 7 km/h)
  const slowView = runTrackerInSandbox({
    pathname: '/track/sess_speed_slow',
    search: '?units=metric',
    locationPayload: {
      username: 'Alex',
      status: 'active',
      startedAt: nowIso,
      path: [{ lat: 12.9716, lng: 77.5946, timestamp: nowIso }],
      lastLocation: { lat: 12.9716, lng: 77.5946, speed: 2.0, batteryLevel: 82, powerSaveMode: false, timestamp: nowIso },
    },
  });
  await new Promise((r) => setTimeout(r, 20));
  const slowText = collectText(slowView.elements.get('detailsText'));
  assert.ok(slowText.includes('0 km/h'), `2.0 km/h must stay below 3.0 km/h moving threshold ("${slowText}")`);
  assert.ok(!slowText.includes('7 km/h'), `2.0 km/h must not become 7 km/h ("${slowText}")`);

  // Invalid / negative speed renders 0 km/h
  const invalidView = runTrackerInSandbox({
    pathname: '/track/sess_speed_invalid',
    search: '?units=metric',
    locationPayload: {
      username: 'Alex',
      status: 'active',
      startedAt: nowIso,
      path: [{ lat: 12.9716, lng: 77.5946, timestamp: nowIso }],
      lastLocation: { lat: 12.9716, lng: 77.5946, speed: -5, batteryLevel: 82, powerSaveMode: false, timestamp: nowIso },
    },
  });
  await new Promise((r) => setTimeout(r, 20));
  const invalidText = collectText(invalidView.elements.get('detailsText'));
  assert.ok(invalidText.includes('0 km/h'), `negative speed must render 0 km/h ("${invalidText}")`);
});

async function main() {
  let passed = 0;
  const failures: string[] = [];
  for (const t of tests) {
    try {
      await t.fn();
      passed += 1;
      process.stdout.write(`  ✓ ${t.name}\n`);
    } catch (err) {
      failures.push(`${t.name}: ${(err as Error).message}`);
      process.stdout.write(`  ✗ ${t.name}\n`);
    }
  }
  process.stdout.write(`\ntracker-parity: ${passed} passed, ${failures.length} failed\n`);
  if (failures.length > 0) {
    for (const f of failures) process.stderr.write(`  - ${f}\n`);
    process.exit(1);
  }
}

main();
