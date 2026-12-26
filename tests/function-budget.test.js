const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { check } = require('../scripts/check-function-budget');

test('dynamic routes count once, function internals never count, and slot 13 fails', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trackme-functions-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.throws(() => check(dir), /Unexpected function count/);
  fs.mkdirSync(path.join(dir, 'group'));
  fs.writeFileSync(path.join(dir, 'group/[...action].ts'), '');
  for (let i = 0; i < 11; i++) fs.writeFileSync(path.join(dir, i + '.js'), '');
  assert.equal(check(dir).length, 12);
  fs.writeFileSync(path.join(dir, 'extra.ts'), '');
  assert.throws(() => check(dir), /Unexpected function count/);
  fs.mkdirSync(path.join(dir, 'group/router.func/nested.func'), { recursive: true });
  assert.deepEqual(check(dir, true), ['group/router.func']);
});
