import esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

async function build() {
  const worldDir = path.dirname(fileURLToPath(import.meta.url));
  const distDir = path.join(worldDir, 'dist');
  fs.mkdirSync(distDir, { recursive: true });

  await esbuild.build({
    entryPoints: [path.join(worldDir, 'src', 'main.js')],
    bundle: true,
    minify: true,
    format: 'iife',
    target: ['es2020', 'chrome87', 'safari14'],
    outfile: path.join(distDir, 'world.bundle.js'),
  });

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover">
<title>TrackMe World</title>
<style>
html, body {
  margin: 0;
  padding: 0;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: #9cc3e0;
}
#world-canvas {
  display: block;
  width: 100%;
  height: 100%;
  touch-action: none;
  user-select: none;
  -webkit-user-select: none;
}
</style>
</head>
<body>
<canvas id="world-canvas" aria-hidden="true"></canvas>
<script src="./world.bundle.js"></script>
</body>
</html>
`;

  fs.writeFileSync(path.join(distDir, 'world.html'), html, 'utf8');

  const bundleBytes = fs.statSync(path.join(distDir, 'world.bundle.js')).size;
  const htmlBytes = fs.statSync(path.join(distDir, 'world.html')).size;
  console.log(`Built world/dist/world.bundle.js (${(bundleBytes / 1024).toFixed(1)} KB) and world/dist/world.html (${htmlBytes} B)`);
}

build().catch((err) => {
  console.error(err);
  process.exit(1);
});
