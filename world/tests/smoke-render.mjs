import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.resolve(__dirname, '../dist');
const CHROME_PATH =
  process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function startStaticServer(rootDir) {
  const mime = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
  };
  const server = http.createServer((req, res) => {
    const cleanUrl = (req.url || '/').split('?')[0];
    const rel = cleanUrl === '/' ? 'world.html' : cleanUrl.replace(/^\/+/, '');
    const full = path.resolve(rootDir, rel);
    if (!full.startsWith(rootDir + path.sep) && full !== rootDir) {
      res.writeHead(403).end('Forbidden');
      return;
    }
    if (!fs.existsSync(full) || fs.statSync(full).isDirectory()) {
      res.writeHead(404).end('Not found');
      return;
    }
    const ext = path.extname(full);
    res.writeHead(200, { 'Content-Type': mime[ext] || 'application/octet-stream' });
    fs.createReadStream(full).pipe(res);
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: addr.port });
    });
  });
}

function launchHeadlessChrome(userDataDir) {
  return new Promise((resolve, reject) => {
    const proc = spawn(
      CHROME_PATH,
      [
        '--headless=new',
        '--no-sandbox',
        '--disable-dev-shm-usage',
        '--use-gl=angle',
        '--use-angle=swiftshader',
        '--enable-webgl',
        '--enable-unsafe-swiftshader',
        '--ignore-gpu-blocklist',
        '--remote-debugging-port=0',
        `--user-data-dir=${userDataDir}`,
        '--window-size=430,880',
        'about:blank',
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] }
    );

    let stderr = '';
    const timer = setTimeout(() => {
      proc.kill('SIGKILL');
      reject(new Error(`Timed out waiting for Chrome DevTools port. stderr:\n${stderr}`));
    }, 15000);

    proc.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });

    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
      const m = stderr.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
      if (m) {
        clearTimeout(timer);
        resolve({ proc, port: Number(m[1]) });
      }
    });
  });
}

class CDPClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.exceptions = [];
    this.consoleErrors = [];
  }

  async connect() {
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', (e) => reject(e.error || new Error('CDP WS error')), {
        once: true,
      });
    });

    this.ws.addEventListener('message', (evt) => {
      const msg = JSON.parse(evt.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      } else if (msg.method === 'Runtime.exceptionThrown') {
        const details = msg.params?.exceptionDetails;
        this.exceptions.push(details?.exception?.description || details?.text || 'Uncaught exception');
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
        this.consoleErrors.push(
          (msg.params.args || []).map((a) => a.value || a.description || '').join(' ')
        );
      }
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'Eval error'
      );
    }
    return res.result?.value;
  }

  close() {
    try {
      this.ws.close();
    } catch (_e) {
      // ignore
    }
  }
}

async function runSmokeTest() {
  assert.ok(
    fs.existsSync(CHROME_PATH),
    `Google Chrome is required for the WebGL gate (not found at ${CHROME_PATH}; set CHROME_PATH to override).`
  );
  assert.ok(
    fs.existsSync(path.join(distDir, 'world.html')) &&
      fs.existsSync(path.join(distDir, 'world.bundle.js')),
    'world/dist/world.html and world/dist/world.bundle.js must be built before smoke test.'
  );

  const screenshotsDir = process.env.WORLD_SCREENSHOTS_DIR || null;
  if (screenshotsDir) {
    fs.mkdirSync(screenshotsDir, { recursive: true });
  }

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trackme-world-chrome-'));
  const { server, port: httpPort } = await startStaticServer(distDir);
  let chrome = null;
  let cdp = null;

  try {
    chrome = await launchHeadlessChrome(userDataDir);
    const targetsRes = await fetch(`http://127.0.0.1:${chrome.port}/json/list`);
    const targets = await targetsRes.json();
    const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
    assert.ok(pageTarget?.webSocketDebuggerUrl, 'Missing page WebSocket debugger URL');

    cdp = new CDPClient(pageTarget.webSocketDebuggerUrl);
    await cdp.connect();

    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });

    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `
        window.__hostMessages = [];
        window.TrackMeHost = {
          postMessage(json) {
            window.__hostMessages.push(JSON.parse(json));
          }
        };
      `,
    });

    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${httpPort}/world.html` });

    // Wait for window.TrackMeWorld bridge to attach
    let hasBridge = false;
    for (let i = 0; i < 40; i++) {
      hasBridge = await cdp.eval('Boolean(window.TrackMeWorld)');
      if (hasBridge) break;
      await sleep(100);
    }
    assert.ok(hasBridge, 'Expected window.TrackMeWorld to be registered after load');

    // Verify no frame renders and no 'ready' fires before host TrackMeWorld.init() (§3 gate)
    await sleep(300);
    const preInitMsgs = await cdp.eval('window.__hostMessages');
    const preInitInfo = await cdp.eval('window.__TrackMeWorldDebug.getRenderInfo()');
    assert.equal(preInitMsgs.length, 0, `Expected 0 host messages before init(), got ${JSON.stringify(preInitMsgs)}`);
    assert.equal(preInitInfo.calls, 0, `Expected 0 draw calls before init(), got ${preInitInfo.calls}`);

    // Configure deterministic mid-journey daytime state, then wait for 'ready'
    await cdp.eval(`(() => {
      window.TrackMeWorld.init({ quality: 'high', reduceMotion: true, lang: 'hi', strings: {} });
      window.TrackMeWorld.setSeason({ country: 'IN', month: 9 });
      window.TrackMeWorld.setTime({ hour: 15.5 });
      window.TrackMeWorld.setProgress({ minutes: 1400 });
      window.TrackMeWorld.setPeers([{ minutes: 350 }, { minutes: 2200 }]);
    })()`);

    // Wait up to 8s for 'ready' host message
    let readyMsg = null;
    for (let i = 0; i < 40; i++) {
      const msgs = await cdp.eval('window.__hostMessages');
      readyMsg = msgs.find((m) => m.type === 'ready');
      if (readyMsg) break;
      await sleep(200);
    }
    assert.ok(readyMsg, 'Expected TrackMeHost ready message within timeout');
    console.log(
      `[smoke] ready in ${readyMsg.firstFrameMs}ms, initial tier=${readyMsg.tier}`
    );

    // Ensure no DOM HUD elements exist besides <canvas id="world-canvas">
    const nonCanvasChildren = await cdp.eval(
      `Array.from(document.body.children).filter((el) => el.tagName !== 'SCRIPT' && el.id !== 'world-canvas').length`
    );
    assert.equal(nonCanvasChildren, 0, 'Expected zero HUD DOM nodes besides #world-canvas');

    const presetStats = {};
    for (const preset of ['home', 'bird', 'world', 'summit']) {
      await cdp.eval(`(() => {
        window.TrackMeWorld.camera({ preset: '${preset}' });
        window.__TrackMeWorldDebug.renderNow();
      })()`);
      const info = await cdp.eval('window.__TrackMeWorldDebug.getRenderInfo()');
      presetStats[preset] = info;
      assert.ok(info.calls > 0 && info.calls <= 40, `${preset} calls=${info.calls} exceeds <= 40`);
      assert.ok(
        info.triangles > 0 && info.triangles <= 250000,
        `${preset} triangles=${info.triangles} exceeds <= 250000`
      );
      if (screenshotsDir && ['home', 'bird', 'summit'].includes(preset)) {
        const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
        fs.writeFileSync(
          path.join(screenshotsDir, `preset-${preset}.png`),
          Buffer.from(shot.data, 'base64')
        );
      }
    }
    console.log('[smoke] preset stats (daytime + peers):', JSON.stringify(presetStats));

    // Also verify worst-case night + weather active draw calls stay <= 40 across presets
    await cdp.eval(`(() => {
      window.TrackMeWorld.setSeason({ country: 'JP', month: 11 });
      window.TrackMeWorld.setTime({ hour: 22.0 });
      window.__TrackMeWorldDebug.setWeather('snow');
    })()`);
    for (const preset of ['home', 'bird', 'world', 'summit']) {
      await cdp.eval(`(() => {
        window.TrackMeWorld.camera({ preset: '${preset}' });
        window.__TrackMeWorldDebug.renderNow();
      })()`);
      const info = await cdp.eval('window.__TrackMeWorldDebug.getRenderInfo()');
      assert.ok(
        info.calls > 0 && info.calls <= 40,
        `night ${preset} calls=${info.calls} exceeds <= 40`
      );
      assert.ok(
        info.triangles > 0 && info.triangles <= 250000,
        `night ${preset} triangles=${info.triangles} exceeds <= 250000`
      );
    }

    // Verify snapshot() returns a PNG data URL
    const snapUrl = await cdp.eval('window.TrackMeWorld.snapshot({ w: 640, h: 360 })');
    assert.ok(
      typeof snapUrl === 'string' && snapUrl.startsWith('data:image/png;base64,') && snapUrl.length > 500,
      'snapshot() did not return valid PNG data URL'
    );

    // Verify postcard snapshot({ w, h, checkpoint }) frames each checkpoint and restores camera (TASK-458)
    await cdp.eval(`(() => {
      window.TrackMeWorld.setSeason({ country: 'IN', month: 9 });
      window.TrackMeWorld.setTime({ hour: 10.5 });
      window.TrackMeWorld.camera({ preset: 'home' });
      window.__TrackMeWorldDebug.renderNow();
    })()`);
    const camBefore = await cdp.eval('window.__TrackMeWorldDebug.getCameraState()');
    const homePortrait = await cdp.eval('window.TrackMeWorld.snapshot({ w: 720, h: 900 })');
    const postcardDir = process.env.POSTCARD_SAMPLES_DIR || null;
    if (postcardDir) fs.mkdirSync(postcardDir, { recursive: true });
    for (const [label, cpArg] of [['lighthouse', "'lighthouse'"], ['sunflower-5', '5'], ['summit', "'summit'"]]) {
      const pcUrl = await cdp.eval(`window.TrackMeWorld.snapshot({ w: 720, h: 900, checkpoint: ${cpArg} })`);
      assert.ok(
        typeof pcUrl === 'string' && pcUrl.startsWith('data:image/png;base64,') && pcUrl.length > 2000,
        `postcard snapshot(${label}) invalid`
      );
      assert.notEqual(pcUrl, homePortrait, `postcard snapshot(${label}) should differ from default home camera`);
      if (postcardDir) {
        const b64 = pcUrl.slice('data:image/png;base64,'.length);
        fs.writeFileSync(path.join(postcardDir, `postcard-${label}.png`), Buffer.from(b64, 'base64'));
      }
    }
    const camAfter = await cdp.eval('window.__TrackMeWorldDebug.getCameraState()');
    assert.deepEqual(camAfter, camBefore, 'snapshot({ checkpoint }) must restore exact camera state');
    const badCheckpointErr = await cdp.eval(`
      window.TrackMeWorld.snapshot({ w: 720, h: 900, checkpoint: 'not-a-place' })
        .then(() => 'NO_ERROR', (e) => String(e && e.message || e))
    `);
    assert.ok(badCheckpointErr.includes('Unknown checkpoint'), `expected unknown checkpoint error, got ${badCheckpointErr}`);

    // Verify pause / resume
    await cdp.eval('window.TrackMeWorld.pause()');
    assert.equal(await cdp.eval('window.__TrackMeWorldDebug.getRenderInfo().paused'), true);
    await cdp.eval('window.TrackMeWorld.resume()');
    assert.equal(await cdp.eval('window.__TrackMeWorldDebug.getRenderInfo().paused'), false);

    // Verify replayTrip fires crossed event (with reduceMotion: true -> immediate completion)
    await cdp.eval(`(() => {
      window.__hostMessages.length = 0;
      window.TrackMeWorld.replayTrip({ fromMinutes: 0, toMinutes: 15 });
      window.__TrackMeWorldDebug.renderNow();
    })()`);
    const crossedMsg = await cdp.eval(
      `window.__hostMessages.find((m) => m.type === 'crossed')`
    );
    assert.deepEqual(crossedMsg, { type: 'crossed', ids: ['lighthouse'] });

    // Verify skipping an active replayTrip via setProgress({ minutes: to }) emits crossed
    await cdp.eval(`(() => {
      window.TrackMeWorld.init({ quality: 'high', reduceMotion: false });
      window.__hostMessages.length = 0;
      window.TrackMeWorld.replayTrip({ fromMinutes: 0, toMinutes: 15 });
      window.TrackMeWorld.setProgress({ minutes: 15 });
      window.__TrackMeWorldDebug.renderNow();
    })()`);
    const skippedCrossed = await cdp.eval(
      `window.__hostMessages.filter((m) => m.type === 'crossed')`
    );
    assert.deepEqual(skippedCrossed, [{ type: 'crossed', ids: ['lighthouse'] }]);

    // Restore reduceMotion: true and verify WebGL context-loss & restore
    await cdp.eval(`window.TrackMeWorld.init({ quality: 'high', reduceMotion: true })`);
    const loseSupported = await cdp.eval(`(() => {
      const c = document.getElementById('world-canvas');
      const gl = c.getContext('webgl2') || c.getContext('webgl');
      const ext = gl && gl.getExtension('WEBGL_lose_context');
      if (!ext) return false;
      window.__hostMessages.length = 0;
      window.__loseExt = ext;
      ext.loseContext();
      return true;
    })()`);
    if (loseSupported) {
      await sleep(150);
      assert.equal(
        await cdp.eval('window.__TrackMeWorldDebug.getRenderInfo().contextLost'),
        true,
        'Expected contextLost=true after loseContext()'
      );
      await cdp.eval('window.__loseExt.restoreContext()');
      await sleep(300);
      const msgs = await cdp.eval('window.__hostMessages');
      assert.ok(msgs.some((m) => m.type === 'contextLost'), 'Expected contextLost host event');
      assert.ok(
        msgs.some((m) => m.type === 'contextRestored'),
        'Expected contextRestored host event'
      );
      assert.equal(
        await cdp.eval('window.__TrackMeWorldDebug.getRenderInfo().contextLost'),
        false,
        'Expected contextLost=false after restoreContext()'
      );
    }

    assert.deepEqual(cdp.exceptions, [], `Uncaught page exceptions: ${cdp.exceptions.join('; ')}`);
    assert.deepEqual(
      cdp.consoleErrors,
      [],
      `Console errors: ${cdp.consoleErrors.join('; ')}`
    );
    console.log('[smoke] ALL CHECKS PASSED (presets, night+weather, snapshot, pause/resume, replayTrip, context-loss)');
  } finally {
    cdp?.close();
    if (chrome?.proc && chrome.proc.exitCode === null) {
      await new Promise((resolve) => {
        const t = setTimeout(() => {
          try {
            chrome.proc.kill('SIGKILL');
          } catch (_e) {}
          resolve();
        }, 1500);
        chrome.proc.once('exit', () => {
          clearTimeout(t);
          resolve();
        });
        try {
          chrome.proc.kill('SIGTERM');
        } catch (_e) {
          clearTimeout(t);
          resolve();
        }
      });
    }
    server.closeAllConnections?.();
    await new Promise((resolve) => {
      const t = setTimeout(resolve, 500);
      server.close(() => {
        clearTimeout(t);
        resolve();
      });
    });
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch (_e) {
      // ignore temp cleanup races on macOS
    }
  }
}

runSmokeTest().catch((err) => {
  console.error(err);
  process.exit(1);
});
