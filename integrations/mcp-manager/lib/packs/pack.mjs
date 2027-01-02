// SPDX-License-Identifier: MIT
// Shared one-shot worker plumbing. packs/build.mjs copies this file beside every worker, so each pack stays self-contained and pinned.
import { execFile } from 'node:child_process';

const CHUNK = 4096; // ABI 1 string ceiling
const HARD_LIMIT = 44000; // characters; leaves room for JSON escaping inside the 64 KiB host budget

// Windows looks for a bare command in the current folder first. A checkout must not be able to supply its own gh or git.
process.env.NoDefaultCurrentDirectoryInExePath = '1';

/** Raised for problems the caller can fix. The text reaches the agent, a stack trace never does. */
export class PackError extends Error {}

export function run(command, args, { cwd, timeoutMs = 25000, okCodes = [0], maxBuffer = 1 << 27, env } = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      { cwd, timeout: timeoutMs, maxBuffer, windowsHide: true, encoding: 'utf8', env },
      (error, stdout, stderr) => {
        const code = error ? error.code : 0;
        if (!error || okCodes.includes(code)) return resolve(stdout);
        if (code === 'ENOENT') return reject(new PackError(`${command} is not installed or not on PATH.`));
        if (error.killed) return reject(new PackError(`${command} took longer than ${timeoutMs} ms.`));
        const reason = String(stderr || error.message)
          .trim()
          .split('\n')
          .slice(0, 4)
          .join(' ')
          .slice(0, 400);
        reject(new PackError(`${command} ${args.slice(0, 2).join(' ')} failed: ${reason}`));
      },
    );
  });
}
export const gh = (args, options) => run('gh', args, options);
export const ghJson = async (args, options) => JSON.parse(await gh(args, options));
export const api = (path, ...rest) => ghJson(['api', path, ...rest]);

export function repoName(value) {
  if (!/^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/.test(value ?? '') || /(^|\/)\.\.?($|\/)/.test(value))
    throw new PackError('repo must look like owner/name.');
  return value;
}
export const cut = (text, n) => (text.length > n ? text.slice(0, n - 1).trimEnd() + '…' : text);
export const kb = (n) => (n < 1000 ? `${n} B` : `${Math.round(n / 1024)} KB`);
export const ago = (iso, now = Date.now()) => {
  const m = Math.max(0, Math.round((now - Date.parse(iso)) / 60000));
  return m < 60 ? `${m}m` : m < 2880 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
};

/** Collects lines up to a character budget. Whatever does not fit is counted and announced, never dropped silently. */
export class Budget {
  constructor(max) {
    this.max = Math.min(max, HARD_LIMIT);
    this.parts = [];
    this.used = 0;
  }
  get left() {
    return this.max - this.used;
  }
  add(text) {
    if (text.length + 1 > this.left) return false;
    this.parts.push(text);
    this.used += text.length + 1;
    return true;
  }
  /** Always kept: notices that tell the reader something is missing. */
  note(text) {
    this.parts.push(text);
    this.used += text.length + 1;
  }
  toString() {
    return this.parts.join('\n');
  }
}

export function chunks(text) {
  const out = [];
  for (let i = 0; i < text.length; i += CHUNK) out.push(text.slice(i, i + CHUNK));
  return out.length ? out : [''];
}

export async function serve(handlers) {
  let input = '';
  process.stdin.setEncoding('utf8');
  for await (const part of process.stdin) {
    input += part;
    if (input.includes('\n')) break;
  }
  const request = JSON.parse(input);
  let text;
  try {
    const handler = Object.hasOwn(handlers, request.tool) ? handlers[request.tool] : undefined;
    if (!handler) throw new PackError('Unknown tool.');
    text = String(await handler(request.arguments));
  } catch (error) {
    // Expected problems are an answer, so the agent can correct the call in its next step.
    if (!(error instanceof PackError)) throw error;
    text = 'ERROR: ' + error.message;
  }
  const respond = (value) =>
    JSON.stringify({
      protocol: request.protocol,
      id: request.id,
      pack: request.pack,
      version: request.version,
      result: { text: chunks(value) },
    });
  let body = respond(text);
  // Heavily escaped text can outgrow the byte budget even when the character count fits.
  while (Buffer.byteLength(body) > 64000) {
    text = text.slice(0, Math.floor(text.length * 0.85)) + '\n[cut at the 64 KiB output limit; ask for less]';
    body = respond(text);
  }
  process.stdin.destroy();
  process.stdout.write(body);
}
