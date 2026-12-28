// Turns the step's inputs into a request. Nothing here sends or prints anything.

export class InputError extends Error {}

// The runner keeps hyphens in names: `started-at` arrives as INPUT_STARTED-AT.
export const input = (env, name) => (env[`INPUT_${name.toUpperCase()}`] ?? '').trim();

export const failOnErrorFrom = (env) => input(env, 'fail-on-error').toLowerCase() === 'true';

const STATUSES = { success: 'succeeded', succeeded: 'succeeded', failure: 'failed', failed: 'failed' };
const SKIPPED = ['skipped', 'cancelled'];
const OPTIONAL = ['version', 'title', 'label', 'commit', 'environment', 'url'];

export function parseInputs(env) {
  const failOnError = failOnErrorFrom(env);
  const type = input(env, 'type') || 'deployment';
  const given = type === 'deployment' ? input(env, 'status') : '';

  if (SKIPPED.includes(given)) {
    const skip = `The deployment was ${given}, so nothing was sent to DomainDash.`;
    return { credential: null, body: null, failOnError, apiUrl: null, skip };
  }

  const apiUrl = parseApiUrl(input(env, 'api-url') || 'https://api.domaindash.io');
  const body = { type, sites: parseSites(input(env, 'sites')) };

  if (type === 'deployment') {
    // action.yml fills in the job's status, so blank means an expression that found nothing.
    if (!given) {
      throw new InputError(
        "The `status` input is blank, so nothing was sent. Check the step id in the `status` input, or remove the input to use the job's own status.",
      );
    }
    if (!Object.hasOwn(STATUSES, given)) {
      throw new InputError(`The \`status\` input can't be "${given.slice(0, 50)}". Use success, failure, skipped or cancelled.`);
    }
    body.status = STATUSES[given];
  }

  for (const name of OPTIONAL) {
    if (input(env, name)) body[name] = input(env, name);
  }
  if (input(env, 'started-at')) body.started_at = input(env, 'started-at');

  if (type === 'other' && !body.title) {
    throw new InputError("Add the `title` input. It's required when `type` is `other`.");
  }

  const credential = parseCredential(env, apiUrl);
  if (credential.type === 'token') addRunDetails(body, env);

  return { credential, body, failOnError, apiUrl, skip: null };
}

function parseSites(value) {
  const sites = value.split(/[,\r\n]+/).map((site) => site.trim()).filter(Boolean);
  if (sites.length === 0) throw new InputError('Add the `sites` input, such as example.com.');
  return sites;
}

// https only, so a token never travels in the clear.
function parseApiUrl(value) {
  const trimmed = value.replace(/\/+$/, '');
  const url = URL.parse(trimmed);
  if (url?.protocol !== 'https:' || url.username || url.password || /[?#\s]/.test(trimmed)) {
    throw new InputError('The `api-url` input must be an https address, such as https://api.domaindash.io.');
  }
  return trimmed;
}

function parseCredential(env, apiUrl) {
  const token = input(env, 'token');
  if (token) {
    if (!/^[\x21-\x7e]+$/.test(token)) {
      throw new InputError("The `token` input has spaces, line breaks or other characters a token can't have.");
    }
    return { type: 'token', token };
  }

  const requestUrl = env.ACTIONS_ID_TOKEN_REQUEST_URL;
  const requestToken = env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  if (!requestUrl || !requestToken) {
    throw new InputError(
      "Add `id-token: write` to this job's permissions, or set the `token` input. Runs from forked pull requests can't get a token.",
    );
  }

  const team = input(env, 'team');
  if (!team) throw new InputError('Add the `team` input, your DomainDash team id, or set the `token` input.');

  return { type: 'oidc', audience: `${apiUrl}/teams/${team}`, requestUrl, requestToken };
}

// A deploy token doesn't say which repo it came from, so we do. GitHub's own token already does.
function addRunDetails(body, env) {
  const { GITHUB_REPOSITORY: repository, GITHUB_SHA: sha, GITHUB_SERVER_URL: host, GITHUB_RUN_ID: runId } = env;
  if (repository) body.repository = repository;
  if (sha) body.commit ??= sha;
  if (repository && runId && host?.startsWith('https://')) body.url ??= `${host}/${repository}/actions/runs/${runId}`;
}
