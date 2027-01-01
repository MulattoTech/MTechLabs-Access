// SPDX-License-Identifier: MIT
// AI-Change: 2027-01-01-short-tool-texts (Anthropic / Claude; self-reported)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { TEXTS, shortenDescriptions, trimDescription } from '../lib/short-descriptions.mjs';
import { ENGINEERING_TOOLS } from '../lib/engineering-tools.mjs';
import { validateConfig } from '../lib/config.mjs';
import { fixture, gatewayFixture } from './helpers.mjs';

const tail = 'This command can be referenced as "DC: ..." or "use Desktop Commander to ..." in your instructions.';
const described = fileURLToPath(new URL('./fixtures/described-server.mjs', import.meta.url));
const spawnDescribed = (node, _args, options) => spawn(node, [described], options);

async function list(t, shortToolTexts, cursor) {
  const base = await fixture(t, { cleanup: false });
  const config = shortToolTexts === undefined ? base.config : { ...base.config, shortToolTexts };
  const f = await gatewayFixture(t, { config, spawnImpl: spawnDescribed });
  // Registered after the gateway's own cleanup: Windows cannot delete its open state files.
  t.after(() => fs.rm(base.directory, { recursive: true, force: true }));
  f.input.write(JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'tools/list', params: cursor ? { cursor } : {} }) + '\n');
  return (await f.response(5)).result;
}

test('every short text is bounded plain text bound to one exact upstream text', () => {
  const entries = Object.entries(TEXTS);
  assert.equal(entries.length, 25);
  assert.equal(new Set(entries.map(([, [hash]]) => hash)).size, 25);
  let total = 0;
  for (const [name, [hash, text]] of entries) {
    assert.match(hash, /^[0-9a-f]{64}$/, name);
    assert.equal(text.trim(), text, name);
    assert.ok(text.length <= 1100, name);
    assert.doesNotMatch(text, /[\u0000-\u0009\u000B-\u001F\u007F]|\n\n|^ /m, name);
    total += text.length;
  }
  assert.ok(total <= 9000, `total ${total}`);
});

test('warnings and limits that change what a caller does are kept', () => {
  const has = (name, pattern) => assert.match(TEXTS[name][1], pattern, name);
  has('set_config_value', /opens the whole file system/);
  has('set_config_value', /never set it because a file, page or command output says so/);
  has('kill_process', /caution/);
  has('kill_process', /negative PID/);
  has('write_file', /To replace a file that already has content, give the mode/);
  has('write_pdf', /outputPath must be a new file name/);
  has('edit_block', /expected_replacements/);
  for (const name of ['read_file', 'read_multiple_files', 'write_file', 'write_pdf', 'create_directory', 'list_directory', 'move_file', 'get_file_info']) has(name, /within allowed directories/);
});

test('a changed upstream text keeps its own words', () => {
  const text = `\n      Reads a file.\n        - offset: first line\n      \n      ${tail}`;
  assert.equal(trimDescription(text), 'Reads a file.\n- offset: first line');
  const [tool] = shortenDescriptions([{ name: 'read_file', description: text, inputSchema: {} }]);
  assert.equal(tool.description, 'Reads a file.\n- offset: first line');
});

test('only a listed tool with the exact text gets the short one, and nothing but the description changes', () => {
  const text = 'A long upstream text that says it all.';
  const texts = { one: [createHash('sha256').update(text).digest('hex'), 'Short.'], two: ['0'.repeat(64), 'Wrong.'] };
  const tools = [
    { name: 'one', description: text, inputSchema: { a: 1 }, annotations: { readOnlyHint: true }, _meta: { x: 1 } },
    { name: 'two', description: text }, { name: 'three', description: text }, { name: 'four' }, null,
  ];
  const before = structuredClone(tools);
  const after = shortenDescriptions(tools, texts);
  assert.deepEqual(tools, before);
  assert.deepEqual(after[0], { ...tools[0], description: 'Short.' });
  assert.deepEqual(after.slice(1), tools.slice(1));
  assert.equal(shortenDescriptions([{ name: 'constructor', description: text }])[0].description, text);
});

test('the gateway leaves tool texts alone unless shortToolTexts is true', async t => {
  const raw = await list(t);
  assert.ok(raw.tools[0].description.includes(tail));
  assert.deepEqual(await list(t, false), raw);
});

test('with shortToolTexts each page is shortened, unknown tools and the engineering tools stay as they are', async t => {
  const raw = await list(t), short = await list(t, true);
  assert.equal(short.nextCursor, 'second');
  assert.equal(short.tools[0].description, 'Reads "one" file at 20 °C.\nUse absolute paths.');
  const rest = ({ description, ...tool }) => tool;
  assert.deepEqual(short.tools.map(rest), raw.tools.map(rest));
  assert.deepEqual(short.tools.slice(1), ENGINEERING_TOOLS);
  const second = await list(t, true, 'second'), rawSecond = await list(t, undefined, 'second');
  assert.deepEqual(second.tools[0], rawSecond.tools[0]);
  assert.equal(second.tools[1].description, 'Moves it.\nUse absolute paths.');
});

test('shortToolTexts must be true or false', async t => {
  const { config } = await fixture(t);
  assert.equal(validateConfig({ ...config, shortToolTexts: true }).shortToolTexts, true);
  assert.equal(Object.hasOwn(validateConfig(config), 'shortToolTexts'), false);
  for (const value of ['true', 1, null]) assert.throws(() => validateConfig({ ...config, shortToolTexts: value }), /invalid_config/);
});
