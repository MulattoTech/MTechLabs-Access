// The gateway's tools as the admin page shows them: names and one line each, never schemas or arguments.
import { isEngineeringTool } from './engineering-tools.mjs';
import { READ_ONLY_TOOLS } from './policy.mjs';
import { isPackTool } from './packs.mjs';

export const MAX_LISTED_TOOLS = 200;
const MAX_DESCRIPTION = 120;
const MAX_PAGES = 10;

/** The first sentence, on one line. MTerm's own texts start with "Purpose:". */
export function shortDescription(description) {
  if (typeof description !== 'string') return '';
  const text = description.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^Purpose: /, '');
  const sentence = /^.*?[.!?](?= |$)/.exec(text)?.[0] ?? text;
  if (sentence.length <= MAX_DESCRIPTION) return sentence;
  const cut = sentence.slice(0, MAX_DESCRIPTION - 1);
  return cut.slice(0, cut.lastIndexOf(' ') > 0 ? cut.lastIndexOf(' ') : cut.length) + '…';
}

export function summarizeTools(tools, readAt = new Date().toISOString()) {
  const named = tools.filter(tool => typeof tool?.name === 'string' && /^[a-zA-Z0-9_.-]{1,100}$/.test(tool.name));
  return {
    readAt,
    total: named.length,
    tools: named.slice(0, MAX_LISTED_TOOLS).map(tool => ({
      name: tool.name,
      description: shortDescription(tool.description),
      source: isPackTool(tool.name) ? 'packs' : isEngineeringTool(tool.name) ? 'mterm' : 'desktop-commander',
      // What the tool says about itself, and what this manager's read-only switch lets through. They can differ.
      readOnly: typeof tool.annotations?.readOnlyHint === 'boolean' ? tool.annotations.readOnlyHint : null,
      allowedWhenReadOnly: READ_ONLY_TOOLS.has(tool.name),
    })),
  };
}

/** Every page of the gateway's list. A partial list is an error, so the total is never too low. */
export async function readAllTools(client, options) {
  const tools = [];
  let cursor;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    // The mark keeps this read out of the count of client reads.
    const result = await client.listTools({ ...(cursor ? { cursor } : {}), _meta: { 'mterm/dashboard': true } }, options);
    tools.push(...result.tools);
    cursor = result.nextCursor;
    if (!cursor) return tools;
  }
  throw new Error('tool_list_too_long');
}
