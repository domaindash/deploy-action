// Runs the action the way a runner does: a real process, real stdout, real exit code.
// The local server speaks https with a throwaway certificate, trusted by the child only.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:https';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const entry = fileURLToPath(new URL('../src/index.js', import.meta.url));
const root = fileURLToPath(new URL('../.tmp/', import.meta.url));
mkdirSync(root, { recursive: true });
const scratch = mkdtempSync(join(root, 'index-'));
const cert = join(scratch, 'cert.pem');
const requests = [];
let server;
let base;

before(async () => {
  const key = join(scratch, 'key.pem');
  execFileSync(
    'openssl',
    ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-keyout', key, '-out', cert, '-subj', '/CN=localhost', '-addext', 'subjectAltName=IP:127.0.0.1'],
    { stdio: 'ignore' },
  );
  server = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (request, reply) => {
    requests.push({ url: request.url, headers: request.headers });
    request.resume();
    if (request.url.startsWith('/oidc')) return reply.end(JSON.stringify({ value: 'jwt-child' }));
    if (request.url.startsWith('/moved')) return reply.writeHead(307, { Location: `${base}/v1/events` }).end();
    reply.writeHead(201).end(JSON.stringify({ data: { id: 'chg_child', unknown_sites: [] } }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `https://127.0.0.1:${server.address().port}`;
});

after(() => {
  server.close();
  server.closeAllConnections();
  rmSync(scratch, { recursive: true, force: true });
});

// `preload` is code run in the child before the action, to stage a fault from outside.
function action(env, preload) {
  const args = preload ? ['--import', `data:text/javascript,${encodeURIComponent(preload)}`, entry] : [entry];
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { env: { NODE_EXTRA_CA_CERTS: cert, ...env }, timeout: 8000 });
    let out = '';
    let errors = '';
    child.stdout.on('data', (data) => (out += data));
    child.stderr.on('data', (data) => (errors += data));
    child.on('close', (code) => resolve({ code, out, errors }));
  });
}

test('logs with a GitHub token, sets the output and exits by itself', async () => {
  const GITHUB_OUTPUT = join(scratch, 'output');
  const env = {
    INPUT_TEAM: 'team_abc',
    INPUT_SITES: 'example.com',
    INPUT_STATUS: 'success',
    'INPUT_API-URL': `${base}/`,
    ACTIONS_ID_TOKEN_REQUEST_URL: `${base}/oidc?v=1`,
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'request-token',
    GITHUB_OUTPUT,
  };
  const first = await action(env);
  assert.equal(first.code, 0, first.out + first.errors);
  assert.equal(first.errors, '');
  assert.equal(first.out.split('\n')[0], '::add-mask::jwt-child');
  assert.equal(readFileSync(GITHUB_OUTPUT, 'utf8'), 'event-id=chg_child\n');
  await action(env);
  const keys = requests.filter((r) => r.url === '/v1/events').map((r) => r.headers['idempotency-key']);
  assert.equal(keys.length, 2);
  assert.notEqual(keys[0], keys[1]);
});

test('does not follow a redirect with the token', async () => {
  requests.length = 0;
  const { code, out } = await action({ INPUT_TOKEN: 'ddt_child', INPUT_SITES: 'example.com', INPUT_STATUS: 'success', 'INPUT_API-URL': `${base}/moved` });
  assert.equal(code, 0);
  assert.match(out, /::warning::.*redirect/);
  assert.deepEqual(requests.map((r) => r.url), ['/moved/v1/events']);
});

test('exit code is 0 for a bad input, and 1 with fail-on-error', async () => {
  const soft = await action({});
  assert.equal(soft.code, 0);
  assert.match(soft.out, /^::warning::Add the `sites` input/);
  const hard = await action({ 'INPUT_FAIL-ON-ERROR': 'true' });
  assert.equal(hard.code, 1);
  assert.match(hard.out, /^::error::/);
});

// Throws from a timer of its own, once the action has said it is ready to catch.
const uncaught = `process.on('newListener', (name) => {
  if (name === 'uncaughtException') setImmediate(() => { throw new Error('ddt_child'); });
});`;

test('an uncaught error warns and passes, or fails with fail-on-error', async () => {
  // A skipped deployment exits 0 by itself, so a 1 can only come from the crash handler.
  const soft = await action({ INPUT_STATUS: 'skipped' }, uncaught);
  assert.equal(soft.code, 0, soft.errors);
  assert.match(soft.out, /^::warning::Something went wrong in the DomainDash action\.$/m);
  const hard = await action({ INPUT_STATUS: 'skipped', 'INPUT_FAIL-ON-ERROR': 'true' }, uncaught);
  assert.equal(hard.code, 1);
  assert.match(hard.out, /^::error::Something went wrong in the DomainDash action\.$/m);
  for (const { out, errors } of [soft, hard]) assert.doesNotMatch(out + errors, /ddt_child/);
});

test('something left open does not keep the job waiting', async () => {
  const { code } = await action({ 'INPUT_FAIL-ON-ERROR': 'true' }, 'setInterval(() => {}, 1000);');
  assert.equal(code, 1);
});
