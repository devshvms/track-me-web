// No framework: each supported file in api/ can create a Vercel Function.
// https://vercel.com/docs/functions/runtimes
const fs = require('node:fs');
const path = require('node:path');
const LIMIT = 12;

function inventory(dir, built = false) {
  const routes = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const name = entry.name;
    const file = path.join(dir, name);
    if (built && name.endsWith('.func')) {
      routes.push(name);
    } else if (entry.isDirectory()) {
      for (const child of inventory(file, built)) routes.push(path.join(name, child));
    } else if (!built && name !== '.DS_Store') {
      // Count even unknown extensions conservatively. Helpers belong in lib/.
      routes.push(name);
    }
  }
  return routes.sort();
}

function check(dir, built = false) {
  const routes = inventory(dir, built);
  const count = routes.length;
  console.log(`Vercel ${built ? 'build' : 'source'}: ${count}/${LIMIT} function slots, ${LIMIT - count} remaining`);
  if (!count || count > LIMIT) {
    throw new Error(`Unexpected function count in ${dir}. Reuse an existing route or move helpers to lib/.\n${routes.join('\n')}`);
  }
  return routes;
}

if (require.main === module) {
  const root = path.resolve(__dirname, '..');
  const routes = check(path.join(root, 'api'));
  if (process.argv.includes('--built')) {
    const built = check(path.join(root, '.vercel/output/functions'), true);
    const expected = routes.map(file => 'api/' + file.replace(/\.[^.]+$/, '.func')).sort();
    if (JSON.stringify(expected) !== JSON.stringify(built)) {
      throw new Error('Review generated routes before deployment: ' + built.join(', '));
    }
  }
}
module.exports = { check };
