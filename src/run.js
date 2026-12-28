// The whole step, from inputs to exit code.
import { randomUUID } from 'node:crypto';
import { githubToken } from './github-token.js';
import { failOnErrorFrom, input, InputError, parseInputs } from './inputs.js';
import { send } from './send.js';
import { clean, commands, setOutput } from './workflow.js';

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function run({
  env,
  fetch = globalThis.fetch,
  sleep = pause,
  // Monotonic, so a change to the machine's clock can't stretch or cut the time limits.
  now = () => performance.now(),
  date = Date.now,
  write = (text) => process.stdout.write(text),
}) {
  const log = commands(write);
  const failOnError = failOnErrorFrom(env);
  // A warning that lets the job pass, unless `fail-on-error` is true.
  const fail = (message) => {
    (failOnError ? log.error : log.warning)(message);
    return failOnError ? 1 : 0;
  };

  let logged = false;
  try {
    // Before anything else can be printed.
    const secret = input(env, 'token');
    for (const part of new Set([secret, ...secret.split(/\s+/)])) {
      if (part) log.mask(part);
    }

    const { credential, body, apiUrl, skip } = parseInputs(env);
    if (skip) {
      log.notice(skip);
      return 0;
    }

    const token =
      credential.type === 'token'
        ? credential.token
        : async (timeoutMs) => {
            const fresh = await githubToken({ ...credential, fetch, timeoutMs });
            log.mask(fresh);
            return fresh;
          };

    // One key for this step, so a retry can't log the change twice.
    const result = await send({ url: `${apiUrl}/v1/events`, token, body, key: randomUUID(), fetch, sleep, now, date });
    if (!result.ok) return fail(result.message);

    logged = true;

    // The output first, so nothing below can stop it being set.
    let outputSet = true;
    try {
      setOutput(env.GITHUB_OUTPUT, 'event-id', result.id);
    } catch {
      outputSet = false;
    }
    log.info(`Logged change ${result.id} with DomainDash.`);
    if (result.unknownSites.length > 0) {
      const sites = result.unknownSites.slice(0, 50).map((site) => clean(site, 100)).join(', ');
      log.warning(`These aren't sites on your DomainDash team, so the change wasn't logged for them: ${sites}`);
    }
    return outputSet ? 0 : fail("The change was logged, but the `event-id` output couldn't be set.");
  } catch (error) {
    if (error instanceof InputError) return fail(error.message);
    // Only the kind of error: its message could quote a token.
    const fault = `something went wrong in this action (${clean(error?.name, 50)})`;
    if (logged) return fail(`The change was logged, but ${fault} afterwards.`);
    return fail(`S${fault.slice(1)}, so the change may not have been logged.`);
  }
}
