// Entry point. The work is in run.js.
import { failOnErrorFrom } from './inputs.js';
import { run } from './run.js';

// Last resort, so a fault of ours never fails a job that didn't ask for that.
const crashed = () => {
  const level = failOnErrorFrom(process.env) ? 'error' : 'warning';
  process.stdout.write(`::${level}::Something went wrong in the DomainDash action.\n`);
  process.exit(level === 'error' ? 1 : 0);
};
process.on('uncaughtException', crashed);

run({ env: process.env }).then((code) => {
  process.exitCode = code;
  // Don't keep the job waiting on a stray connection or lookup. Unref'd, so it never delays a normal exit.
  setTimeout(() => process.exit(code), 2000).unref();
}, crashed);
