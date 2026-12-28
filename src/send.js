// Sends the change to DomainDash, trying again when that could help.
import { clean } from './workflow.js';

const REQUEST_MS = 10_000;
const NORMAL_MS = 30_000;
// Only reached when the server asks us to wait (Retry-After).
const CEILING_MS = 90_000;
// Any wait must leave at least this long for the attempt after it.
const MIN_ATTEMPT_MS = 5_000;
const MAX_BACKOFF_MS = 8_000;

export class RequestFailure extends Error {
  constructor(message, { retry, status = 0 }) {
    super(message);
    this.retry = retry;
    this.status = status;
  }
}

export const retryable = (status) => status === 429 || status >= 500;

// One request with its own time limit, covering the body too. Redirects are never followed,
// so a token can't be passed to another address.
export async function request(fetch, url, init, ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    const response = await fetch(url, { ...init, redirect: 'manual', signal: controller.signal });
    const text = await response.text();
    return { status: response.status, headers: response.headers, json: parseJson(text) };
  } catch (error) {
    // Only the error code: the full message can quote headers.
    const cause = error?.cause?.code;
    const code = typeof cause === 'string' && /^\w+$/.test(cause) ? cause : 'network error';
    throw new RequestFailure(controller.signal.aborted ? 'the request timed out' : code, { retry: true });
  } finally {
    clearTimeout(timer);
  }
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

// `token` is a string, or a function that gets a new one for each attempt.
// `now` measures time passing; `date` is the wall clock, for a Retry-After given as a date.
export async function send({ url, token, body, key, fetch, sleep, now, date }) {
  const started = now();
  let limit = NORMAL_MS;
  let extended = false;
  let backoff = 1000;
  // Set once a request may have reached DomainDash without us hearing how it went.
  let unsure = false;
  const timeLeft = () => Math.min(REQUEST_MS, limit - (now() - started));

  for (;;) {
    const outcome = await attempt({ url, token, body, key, fetch, date, timeLeft, unsure });
    const { retry, asked, result } = outcome;
    if (!retry) return result;
    unsure ||= outcome.unconfirmed;

    const elapsed = now() - started;
    // Asking for no more than our own backoff is a plain backoff.
    const longer = asked !== null && asked > backoff;
    const wait = longer ? asked : backoff;
    const end = elapsed + wait;
    // Make room for one more attempt (GitHub's token, then us), but only once.
    const needed = end + 2 * REQUEST_MS;
    if (longer && !extended && needed > limit) {
      limit = Math.min(CEILING_MS, needed);
      extended = true;
    }
    if (end > limit - MIN_ATTEMPT_MS) {
      const tooLong = longer && end > CEILING_MS - MIN_ATTEMPT_MS;
      if (!tooLong) return result;
      const message = `${result.message} It asked us to wait ${duration(asked)}, which is too long to hold up this job.`;
      return { ...result, message };
    }
    await sleep(wait);
    backoff = Math.min(backoff * 2, MAX_BACKOFF_MS);
    if (timeLeft() <= 0) return result;
  }
}

async function attempt({ url, token, body, key, fetch, date, timeLeft, unsure }) {
  let bearer;
  try {
    bearer = typeof token === 'function' ? await token(timeLeft()) : token;
  } catch (error) {
    if (!(error instanceof RequestFailure)) throw error;
    const message = unsure ? `${unconfirmed()} ${error.message}` : error.message;
    return { retry: error.retry, asked: null, result: failure(error.status, message) };
  }

  const init = {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${bearer}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'Idempotency-Key': key,
      'User-Agent': 'domaindash-deploy-action',
    },
    body: JSON.stringify(body),
  };
  let response;
  try {
    response = await request(fetch, url, init, timeLeft());
  } catch (error) {
    if (!(error instanceof RequestFailure)) throw error;
    return { retry: true, asked: null, unconfirmed: true, result: failure(0, unconfirmed(error.message)) };
  }

  const { status, headers, json } = response;
  const id = json?.data?.id;
  if ((status === 200 || status === 201) && typeof id === 'string' && /^[\w-]{1,100}$/.test(id)) {
    const unknown = json.data.unknown_sites;
    const unknownSites = Array.isArray(unknown) ? unknown.filter((site) => typeof site === 'string') : [];
    return { retry: false, result: { ok: true, status, id, unknownSites, message: '' } };
  }

  return {
    retry: retryable(status),
    asked: retryable(status) ? retryAfter(headers.get('retry-after'), date()) : null,
    unconfirmed: status >= 500,
    result: failure(status, refusal(status, json, unsure)),
  };
}

const failure = (status, message) => ({ ok: false, status, id: '', unknownSites: [], message });

const unconfirmed = (reason) => `We couldn't confirm that DomainDash logged the change${reason ? ` (${reason})` : ''}.`;

// `unsure` means an earlier attempt may have logged it, so don't say it wasn't.
function refusal(status, json, unsure) {
  if (status >= 300 && status < 400) {
    const redirect = `DomainDash answered with a redirect (${status}), which isn't followed`;
    const start = unsure ? `${unconfirmed(status)} ${redirect}.` : `${redirect}, so the change wasn't logged.`;
    return `${start} Check the \`api-url\` input.`;
  }
  if (status >= 200 && status < 300) {
    return `${unconfirmed(`unexpected answer, ${status}`)} Check the \`api-url\` input.`;
  }

  const start = status >= 500 || unsure ? unconfirmed(status) : `DomainDash didn't log the change (${status}).`;
  const message = typeof json?.message === 'string' ? clean(json.message, Infinity) : '';
  // Laravel's `message` repeats the first field error, so that one isn't shown twice.
  const errors = Object.entries(json?.errors ?? {}).flatMap(([field, texts]) => {
    const fresh = [texts].flat().filter((text) => !message.includes(clean(text, Infinity)));
    return fresh.length > 0 ? [`${field}: ${fresh.join(' ')}`] : [];
  });
  const details = [
    clean(message, 300),
    clean(errors.slice(0, 10).map((error) => clean(error, 200)).join(' '), 800),
  ];
  return [start, ...details].filter(Boolean).join(' ');
}

// Retry-After in milliseconds, from seconds or an HTTP date. Null when there's nothing usable.
function retryAfter(value, time) {
  if (!value) return null;
  let wait = NaN;
  if (/^\d+$/.test(value)) wait = Number(value) * 1000;
  else if (/^[a-z]{3}, .+ GMT$/i.test(value)) wait = Date.parse(value) - time;
  return wait > 0 ? wait : null;
}

function duration(ms) {
  const seconds = Math.ceil(ms / 1000);
  if (seconds < 120) return `${seconds} seconds`;
  if (seconds < 7200) return `${Math.ceil(seconds / 60)} minutes`;
  const hours = Math.ceil(seconds / 3600);
  return hours < 100 ? `${hours} hours` : 'more than four days';
}
