import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import trackActionHandler, {
  VIEWER_VISIBLE_FIELDS,
  extractTrackAction,
} from '../api/track/[sessionId]/[action]';

type TestCase = { name: string; fn: () => void | Promise<void> };
const tests: TestCase[] = [];

function test(name: string, fn: () => void | Promise<void>) {
  tests.push({ name, fn });
}

function fakeResponse() {
  const captured: any = { statusCode: null, body: null, headers: {} as Record<string, string> };
  return {
    captured,
    setHeader(name: string, value: string) {
      captured.headers[name] = value;
      return this;
    },
    status(code: number) {
      captured.statusCode = code;
      return {
        json(body: any) {
          captured.body = body;
          return body;
        },
      };
    },
  };
}

function countTsFiles(dir: string): number {
  let count = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      count += countTsFiles(fullPath);
    } else if (entry.isFile() && entry.name.endsWith('.ts')) {
      count += 1;
    }
  }
  return count;
}

test('extractTrackAction resolves action from query.action and query["...action"]', () => {
  assert.strictEqual(extractTrackAction({ query: { action: 'location' } } as any), 'location');
  assert.strictEqual(extractTrackAction({ query: { action: 'ping' } } as any), 'ping');
  assert.strictEqual(extractTrackAction({ query: { action: 'stop' } } as any), 'stop');
  assert.strictEqual(extractTrackAction({ query: { '...action': 'location' } } as any), 'location');
  assert.strictEqual(extractTrackAction({ query: { action: ['ping'] } } as any), 'ping');
});

test('extractTrackAction resolves URL fallback and rejects multi-segment or nested paths', () => {
  assert.strictEqual(
    extractTrackAction({ query: {}, url: '/api/track/abc-123/location?v=1' } as any),
    'location',
  );
  assert.strictEqual(
    extractTrackAction({ query: { action: ['location', 'extra'] } } as any),
    undefined,
  );
  assert.strictEqual(
    extractTrackAction({ query: {}, url: '/api/track/abc-123/location/extra' } as any),
    undefined,
  );
  assert.strictEqual(
    extractTrackAction({ query: {}, url: '/api/other/abc-123/location' } as any),
    undefined,
  );
  assert.strictEqual(extractTrackAction({ query: { action: '   ' } } as any), undefined);
});

test('trackActionHandler dispatches location, ping, stop, and returns 404 on unknown actions', async () => {
  const locRes = fakeResponse();
  await trackActionHandler(
    { method: 'GET', query: { action: 'location' } } as any,
    locRes as any,
  );
  assert.strictEqual(locRes.captured.statusCode, 400);
  assert.deepStrictEqual(locRes.captured.body, { error: 'Missing or invalid sessionId' });

  const pingRes = fakeResponse();
  await trackActionHandler(
    { method: 'GET', query: { action: 'ping', sessionId: 's1' } } as any,
    pingRes as any,
  );
  assert.strictEqual(pingRes.captured.statusCode, 405);
  assert.deepStrictEqual(pingRes.captured.body, { error: 'Method Not Allowed' });

  const stopRes = fakeResponse();
  await trackActionHandler(
    { method: 'GET', query: { action: 'stop', sessionId: 's1' } } as any,
    stopRes as any,
  );
  assert.strictEqual(stopRes.captured.statusCode, 405);
  assert.deepStrictEqual(stopRes.captured.body, { error: 'Method Not Allowed' });

  for (const query of [{ action: 'unknown', sessionId: 's1' }, { sessionId: 's1' }]) {
    const unknownRes = fakeResponse();
    await trackActionHandler(
      { method: 'GET', query } as any,
      unknownRes as any,
    );
    assert.strictEqual(unknownRes.captured.statusCode, 404);
    assert.deepStrictEqual(unknownRes.captured.body, { error: 'Not Found' });
  }
});

test('unknown action log never leaks session link or query values', async () => {
  const originalError = console.error;
  const logged: string[] = [];
  console.error = (...args: unknown[]) => {
    logged.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
  };
  try {
    const res = fakeResponse();
    await trackActionHandler(
      {
        method: 'GET',
        url: '/api/track/secret-session-link-123/bogus?token=super-secret-query',
        query: { sessionId: 'secret-session-link-123', action: 'bogus', token: 'super-secret-query' },
      } as any,
      res as any,
    );
    assert.strictEqual(res.captured.statusCode, 404);
    assert.deepStrictEqual(res.captured.body, { error: 'Not Found' });
    const joined = logged.join('\n');
    assert.ok(!joined.includes('secret-session-link-123'), `Session id leaked into logs: ${joined}`);
    assert.ok(!joined.includes('super-secret-query'), `Query value leaked into logs: ${joined}`);
    assert.strictEqual(logged.length, 1);
    assert.strictEqual(logged[0], 'Unmatched track session action route');
  } finally {
    console.error = originalError;
  }
});

test('re-exports VIEWER_VISIBLE_FIELDS and keeps Vercel Hobby API count at 7 <= 12', () => {
  const fields = [...VIEWER_VISIBLE_FIELDS] as string[];
  assert.ok(fields.includes('path'));
  assert.ok(!fields.includes('ownerUid'));
  assert.ok(!fields.includes('ownerEmail'));

  const apiDir = path.resolve(__dirname, '../api');
  const functionCount = countTsFiles(apiDir);
  assert.ok(functionCount <= 12, `Vercel Hobby cap exceeded: ${functionCount} > 12`);
  assert.strictEqual(functionCount, 7, `Expected 7 API functions after TASK-402 consolidation, got ${functionCount}`);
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

  process.stdout.write(`\ntrack-action-router: ${passed} passed, ${failures.length} failed\n`);
  if (failures.length > 0) {
    for (const f of failures) process.stderr.write(`  - ${f}\n`);
    process.exit(1);
  }
}

main();
