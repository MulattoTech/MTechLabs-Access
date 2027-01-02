import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {secureResponse} from '../src/index.js';
const raw=readFileSync(new URL('../data/tacticus-opportunities.json',import.meta.url),'utf8');
const feed=JSON.parse(raw);
test('public premium feed is bounded, source-linked, and contains no unique codes',()=>{
 assert.equal(feed.schemaVersion,1);assert.ok(raw.length<65536);assert.match(feed.checkedAt,/^\d{4}-\d{2}-\d{2}$/);assert.ok(feed.opportunities.length<=50);
 const ids=new Set();for(const o of feed.opportunities){assert.ok(!ids.has(o.id));ids.add(o.id);assert.ok(['free','paid','giveaway'].includes(o.category));assert.ok(['confirmed','availability_unconfirmed','closed','upcoming'].includes(o.status));assert.ok(o.title&&o.cost&&o.reward&&o.eligibility);assert.ok(!Object.hasOwn(o,'code'));for(const k of ['url','claimUrl','priceUrl'])if(o[k]){const u=new URL(o[k]);assert.equal(u.protocol,'https:');assert.equal(u.username,'');assert.equal(u.password,'');}for(const k of ['signupDeadline','redeemDeadline'])if(o[k])assert.match(o[k],/^\d{4}-\d{2}-\d{2}$/);}
});
test('CSP permits only the public feed on the Code Watch page',()=>{
 const url='https://raw.githubusercontent.com/MulattoTech/MTechLabs-Access/main/data/tacticus-opportunities.json';
 const normal=secureResponse(new Response('ok')).headers.get('Content-Security-Policy');const codes=secureResponse(new Response('ok'),true).headers.get('Content-Security-Policy');
 assert.ok(!normal.includes('raw.githubusercontent.com'));assert.equal(codes,normal.replace("connect-src 'self';","connect-src 'self' "+url+';'));
});
