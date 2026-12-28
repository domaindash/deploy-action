// Asks GitHub for a short-lived token that only DomainDash will accept.
import { request, RequestFailure, retryable } from './send.js';

export async function githubToken({ requestUrl, requestToken, audience, fetch, timeoutMs }) {
  const separator = requestUrl.includes('?') ? '&' : '?';
  let response;
  try {
    response = await request(
      fetch,
      `${requestUrl}${separator}audience=${encodeURIComponent(audience)}`,
      { headers: { Authorization: `Bearer ${requestToken}`, Accept: 'application/json' } },
      timeoutMs,
    );
  } catch (error) {
    throw new RequestFailure(`Couldn't get a token from GitHub (${error.message}).`, { retry: true });
  }

  const { status, json } = response;
  const token = json?.value;
  if (status === 200 && typeof token === 'string' && /^[\x21-\x7e]+$/.test(token)) return token;

  throw new RequestFailure(`Couldn't get a token from GitHub (${status}).`, { retry: retryable(status) });
}
