// SPDX-License-Identifier: MIT
// Compares a saved tools/list with the same list after shortToolTexts. Reads one JSON file, prints sizes only.
// Usage: node measure-tool-texts.mjs LIST.json   (an object or array that holds the tools)
import fs from 'node:fs/promises';
import { TEXTS, shortenDescriptions, trimDescription } from './lib/short-descriptions.mjs';

const input = JSON.parse((await fs.readFile(process.argv[2], 'utf8')).replace(/^\uFEFF/, ''));
const tools = Array.isArray(input) ? input : input.result?.tools ?? input.tools;
// An approximation of a GPT-style tokenizer: words, numbers, punctuation and runs of white space.
const PARTS = /[^\r\n\p{L}\p{N}]?\p{L}+|\p{N}{1,3}| ?[^\s\p{L}\p{N}]+[\r\n/]*|\s*[\r\n]+|\s+(?!\S)|\s+/gu;
const tokens = text => (text.match(PARTS) ?? []).reduce((n, part) => n +
  (/\p{L}/u.test(part) ? Math.max(1, Math.ceil((part.length - 1) / 7)) : /^\s+$/.test(part) ? 1 : Math.ceil(part.length / 4)), 0);
const wire = list => JSON.stringify(list.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })));
const size = list => ({ characters: wire(list).length, tokens: tokens(list.map(t => `${t.name}\n${t.description}\n${JSON.stringify(t.inputSchema)}`).join('\n')) });
const short = shortenDescriptions(tools);
const USUAL = ['start_process', 'interact_with_process', 'read_process_output', 'force_terminate', 'read_file', 'write_file', 'list_directory', 'get_file_info', 'create_directory'];
const pick = list => list.filter(t => USUAL.includes(t.name));
const row = (label, before, after) => console.log(`${label}: ${before.characters} to ${after.characters} characters, about ${before.tokens} to ${after.tokens} tokens (-${Math.round(100 * (1 - after.tokens / before.tokens))}%)`);
row(`all ${tools.length} tools`, size(tools), size(short));
row(`${pick(tools).length} terminal and file tools`, size(pick(tools)), size(pick(short)));
row('all, if upstream changed every text', size(tools), size(tools.map(t => ({ ...t, description: trimDescription(t.description) }))));
const missed = Object.keys(TEXTS).filter(name => !tools.some(t => t.name === name) || short.find(t => t.name === name).description !== TEXTS[name][1]);
console.log(missed.length ? `no exact match for: ${missed.join(', ')}` : 'every short text matched its exact upstream text');
const same = ({ description, ...rest }) => rest;
console.log('names, schemas and annotations unchanged:', JSON.stringify(tools.map(same)) === JSON.stringify(short.map(same)));
