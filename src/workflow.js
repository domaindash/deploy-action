// The little of GitHub's workflow command format that the action needs.
import { appendFileSync } from 'node:fs';

const escape = (text) => String(text).replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');

// Text from outside the action goes on one line, at a bounded length.
export const clean = (text, max) => String(text).replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').trim().slice(0, max);

export function commands(write) {
  const command = (name) => (message) => write(`::${name}::${escape(message)}\n`);
  return {
    mask: command('add-mask'),
    notice: command('notice'),
    warning: command('warning'),
    error: command('error'),
    // Only for our own words: a plain line isn't escaped.
    info: (message) => write(`${message}\n`),
  };
}

// The caller checks the value has no line breaks.
export function setOutput(file, name, value) {
  if (file) appendFileSync(file, `${name}=${value}\n`);
}
