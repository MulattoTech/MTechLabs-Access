// SPDX-License-Identifier: MIT
// AI-Change: 2027-01-01-dc-updater (Anthropic / Claude; self-reported)
// The switch itself. Runs in a hidden process of its own, so closing the window cannot leave it half done.

/**
 * Points MTerm-CLI at `target`, checks it, and goes back to `previous` if any check fails. Then does the same for the backup.
 * One at a time: the backup is only touched while MTerm-CLI has just passed its checks, so one way into the PC always stays.
 */
export async function runSwitch({ target, previous, tools, previousTools, remote }, ops) {
  const result = { switched: false, wentBack: false, blocked: false, reason: null, cloudflare: null, remote: null };
  // Looked at again here, because the question may have waited on the screen for a while.
  const blocked = await ops.blocked();
  if (blocked) { Object.assign(result, { blocked: true, reason: blocked }); ops.say(blocked); await ops.finish(result); return result; }
  await ops.begin();
  if (target) {
    const reachable = await ops.cloudflareAnswers();
    const move = async (copy, expected) => {
      await ops.point(copy); await ops.restart(); await ops.verify(copy, expected);
      result.cloudflare = await ops.cloudflareAnswers(reachable ? 60000 : 0);
      if (reachable && !result.cloudflare) throw new Error('Cloudflare could not reach MTerm-CLI any more.');
    };
    try { ops.say('Switching MTerm-CLI'); await move(target, tools); result.switched = true; ops.say('MTerm-CLI passed its checks'); }
    catch (error) {
      result.reason = error.message;
      ops.say(`MTerm-CLI failed a check, going back: ${error.message}`);
      try { await move(previous, previousTools); result.wentBack = true; ops.say('MTerm-CLI is back on the earlier version'); }
      catch (second) { result.reason += ` Going back failed too: ${second.message}`; ops.say(result.reason); }
    }
  }
  if (remote && (result.switched || !target)) {
    ops.say('Switching Remote Desktop Commander');
    result.remote = { switched: false, wentBack: false, reason: null };
    try {
      if (!target) await ops.verify(previous, previousTools).catch(error => { throw Object.assign(new Error(`MTerm-CLI itself does not pass its checks, so I left the backup alone. ${error.message}`), { untouched: true }); });
      await ops.moveRemote(remote.target); result.remote.switched = true; ops.say('Remote Desktop Commander is connected');
    } catch (error) {
      result.remote.reason = error.message;
      if (error.untouched) { ops.say(error.message); await ops.finish(result); return result; }
      ops.say(`Remote Desktop Commander failed, going back: ${error.message}`);
      try { await ops.moveRemote(remote.previous); result.remote.wentBack = true; ops.say('Remote Desktop Commander is back on the earlier version'); }
      catch (second) { result.remote.reason += ` Going back failed too: ${second.message}`; ops.say(result.remote.reason); }
    }
  }
  await ops.finish(result);
  return result;
}
