import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SEASON, seasonKey } from '../src/math.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const worldDir = path.resolve(__dirname, '..');
const distDir = path.join(worldDir, 'dist');
const fallbackDir = path.join(worldDir, 'fallback');
const CHROME_PATH =
  process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const CWEBP_PATH = process.env.CWEBP_PATH || 'cwebp';

const SEASON_REP_INPUT = {
  winterSnow: { country: 'US', month: 0 },
  winterMild: { country: 'IN', month: 0 },
  spring: { country: 'US', month: 3 },
  summer: { country: 'US', month: 6 },
  heat: { country: 'IN', month: 3 },
  monsoon: { country: 'IN', month: 6 },
  autumn: { country: 'US', month: 9 },
  autumnDry: { country: 'IN', month: 9 },
};

const TARGETS = [
  { name: 'android', width: 1080, height: 1920, dpr: 3, quality: 74, outDir: path.join(fallbackDir, 'android') },
  { name: 'ios', width: 1290, height: 2796, dpr: 3, quality: 70, outDir: path.join(fallbackDir, 'ios') },
];

const TIME_SLOTS = [
  { id: 'day', hour: 10.5 },
  { id: 'night', hour: 22.5 },
];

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
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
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
        '--window-size=430,932',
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
    } catch (_e) {}
  }
}

function buildManifest() {
  const seasonIds = Object.keys(SEASON);
  const countries = {};
  for (const c of ['IN', 'BR', 'PH', 'ID', 'ZZ']) {
    countries[c] = Array.from({ length: 12 }, (_, month) => seasonKey(c, month, 'auto'));
  }
  const frames = {};
  for (const s of seasonIds) {
    frames[s] = { day: `${s}-day.webp`, night: `${s}-night.webp` };
  }
  return {
    version: 1,
    camera: 'home',
    defaultCountry: 'ZZ',
    seasons: seasonIds,
    countries,
    dayBounds: {
      default: { sunriseHour: 5.8, sunsetHour: 18.7 },
      winter: { sunriseHour: 6.8, sunsetHour: 17.6 },
    },
    frames,
  };
}

async function renderAll() {
  const overrideQuality = process.env.FALLBACK_WEBP_QUALITY ? Number(process.env.FALLBACK_WEBP_QUALITY) : null;
  const reduceMotion = process.env.FALLBACK_REDUCE_MOTION !== 'false';
  const mode = process.env.FALLBACK_MODE || 'home';
  assert.ok(fs.existsSync(CHROME_PATH), `Chrome missing at ${CHROME_PATH}`);
  assert.ok(fs.existsSync(path.join(distDir, 'world.bundle.js')), 'Build world bundle first');

  const manifest = buildManifest();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trackme-fallback-'));
  const tmpPngDir = fs.mkdtempSync(path.join(os.tmpdir(), 'trackme-fallback-png-'));
  const { server, port: httpPort } = await startStaticServer(distDir);
  let chrome = null;
  let cdp = null;

  try {
    chrome = await launchHeadlessChrome(userDataDir);
    const targetsRes = await fetch(`http://127.0.0.1:${chrome.port}/json/list`);
    const targets = await targetsRes.json();
    const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
    cdp = new CDPClient(pageTarget.webSocketDebuggerUrl);
    await cdp.connect();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `
        window.__hostMessages = [];
        window.TrackMeHost = {
          postMessage(json) { window.__hostMessages.push(JSON.parse(json)); }
        };
      `,
    });

    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${httpPort}/world.html` });
    for (let i = 0; i < 40; i++) {
      if (await cdp.eval('Boolean(window.TrackMeWorld)')) break;
      await sleep(100);
    }

    await cdp.eval(`(() => {
      window.TrackMeWorld.init({ dpr: 3, quality: 'high', reduceMotion: ${reduceMotion}, lang: 'en', strings: {} });
      window.TrackMeWorld.setProgress({ minutes: 0 });
      window.TrackMeWorld.setPeers([]);
      window.TrackMeWorld.camera({ preset: 'home' });
    })()`);

    for (let i = 0; i < 40; i++) {
      if (await cdp.eval("window.__hostMessages.some((m) => m.type === 'ready')")) break;
      await sleep(150);
    }

    if (mode === 'checkpoints') {
      const cpData = JSON.parse(fs.readFileSync(path.join(worldDir, 'data', 'checkpoints.json'), 'utf8'));
      const width = Number(process.env.CHECKPOINT_WIDTH || 360);
      const height = Number(process.env.CHECKPOINT_HEIGHT || 450);
      const quality = overrideQuality ?? 68;
      const outDir = path.join(fallbackDir, 'checkpoints');
      fs.mkdirSync(outDir, { recursive: true });
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width,
        height,
        deviceScaleFactor: 1,
        mobile: true,
      });
      await cdp.eval(`window.TrackMeWorld.init({ dpr: 1, quality: 'high', reduceMotion: true, lang: 'en', strings: {} })`);
      await cdp.eval(`window.TrackMeWorld.setSeason({ country: 'US', month: 3 }); window.TrackMeWorld.setTime({ hour: 10.5 }); window.TrackMeWorld.setPeers([]);`);
      let totalBytes = 0;
      const sizes = [];
      for (const cp of cpData.checkpoints) {
        const dataUrl = await cdp.eval(`(async () => {
          window.TrackMeWorld.setProgress({ minutes: ${cp.minutes} });
          return await window.TrackMeWorld.snapshot({ w: ${width}, h: ${height}, checkpoint: ${JSON.stringify(cp.id)} });
        })()`);
        assert.ok(typeof dataUrl === 'string' && dataUrl.startsWith('data:image/png;base64,'), `Invalid snapshot for ${cp.id}`);
        const pngPath = path.join(tmpPngDir, `cp-${cp.id}.png`);
        const webpPath = path.join(outDir, `${cp.id}.webp`);
        fs.writeFileSync(pngPath, Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64'));
        execFileSync(CWEBP_PATH, ['-quiet', '-q', String(quality), '-m', '6', pngPath, '-o', webpPath]);
        const bytes = fs.statSync(webpPath).size;
        totalBytes += bytes;
        sizes.push(`${cp.id}=${(bytes / 1024).toFixed(1)}KB`);
      }
      console.log(`[fallback:checkpoints] rendered ${cpData.checkpoints.length} frames (${width}x${height} q${quality}) -> ${(totalBytes / 1024).toFixed(1)} KB total`);
      console.log(sizes.join(', '));
      return;
    }

    for (const target of TARGETS) {
      const targetQuality = overrideQuality ?? target.quality;
      fs.mkdirSync(target.outDir, { recursive: true });
      const cssW = Math.round(target.width / target.dpr);
      const cssH = Math.round(target.height / target.dpr);
      await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: cssW,
        height: cssH,
        deviceScaleFactor: target.dpr,
        mobile: true,
      });
      await cdp.eval(`window.TrackMeWorld.init({ dpr: ${target.dpr}, quality: 'high', reduceMotion: ${reduceMotion}, lang: 'en', strings: {} })`);
      let totalBytes = 0;
      for (const [seasonId, input] of Object.entries(SEASON_REP_INPUT)) {
        assert.equal(seasonKey(input.country, input.month, 'auto'), seasonId, `Mismatch for ${seasonId}`);
        for (const slot of TIME_SLOTS) {
          await cdp.eval(`(() => {
            window.TrackMeWorld.setSeason({ country: '${input.country}', month: ${input.month} });
            window.TrackMeWorld.setTime({ hour: ${slot.hour} });
            window.TrackMeWorld.setProgress({ minutes: 0 });
            window.TrackMeWorld.camera({ preset: 'home' });
            window.__TrackMeWorldDebug.renderNow();
          })()`);
          await sleep(60);
          const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
          const pngPath = path.join(tmpPngDir, `${target.name}-${seasonId}-${slot.id}.png`);
          const webpPath = path.join(target.outDir, `${seasonId}-${slot.id}.webp`);
          fs.writeFileSync(pngPath, Buffer.from(shot.data, 'base64'));
          execFileSync(CWEBP_PATH, ['-quiet', '-q', String(targetQuality), '-m', '6', pngPath, '-o', webpPath]);
          totalBytes += fs.statSync(webpPath).size;
        }
      }
      const targetManifest = {
        ...manifest,
        webpQuality: targetQuality,
        size: { width: target.width, height: target.height },
      };
      const manifestPath = path.join(target.outDir, 'fallback-manifest.json');
      fs.writeFileSync(manifestPath, `${JSON.stringify(targetManifest, null, 2)}\n`, 'utf8');
      totalBytes += fs.statSync(manifestPath).size;
      console.log(`[fallback:${target.name}] rendered ${Object.keys(SEASON_REP_INPUT).length * TIME_SLOTS.length} frames -> ${(totalBytes / 1024).toFixed(1)} KB total`);
    }
  } finally {
    cdp?.close();
    try { chrome?.proc?.kill('SIGKILL'); } catch {}
    server.closeAllConnections?.();
    server.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
    fs.rmSync(tmpPngDir, { recursive: true, force: true });
  }
}

renderAll().catch((err) => {
  console.error(err);
  process.exit(1);
});
