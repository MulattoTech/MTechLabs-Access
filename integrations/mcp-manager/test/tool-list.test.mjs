import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_LISTED_TOOLS, readAllTools, shortDescription, summarizeTools } from '../lib/tool-list.mjs';
import { ENGINEERING_TOOLS } from '../lib/engineering-tools.mjs';

test('each tool gets one short line, its origin and both read-only answers', () => {
  const list = summarizeTools([
    { name: 'start_search', description: '\n   Start a search\n   across files. It keeps running.', annotations: { readOnlyHint: true }, inputSchema: {} },
    { name: 'write_file', description: 'x'.repeat(40) + ' word'.repeat(40) },
    ENGINEERING_TOOLS[0],
    { name: 'bad name', description: 'dropped' },
  ], '2027-01-01T00:00:00.000Z');
  assert.equal(list.total, 3);
  assert.deepEqual(list.tools[0], { name: 'start_search', description: 'Start a search across files.', source: 'desktop-commander', readOnly: true, allowedWhenReadOnly: false });
  assert.equal(list.tools[1].readOnly, null);
  assert.ok(list.tools[1].description.length <= 120 && list.tools[1].description.endsWith('…'));
  assert.equal(list.tools[2].source, 'mterm');
  assert.equal(list.tools[2].allowedWhenReadOnly, true);
  assert.doesNotMatch(list.tools[2].description, /^Purpose:/);
  assert.equal(shortDescription(undefined), '');
});

test('a long list keeps its true total and stays small enough to relay', () => {
  const list = summarizeTools(Array.from({ length: 500 }, (_, i) => ({ name: 'n'.repeat(90) + i, description: 'd'.repeat(5000) })));
  assert.equal(list.total, 500);
  assert.equal(list.tools.length, MAX_LISTED_TOOLS);
  assert.ok(Buffer.byteLength(JSON.stringify(list)) < 100000);
});

test('every page is read, and an endless list is an error instead of a short total', async () => {
  const pages = { undefined: { tools: [{ name: 'a' }], nextCursor: '2' }, 2: { tools: [{ name: 'b' }] } };
  assert.deepEqual((await readAllTools({ listTools: async params => pages[params?.cursor] })).map(tool => tool.name), ['a', 'b']);
  await assert.rejects(readAllTools({ listTools: async () => ({ tools: [], nextCursor: 'again' }) }), /tool_list_too_long/);
});
