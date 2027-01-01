// SPDX-License-Identifier: MIT
// AI-Change: 2027-01-01-dc-updater (Anthropic / Claude; self-reported)
// The switch itself. Runs in a hidden process of its own, so closing the window cannot leave it half done.

/** Points MRDC at `target`, checks it, and goes back to `previous` if any check fails. Then does the same for the backup. */
export async function runSwitch({ target, previous, tools, previousTools, remote }, ops) {
  const result = { switched: false, wentBack: false, reason: null, cloudflare: null, remote: null };
  await ops.begin();
  if (target) {
    const reachable = await ops.cloudflareAnswers();
    const move = async (copy, expected) => {
      await ops.point(copy); await ops.restart(); await ops.verify(copy, expected);
      result.cloudflare = await ops.cloudflareAnswers(reachable ? 60000 : 0);
      if (reachable && !result.cloudflare) throw new Error('Cloudflare could not reach MRDC any more.');
    };
    try { ops.say('Switching MRDC'); await move(target, tools); result.switched = true; ops.say('MRDC passed its checks'); }
    catch (error) {
      result.reason = error.message;
      ops.say(`MRDC failed a check, going back: ${error.message}`);
      try { await move(previous, previousTools); result.wentBack = true; ops.say('MRDC is back on the earlier version'); }
      catch (second) { result.reason += ` Going back failed too: ${second.message}`; ops.say(result.reason); }
    }
  }
  if (remote && (result.switched || !target)) {
    ops.say('Switching Remote Desktop Commander');
    result.remote = { switched: false, wentBack: false, reason: null };
    try { await ops.moveRemote(remote.target); result.remote.switched = true; ops.say('Remote Desktop Commander is connected'); }
    catch (error) {
      result.remote.reason = error.message;
      ops.say(`Remote Desktop Commander failed, going back: ${error.message}`);
      try { await ops.moveRemote(remote.previous); result.remote.wentBack = true; ops.say('Remote Desktop Commander is back on the earlier version'); }
      catch (second) { result.remote.reason += ` Going back failed too: ${second.message}`; ops.say(result.remote.reason); }
    }
  }
  await ops.finish(result);
  return result;
}
