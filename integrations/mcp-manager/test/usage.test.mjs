import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createCoordinator, readCoordinatorStatus } from '../lib/coordinator.mjs';

async function setup(t) {
  const stateDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'mterm-usage-'));
  const policyPath = path.join(stateDirectory, 'policy.json');
  await fs.writeFile(policyPath, JSON.stringify({ enabled: true, readOnly: false, maxInflight: 4 }));
  const open = [];
  t.after(async () => { for (const item of open) item.close(); await fs.rm(stateDirectory, { recursive: true, force: true }); });
  return {
    read: () => readCoordinatorStatus(stateDirectory, { policyPath }),
    async gateway(client) {
      const coordinator = await createCoordinator({ stateDirectory, policyPath, client, sessionId: client + open.length });
      open.push(coordinator);
      return coordinator;
    },
  };
}
function call(coordinator, ticketId, toolName, check) {
  coordinator.enqueue({ ticketId, toolName, expiresAt: Date.now() + 10000 });
  const admission = coordinator.tryAcquire(ticketId, check);
  if (admission.granted) coordinator.release(ticketId);
  return admission;
}

test('calls and list reads are totalled across gateways and survive a restart', async t => {
  const f = await setup(t);
  const web = await f.gateway('remote-web'), desktop = await f.gateway('claude-desktop');
  call(web, 'a', 'read_file');
  call(desktop, 'b', 'read_file');
  call(desktop, 'c', 'write_file');
  call(web, 'd', 'start_process', () => ({ code: -32011, message: 'refused' }));
  web.countListReads(2);
  web.close();
  (await f.gateway('remote-web')).countListReads(1);
  const { usage } = await f.read();
  assert.deepEqual(usage.tools.map(item => [item.name, item.calls]), [['read_file', 2], ['write_file', 1]]); // A refused call did not run.
  assert.deepEqual(usage.listReads.map(item => [item.client, item.count]), [['remote-web', 3]]);
  assert.ok(Date.parse(usage.since) <= Date.parse(usage.tools[0].lastUsedAt));
});

test('made-up tool names cannot grow the totals without limit', async t => {
  const f = await setup(t);
  const web = await f.gateway('remote-web');
  for (let i = 0; i < 520; i += 1) call(web, 't' + i, 'made_up_' + i);
  call(web, 'again', 'made_up_0');
  const { usage } = await f.read();
  assert.equal(usage.tools.length, 200);
  assert.deepEqual([usage.tools[0].name, usage.tools[0].calls], ['made_up_0', 2]);
});
