import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { run } from '../src/run.js';
import { clock, created, fakeFetch, networkError, response } from './helpers.js';

const root = fileURLToPath(new URL('../.tmp/', import.meta.url));
mkdirSync(root, { recursive: true });
const scratch = mkdtempSync(join(root, 'run-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

const tokenEnv = { INPUT_TOKEN: 'ddt_secret', INPUT_SITES: 'example.com', INPUT_STATUS: 'success' };
const oidcEnv = {
  INPUT_TEAM: 'team_abc',
  INPUT_SITES: 'example.com',
  INPUT_STATUS: 'success',
  ACTIONS_ID_TOKEN_REQUEST_URL: 'https://gh.example/token?api-version=2',
  ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'request-token',
};

async function go(env, fetch = fakeFetch(created())) {
  const time = clock();
  let out = '';
  const code = await run({ env, fetch, sleep: time.sleep, now: time.now, write: (text) => (out += text) });
  return { code, out, lines: out.split('\n').filter(Boolean), fetch };
}

test('logs a change and sets the event-id output', async () => {
  const GITHUB_OUTPUT = join(scratch, 'output');
  const { code, out } = await go({ ...tokenEnv, GITHUB_OUTPUT });
  assert.equal(code, 0);
  assert.match(out, /chg_abc123/);
  assert.equal(readFileSync(GITHUB_OUTPUT, 'utf8'), 'event-id=chg_abc123\n');
});

test('masks a deploy token before printing anything else, and never prints it again', async () => {
  const echo = fakeFetch(response(422, { message: 'Nope.' }));
  const { lines, out } = await go(tokenEnv, echo);
  assert.equal(lines[0], '::add-mask::ddt_secret');
  assert.equal(out.split('ddt_secret').length, 2);
});

test('asks GitHub for a token for this team, and masks every one', async () => {
  let n = 0;
  const fetch = fakeFetch((url) => {
    if (url.startsWith('https://gh.example/')) return response(200, { value: `jwt-${++n}` });
    return n === 1 ? response(500) : created();
  });
  const { code, lines, out } = await go(oidcEnv, fetch);
  assert.equal(code, 0);
  assert.equal(
    fetch.calls[0].url,
    'https://gh.example/token?api-version=2&audience=https%3A%2F%2Fapi.domaindash.io%2Fteams%2Fteam_abc',
  );
  assert.equal(fetch.calls[0].init.headers.Authorization, 'Bearer request-token');
  assert.equal(fetch.calls[0].init.redirect, 'manual');
  assert.equal(fetch.calls[1].url, 'https://api.domaindash.io/v1/events');
  assert.deepEqual(fetch.calls.filter((c) => c.init.method === 'POST').map((c) => c.init.headers.Authorization), ['Bearer jwt-1', 'Bearer jwt-2']);
  assert.equal(lines[0], '::add-mask::jwt-1');
  assert.ok(lines.includes('::add-mask::jwt-2'));
  for (const secret of ['jwt-1', 'jwt-2']) assert.equal(out.split(secret).length, 2);
  assert.doesNotMatch(out, /request-token/);
});

test('says so when GitHub gives no token', async () => {
  const refused = await go(oidcEnv, fakeFetch(response(403, { message: 'no' })));
  assert.match(refused.out, /^::warning::.*GitHub.*403/);
  assert.equal(refused.fetch.calls.length, 1);
  const empty = await go(oidcEnv, fakeFetch(response(200, {})));
  assert.match(empty.out, /^::warning::.*GitHub/);
});

test('warns about sites that are not on the team', async () => {
  const { code, out } = await go({ ...tokenEnv, 'INPUT_FAIL-ON-ERROR': 'true' }, fakeFetch(created({ unknown_sites: ['a.example', 'b\n::error::x'] })));
  assert.equal(code, 0);
  assert.match(out, /::warning::.*a\.example, b ::error::x/);
  assert.doesNotMatch(out, /^::error/m);
});

test('a skipped deployment sends nothing and passes', async () => {
  const { code, out, fetch } = await go({ ...tokenEnv, INPUT_STATUS: 'skipped', 'INPUT_FAIL-ON-ERROR': 'true' });
  assert.equal(code, 0);
  assert.match(out, /::notice::.*skipped/);
  assert.equal(fetch.calls.length, 0);
});

const failures = {
  'a missing input': [{ INPUT_TOKEN: 'ddt_secret' }, undefined],
  'an unknown status': [{ ...tokenEnv, INPUT_STATUS: 'maybe' }, undefined],
  'no id-token permission': [{ INPUT_TEAM: 't', INPUT_SITES: 'example.com', INPUT_STATUS: 'success' }, undefined],
  'a blank status': [{ ...tokenEnv, INPUT_STATUS: '' }, undefined],
  'a bad api-url': [{ ...tokenEnv, 'INPUT_API-URL': 'http://example.test' }, undefined],
  'a refused token': [tokenEnv, fakeFetch(response(401, { message: 'That token was revoked.' }))],
  'an unreachable server': [tokenEnv, fakeFetch(networkError())],
  'an output file that cannot be written': [{ ...tokenEnv, GITHUB_OUTPUT: join(scratch, 'missing', 'output') }, undefined],
  'a bug in the action': [tokenEnv, fakeFetch(() => ({ status: 201, text: async () => '{}', get headers() { throw new RangeError('ddt_secret'); } }))],
};

for (const [name, [env, fetch]] of Object.entries(failures)) {
  test(`${name}: warns and passes, or fails with fail-on-error`, async () => {
    const soft = await go(env, fetch);
    assert.equal(soft.code, 0);
    assert.match(soft.out, /^::warning::/m);
    const hard = await go({ ...env, 'INPUT_FAIL-ON-ERROR': 'true' }, fetch);
    assert.equal(hard.code, 1);
    assert.match(hard.out, /^::error::/m);
    for (const { out } of [soft, hard]) assert.equal(out.split('ddt_secret').length, out.includes('::add-mask::') ? 2 : 1);
  });
}

test('a 401 shows the message from the server', async () => {
  const { out } = await go(tokenEnv, fakeFetch(response(401, { message: 'That token was revoked.' })));
  assert.match(out, /That token was revoked\./);
});

test('workflow commands escape %, carriage returns and new lines', async () => {
  const status = await go({ ...tokenEnv, INPUT_STATUS: 'a%0A\r\n::error::b' });
  assert.equal(status.lines.length, 2);
  assert.ok(status.lines[1].startsWith('::warning::'));
  assert.ok(status.lines[1].includes('%250A'));
  const message = await go(tokenEnv, fakeFetch(response(401, { message: '100%\n::stop-commands::x' })));
  assert.equal(message.lines.length, 2);
  assert.ok(message.lines[1].includes('100%25 ::stop-commands::x'));
});

test('each run makes its own idempotency key', async () => {
  const first = await go(tokenEnv);
  const second = await go(tokenEnv);
  const keys = [first, second].map((r) => r.fetch.calls[0].init.headers['Idempotency-Key']);
  assert.match(keys[0], /^[0-9a-f-]{36}$/);
  assert.notEqual(keys[0], keys[1]);
});

test('once the change is logged, odd site entries cannot undo that', async () => {
  const GITHUB_OUTPUT = join(scratch, 'logged');
  const odd = fakeFetch(created({ unknown_sites: [{ toString: 1 }, 5, null, 'a.example'] }));
  const { code, out } = await go({ ...tokenEnv, GITHUB_OUTPUT, 'INPUT_FAIL-ON-ERROR': 'true' }, odd);
  assert.equal(code, 0);
  assert.equal(readFileSync(GITHUB_OUTPUT, 'utf8'), 'event-id=chg_abc123\n');
  assert.match(out, /::warning::.*: a\.example$/m);
  assert.doesNotMatch(out, /may not have been logged/);
});

test('a fault after logging says the change was logged, and the output is already set', async () => {
  const GITHUB_OUTPUT = join(scratch, 'late-fault');
  let out = '';
  const write = (text) => {
    if (text.startsWith('Logged')) throw new Error('broken pipe');
    out += text;
  };
  const code = await run({ env: { ...tokenEnv, GITHUB_OUTPUT }, fetch: fakeFetch(created()), write });
  assert.equal(code, 0);
  assert.equal(readFileSync(GITHUB_OUTPUT, 'utf8'), 'event-id=chg_abc123\n');
  assert.match(out, /::warning::The change was logged, but/);
  assert.doesNotMatch(out, /may not have been logged/);
});

test('time limits ignore changes to the wall clock', async (t) => {
  const time = clock(0);
  t.mock.method(performance, 'now', time.now);
  let wall = 0;
  t.mock.method(Date, 'now', () => (wall += 3_600_000));
  const fetch = fakeFetch(response(500));
  const code = await run({ env: tokenEnv, fetch, sleep: time.sleep, write: () => {} });
  assert.equal(code, 0);
  assert.deepEqual(time.sleeps, [1000, 2000, 4000, 8000, 8000]);
});

test('masks a token with whitespace as a whole and part by part', async () => {
  const { lines, fetch } = await go({ ...tokenEnv, INPUT_TOKEN: 'ddt_one\nddt_two' });
  assert.deepEqual(lines.slice(0, 3), ['::add-mask::ddt_one%0Addt_two', '::add-mask::ddt_one', '::add-mask::ddt_two']);
  assert.equal(lines.filter((line) => line.includes('ddt_')).length, 3);
  assert.equal(fetch.calls.length, 0);
});
