import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RequestFailure, send } from '../src/send.js';
import { clock, created, fakeFetch, networkError, response } from './helpers.js';

function deliver(fetch, { time = clock(), token = 'tok', ...rest } = {}) {
  return send({
    url: 'https://api.example.test/v1/events',
    token,
    body: { type: 'deployment' },
    key: 'key-1',
    fetch,
    sleep: time.sleep,
    now: time.now,
    ...rest,
  });
}

const limited = (retryAfter, status = 429) =>
  response(status, { message: 'Too many requests.' }, retryAfter === undefined ? {} : { 'Retry-After': retryAfter });

test('sends the change once and reads the wrapped answer', async () => {
  const fetch = fakeFetch(created({ unknown_sites: ['nope.example'] }));
  const result = await deliver(fetch);
  assert.deepEqual(result, { ok: true, status: 201, id: 'chg_abc123', unknownSites: ['nope.example'], message: '' });
  const [{ url, init }] = fetch.calls;
  assert.equal(url, 'https://api.example.test/v1/events');
  assert.equal(init.method, 'POST');
  assert.equal(init.redirect, 'manual');
  assert.equal(init.headers.Authorization, 'Bearer tok');
  assert.equal(init.headers['Idempotency-Key'], 'key-1');
  assert.equal(init.headers['Content-Type'], 'application/json');
  assert.equal(init.headers.Accept, 'application/json');
  assert.deepEqual(JSON.parse(init.body), { type: 'deployment' });
});

test('a replayed 200 counts as logged', async () => {
  const result = await deliver(fakeFetch(response(200, { data: { id: 'chg_old', unknown_sites: [] } })));
  assert.equal(result.ok, true);
  assert.equal(result.id, 'chg_old');
});

test('retries network errors, 429 and 5xx with the same key and a new token each time', async () => {
  const fetch = fakeFetch(networkError(), limited(), response(502, '<html>'), created());
  let tokens = 0;
  const result = await deliver(fetch, { token: async () => `tok-${++tokens}` });
  assert.equal(result.ok, true);
  assert.deepEqual(fetch.calls.map((c) => c.init.headers['Idempotency-Key']), ['key-1', 'key-1', 'key-1', 'key-1']);
  assert.deepEqual(fetch.calls.map((c) => c.init.headers.Authorization), ['Bearer tok-1', 'Bearer tok-2', 'Bearer tok-3', 'Bearer tok-4']);
});

test('gives up within 30 seconds when the server never answers properly', async () => {
  const time = clock();
  const fetch = fakeFetch(response(500, { message: 'Server error' }));
  const result = await deliver(fetch, { time });
  assert.equal(result.ok, false);
  assert.equal(result.status, 500);
  assert.match(result.message, /500/);
  assert.ok(time.elapsed() < 30_000);
  assert.ok(fetch.calls.length > 2);
});

test('slow failures count towards the 30 seconds', async () => {
  const time = clock();
  const fetch = fakeFetch(() => {
    time.advance(10_000);
    throw networkError();
  });
  const result = await deliver(fetch, { time });
  assert.equal(result.ok, false);
  assert.equal(result.status, 0);
  assert.match(result.message, /ECONNRESET/);
  assert.equal(fetch.calls.length, 3);
  assert.ok(time.elapsed() <= 33_000);
});

for (const status of [401, 403, 422, 404, 302]) {
  test(`does not retry a ${status}`, async () => {
    const fetch = fakeFetch(response(status, { message: 'The token has expired.' }, { Location: 'https://elsewhere.test' }));
    const result = await deliver(fetch);
    assert.equal(fetch.calls.length, 1);
    assert.equal(result.ok, false);
    assert.equal(result.status, status);
    assert.match(result.message, status === 302 ? /redirect.*`api-url`/ : /The token has expired\./);
  });
}

test('shows the field errors of a 422, on one line and bounded', async () => {
  const errors = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`sites.${i}`, [`Bad\nsite ${'x'.repeat(500)}`]]));
  const { message } = await deliver(fakeFetch(response(422, { message: 'Invalid.\r\n::error::no', errors })));
  assert.match(message, /sites\.0: Bad site/);
  assert.doesNotMatch(message, /[\r\n]/);
  assert.ok(message.length < 1500, String(message.length));
});

test('a success without a usable id is not a success', async () => {
  for (const body of ['<html>', { data: {} }, { data: { id: 'chg_1\nevil=1' } }, { id: 'chg_unwrapped' }]) {
    const result = await deliver(fakeFetch(response(201, body)));
    assert.equal(result.ok, false);
    assert.equal(result.id, '');
  }
});

test('waits as long as a short Retry-After asks', async () => {
  const time = clock();
  await deliver(fakeFetch(limited('5'), created()), { time });
  assert.deepEqual(time.sleeps, [5000]);
});

test('waits past 30 seconds when the server asks and it fits in 90', async () => {
  for (const status of [429, 503]) {
    const time = clock();
    const result = await deliver(fakeFetch(limited('60', status), created()), { time });
    assert.equal(result.ok, true);
    assert.deepEqual(time.sleeps, [60_000]);
  }
});

test('stops at once when the wait asked for would not fit', async () => {
  for (const retryAfter of ['90', '43200', '999999999999999999999']) {
    const time = clock();
    const fetch = fakeFetch(limited(retryAfter));
    const result = await deliver(fetch, { time });
    assert.equal(result.ok, false);
    assert.equal(fetch.calls.length, 1);
    assert.deepEqual(time.sleeps, []);
    assert.match(result.message, /wait/);
    assert.match(result.message, /Too many requests\./);
  }
});

test('never goes past 90 seconds, however often the server asks', async () => {
  const time = clock();
  const fetch = fakeFetch(() => {
    time.advance(2000);
    return limited('40', 503);
  });
  const result = await deliver(fetch, { time });
  assert.equal(result.ok, false);
  assert.equal(fetch.calls.length, 3);
  assert.ok(time.elapsed() <= 90_000);
});

test('after a long wait, plain errors do not stretch the run to 90 seconds', async () => {
  const time = clock();
  const result = await deliver(fakeFetch(limited('40'), response(500)), { time });
  assert.equal(result.ok, false);
  assert.ok(time.elapsed() <= 60_000, String(time.elapsed()));
});

test('reads an HTTP date in Retry-After', async () => {
  const time = clock();
  await deliver(fakeFetch(limited('Mon, 28 Dec 2026 12:00:45 GMT'), created()), { time });
  assert.deepEqual(time.sleeps, [45_000]);
});

test('ignores a Retry-After it cannot use and backs off instead', async () => {
  for (const retryAfter of [undefined, '', '0', '-5', '1.5', 'soon', 'Mon, 28 Dec 2020 12:00:00 GMT']) {
    const time = clock();
    const result = await deliver(fakeFetch(limited(retryAfter), created()), { time });
    assert.equal(result.ok, true);
    assert.deepEqual(time.sleeps, [1000], String(retryAfter));
  }
});

test('stops a request after 10 seconds', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const time = clock();
  let signal;
  const fetch = fakeFetch((url, init) => {
    signal = init.signal;
    return new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)));
  }, created());
  const pending = deliver(fetch, { time });
  await new Promise(setImmediate);
  t.mock.timers.tick(9999);
  assert.equal(signal.aborted, false);
  t.mock.timers.tick(1);
  assert.equal(signal.aborted, true);
  assert.equal((await pending).ok, true);
});

test('a failed GitHub token request is retried only when it might work later', async () => {
  let attempts = 0;
  const flaky = async () => {
    if (++attempts < 3) throw new RequestFailure('GitHub is busy.', { retry: true });
    return 'tok';
  };
  assert.equal((await deliver(fakeFetch(created()), { token: flaky })).ok, true);

  const fetch = fakeFetch(created());
  const refused = async () => {
    throw new RequestFailure('GitHub refused (403).', { retry: false, status: 403 });
  };
  const result = await deliver(fetch, { token: refused });
  assert.equal(result.message, 'GitHub refused (403).');
  assert.equal(fetch.calls.length, 0);
});
