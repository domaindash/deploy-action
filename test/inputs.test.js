import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { InputError, parseInputs } from '../src/inputs.js';

const oidc = { ACTIONS_ID_TOKEN_REQUEST_URL: 'https://gh.example/token?v=1', ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'request-token' };
const env = (extra = {}) => ({ INPUT_TEAM: 'team_abc', INPUT_SITES: 'example.com', INPUT_STATUS: 'success', ...oidc, ...extra });
const refusal = (extra, pattern) =>
  assert.throws(() => parseInputs(env(extra)), (error) => error instanceof InputError && pattern.test(error.message));

test('step outcomes map to a status', () => {
  for (const given of ['success', 'succeeded']) {
    assert.equal(parseInputs(env({ INPUT_STATUS: given })).body.status, 'succeeded', String(given));
  }
  for (const given of ['failure', 'failed']) {
    assert.equal(parseInputs(env({ INPUT_STATUS: given })).body.status, 'failed');
  }
});

test('a blank status for a deployment is refused, because it means a mistyped step id', () => {
  for (const given of ['', '  ', undefined]) {
    refusal({ INPUT_STATUS: given }, /step id in the `status` input, or remove the input to use the job's own status/);
  }
});

test('a status that is left out comes from the job', () => {
  const action = readFileSync(new URL('../action.yml', import.meta.url), 'utf8');
  assert.match(action, /^  status:\n    description: .*job's status.*\n    default: \$\{\{ job\.status \}\}$/m);
  assert.match(action, /^  type:\n    description: .*\n    default: deployment$/m);
});

test('skipped and cancelled deployments are skipped, even with other inputs missing', () => {
  for (const given of ['skipped', 'cancelled']) {
    const { skip, body } = parseInputs({ INPUT_STATUS: given });
    assert.match(skip, new RegExp(given));
    assert.equal(body, null);
  }
});

test('any other status is refused by name', () => {
  refusal({ INPUT_STATUS: 'sucess' }, /"sucess"/);
});

test('status is ignored for a release or another change', () => {
  for (const type of ['release', 'other']) {
    for (const status of ['success', 'skipped', 'cancelled', 'nonsense', '']) {
      const { body, skip } = parseInputs(env({ INPUT_TYPE: type, INPUT_TITLE: 'Updated a plugin', INPUT_STATUS: status }));
      assert.equal(skip, null);
      assert.ok(!('status' in body));
    }
  }
});

test('sites split on commas and new lines', () => {
  const { body } = parseInputs(env({ INPUT_SITES: ' example.com, shop.example.com\n\r\n blog.example.com ,,\n' }));
  assert.deepEqual(body.sites, ['example.com', 'shop.example.com', 'blog.example.com']);
});

test('unset inputs are left out of the body', () => {
  const { body } = parseInputs(env({ INPUT_VERSION: '', INPUT_LABEL: '  ', GITHUB_SHA: 'abc1234', GITHUB_REPOSITORY: 'a/b' }));
  assert.deepEqual(body, { type: 'deployment', sites: ['example.com'], status: 'succeeded' });
});

test('set inputs are sent, under the names the server uses', () => {
  const { body } = parseInputs(
    env({
      INPUT_VERSION: ' v1.4.0 ',
      INPUT_TITLE: 'Title',
      INPUT_LABEL: 'Plugin update',
      INPUT_COMMIT: 'abc1234',
      INPUT_ENVIRONMENT: 'staging',
      INPUT_URL: 'https://example.com/notes',
      'INPUT_STARTED-AT': '2026-12-28T11:59:00Z',
    }),
  );
  assert.deepEqual(body, {
    type: 'deployment',
    sites: ['example.com'],
    status: 'succeeded',
    version: 'v1.4.0',
    title: 'Title',
    label: 'Plugin update',
    commit: 'abc1234',
    environment: 'staging',
    url: 'https://example.com/notes',
    started_at: '2026-12-28T11:59:00Z',
  });
});

test('missing inputs are named', () => {
  refusal({ INPUT_SITES: '' }, /`sites`/);
  refusal({ INPUT_SITES: ' , \n' }, /`sites`/);
  refusal({ INPUT_TEAM: '' }, /`team`/);
  refusal({ INPUT_TYPE: 'other' }, /`title`/);
});

test('without a token or id-token permission the message says what to add', () => {
  const message =
    "Add `id-token: write` to this job's permissions, or set the `token` input. Runs from forked pull requests can't get a token.";
  assert.throws(() => parseInputs({ INPUT_TEAM: 'team_abc', INPUT_SITES: 'example.com', INPUT_STATUS: 'success' }), { message });
});

test('OIDC names the team in the audience', () => {
  const { credential, apiUrl } = parseInputs(env());
  assert.equal(apiUrl, 'https://api.domaindash.io');
  assert.deepEqual(credential, {
    type: 'oidc',
    audience: 'https://api.domaindash.io/teams/team_abc',
    requestUrl: oidc.ACTIONS_ID_TOKEN_REQUEST_URL,
    requestToken: 'request-token',
  });
});

const github = { GITHUB_REPOSITORY: 'acme/site', GITHUB_SHA: 'f00ba41', GITHUB_SERVER_URL: 'https://github.com', GITHUB_RUN_ID: '42' };

test('a token wins over OIDC, needs no team, and says which repo, commit and run it was', () => {
  const { credential, body } = parseInputs({ INPUT_TOKEN: 'ddt_secret', INPUT_SITES: 'example.com', INPUT_STATUS: 'success', ...oidc, ...github });
  assert.deepEqual(credential, { type: 'token', token: 'ddt_secret' });
  assert.equal(body.repository, 'acme/site');
  assert.equal(body.commit, 'f00ba41');
  assert.equal(body.url, 'https://github.com/acme/site/actions/runs/42');
});

test('with a token, values you set win and an http run link is left out', () => {
  const base = { INPUT_TOKEN: 'ddt_secret', INPUT_SITES: 'example.com', INPUT_STATUS: 'success', ...github };
  const own = parseInputs({ ...base, INPUT_COMMIT: 'abc1234', INPUT_URL: 'https://example.com/x' }).body;
  assert.equal(own.commit, 'abc1234');
  assert.equal(own.url, 'https://example.com/x');
  assert.ok(!('url' in parseInputs({ ...base, GITHUB_SERVER_URL: 'http://github.local' }).body));
  const bare = parseInputs({ INPUT_TOKEN: 'ddt_secret', INPUT_SITES: 'example.com', INPUT_STATUS: 'success' }).body;
  assert.ok(!('url' in bare) && !('commit' in bare) && !('repository' in bare));
});

test('a token with spaces or line breaks is refused without repeating it', () => {
  assert.throws(
    () => parseInputs({ INPUT_TOKEN: 'ddt_one\nddt_two', INPUT_SITES: 'example.com', INPUT_STATUS: 'success' }),
    (error) => /`token`/.test(error.message) && !error.message.includes('ddt_'),
  );
});

test('api-url must be https and loses trailing slashes', () => {
  assert.equal(parseInputs(env({ 'INPUT_API-URL': 'https://api.example.test///' })).apiUrl, 'https://api.example.test');
  for (const bad of ['http://api.domaindash.io', 'api.domaindash.io', 'https://user:pass@example.test', 'https://example.test/?a=1', 'https://example.test/#a']) {
    refusal({ 'INPUT_API-URL': bad }, /`api-url`/);
  }
});

test('fail-on-error is only on for true', () => {
  assert.equal(parseInputs(env()).failOnError, false);
  assert.equal(parseInputs(env({ 'INPUT_FAIL-ON-ERROR': 'yes' })).failOnError, false);
  assert.equal(parseInputs(env({ 'INPUT_FAIL-ON-ERROR': 'TRUE' })).failOnError, true);
});
