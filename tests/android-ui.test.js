import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const load=name=>readFile(new URL(`../public/${name}`,import.meta.url),'utf8');

test('Android dashboard is prominent, accessible, and honest about client setup',async()=>{
  const html=await load('mcp.html');
  const android=html.indexOf('id="mcp-android"'),connect=html.indexOf('id="mcp-connect"');
  assert.ok(android>=0&&android<connect,'Android panel appears before the client connection guide');
  assert.match(html,/aria-labelledby="mcp-android-heading"/);
  assert.match(html,/aria-live="polite"/);
  for(const mode of ['off','observe','control'])assert.match(html,new RegExp(`data-android-mode="${mode}"`));
  assert.match(html,/data-android-emergency="true"/);
  assert.match(html,/does not verify their sign-in/);
});

test('Android controls use revisioned API requests and fail closed',async()=>{
  const js=await load('mcp.js');
  assert.match(js,/api\('\/android',\{mode,revision:android\.revision\}\)/);
  assert.match(js,/error\.status===409/);
  assert.match(js,/snapshot\?\.connected&&csrf&&!busy/);
  assert.match(js,/policy\?\.enabled===true&&policy\?\.readOnly===false/);
  assert.match(js,/android\?\.canControl/);
  assert.match(js,/Enable time-limited Android device control\?/);
  assert.match(js,/mcp-android-countdown/);
});

test('Android dashboard has narrow-screen and keyboard focus treatments',async()=>{
  const css=await load('mcp.css');
  assert.match(css,/\.mcp-android-actions button:focus-visible/);
  assert.match(css,/@media\(max-width:600px\)\{\.mcp-android-actions/);
  assert.match(css,/button:disabled/);
});
