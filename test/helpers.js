// Fakes shared by the tests. Nothing here waits or touches the network.

export function response(status, body, headers = {}) {
  return new Response(body === undefined ? null : typeof body === 'string' ? body : JSON.stringify(body), { status, headers });
}

export const created = (extra = {}) => response(201, { data: { id: 'chg_abc123', unknown_sites: [], ...extra } });

// A clock that only moves when something sleeps or a fake request says it took time.
export function clock(start = Date.parse('2026-12-28T12:00:00Z')) {
  let time = start;
  const sleeps = [];
  return {
    sleeps,
    now: () => time,
    sleep: async (ms) => {
      sleeps.push(ms);
      time += ms;
    },
    advance: (ms) => {
      time += ms;
    },
    elapsed: () => time - start,
  };
}

// Answers each call with the next step. The last one repeats. A step is a Response, an Error or a function.
export function fakeFetch(...steps) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    const step = steps[Math.min(calls.length, steps.length) - 1];
    if (step instanceof Error) throw step;
    return typeof step === 'function' ? step(url, init) : step.clone();
  };
  fetch.calls = calls;
  return fetch;
}

export const networkError = () => Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
