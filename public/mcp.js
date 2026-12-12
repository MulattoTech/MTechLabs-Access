'use strict';
const $=selector=>document.querySelector(selector);
const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let snapshot=null,csrf=null,busy=false,androidPending=false,androidStopPending=false,dirty=false,toolkitDirty=false,noticeKind=null;
const time=value=>value?new Date(value).toLocaleString():'Unknown';
const bool=value=>value===true?'Yes':value===false?'No':'Unknown';
const memory=value=>typeof value==='number'?(value<1073741824?(value/1048576).toFixed(1)+' MiB':(value/1073741824).toFixed(1)+' GiB'):'Unknown';
const amount=value=>Number.isInteger(value)?String(value):'Unknown';
const metric=(label,value)=>`<dt>${esc(label)}</dt><dd>${esc(value)}</dd>`;
const shared=status=>status?.limits?.scope==='shared-state-directory'&&Number.isInteger(status.limits.maxInflightGlobal)&&status.limits.maxInflightGlobal>=1&&status.limits.maxInflightGlobal<=64;
function updateConcurrencyPreview(){
  const value=Number($('#mcp-inflight').value);
  $('#mcp-inflight-value').textContent=Number.isInteger(value)?String(value):'—';
  document.querySelectorAll('[data-mcp-capacity]').forEach(button=>button.setAttribute('aria-pressed',String(Number(button.dataset.mcpCapacity)===value)));
  const warning=$('#mcp-capacity-warning');
  const oldGateways=(snapshot?.status?.instances||[]).filter(item=>item.state==='active'&&item.managerVersion!==snapshot?.status?.service?.version).length;
  const upgradeWarning=value>2&&oldGateways?`Reconnect ${oldGateways} active older gateway(s) before saving above 2, or those clients may reject new tools. `:'';
  const resourceWarning=value>=32?'High parallelism: CPU, disk and detached jobs are not capped. RAM/disk checks protect admission only; lower this if your PC becomes sluggish.':value>=16?'More simultaneous calls can increase CPU and disk pressure. Detached commands may continue after their tool calls complete.':'Lower concurrency keeps your PC more responsive. Connected chats do not consume a slot until they call a tool.';
  warning.textContent=upgradeWarning+resourceWarning;
  warning.classList.toggle('is-high',value>=32||Boolean(upgradeWarning));
}
function markPolicyDirty(){dirty=true;$('#mcp-policy-state').textContent='Unsaved edits. Background refresh is paused.';$('#mcp-policy-state').classList.add('mcp-policy-dirty');}
function notice(message,error=false,kind='policy'){const node=$('#mcp-notice');node.textContent=message;node.classList.remove('hidden');node.classList.toggle('error',error);noticeKind=kind;}
async function api(path,body){const response=await fetch('/admin/mcp/api'+path,body===undefined?{cache:'no-store'}:{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrf||''},body:JSON.stringify(body),cache:'no-store'});const value=await response.json();if(!response.ok){const error=Error(value.error||'The request could not be completed.');error.status=response.status;throw error;}return value;}
function evidence(label,state,detail){return `<article><h3>${esc(label)}</h3><span class="mcp-state" data-state="${state===true?'yes':state===false?'no':'unknown'}">${state===true?'Verified':state===false?'Not verified':'Unknown'}</span><p class="small muted">${esc(detail)}</p></article>`;}
function remoteStatus(remote){
  if(!remote)return '<p class="muted">Remote protocol status is unknown. No client sign-in or endpoint health has been assumed.</p>';
  const clients=remote.observedClients||[];
  const metrics=[['Local backend state',remote.state],['Streamable HTTP SDK loaded',bool(remote.sdkLoaded)],['Shared backend',bool(remote.sharedBackend)],
    ['Active / maximum HTTP requests',amount(remote.activeHttpRequests)+' / '+amount(remote.maxHttpRequests)],['Active upstream requests',amount(remote.activeUpstreamRequests)],
    ['Idle timeout (seconds)',amount(remote.idleTimeoutSeconds)],['Idle teardown deferred',bool(remote.idleTeardownDeferred)],['Last tool-list page size',amount(remote.lastToolListCount)],
    ['Resource support reported',bool(remote.resourceSupport)],['Prompt support reported',bool(remote.promptSupport)],['Last successful protocol request',time(remote.lastSuccessfulRequestAt)],
    ['Last successful tool request',time(remote.lastSuccessfulToolAt)]];
  return `<dl class="mcp-metrics">${metrics.map(([label,value])=>metric(label,value)).join('')}</dl><h3>Clients observed at protocol initialization</h3>`+
    (clients.length?`<div class="table-wrap"><table><thead><tr><th>Client-reported name</th><th>Version</th><th>Last initialized</th></tr></thead><tbody>${clients.map(client=>`<tr><td>${esc(client.name)}</td><td>${esc(client.version||'Unknown')}</td><td>${esc(time(client.lastInitializedAt))}</td></tr>`).join('')}</tbody></table></div>`:'<p class="muted">No client initialization has been recorded since this manager started.</p>')+
    '<p class="small muted">These labels are supplied by clients. They identify protocol observations, not a verified OAuth account or a persistent connection. Confirm sign-in in each client.</p>';
}
function geminiDiagnostics(remote){
  if(!remote)return '<p class="muted">Live manager status is unavailable. The historical Gemini file result above remains a dated observation, not a current connection check.</p>';
  const clients=Array.isArray(remote.observedClients)?remote.observedClients:[];
  const reported=clients.filter(item=>/^Gemini(?:$|[ ._-])/i.test(item.name||'')).sort((a,b)=>(Date.parse(b.lastInitializedAt)||0)-(Date.parse(a.lastInitializedAt)||0))[0];
  const clientInfo=reported
    ?'<dl class="mcp-metrics">'+metric('Client-reported name',reported.name)+metric('Client-reported version',reported.version||'Unknown')+metric('Last protocol initialize',time(reported.lastInitializedAt))+'</dl><p class="small muted">An initialize message reached the bridge; this is not OAuth account identity, a heartbeat, or proof that a later file call came from Gemini.</p>'
    :'<p class="muted">No Gemini-named protocol initialization is currently recorded by this manager. This does not prove that Gemini is disconnected.</p>';
  const events=remote.recentToolCalls;
  let calls;
  if(!Array.isArray(events)){
    calls='<p class="muted">This running manager does not expose recent tool-call metadata. Deployment of the corresponding origin-manager update is required before this live history is available.</p>';
  }else if(!events.length){
    calls='<p class="muted">No remote tool invocations are recorded in the bounded in-memory window. Older calls and calls before the manager update are not backfilled.</p>';
  }else{
    const rows=events.map(item=>'<tr><td>'+esc(time(item.time))+'</td><td><code>'+esc(item.toolName||'Unknown')+'</code></td><td>'+esc(item.outcome||'unknown')+'</td><td>'+esc(Number.isInteger(item.durationMs)?item.durationMs+' ms':'Unknown')+'</td></tr>').join('');
    calls='<div class="table-wrap mcp-gemini-events"><table><thead><tr><th>Completed</th><th>Tool</th><th>Outcome</th><th>Duration</th></tr></thead><tbody>'+rows+'</tbody></table></div>';
  }
  return '<h4>Gemini protocol observation (not a verified account session)</h4>'+clientInfo+
    '<h4>Recent MCP tool calls — all web clients</h4><p class="small muted"><strong>Client attribution unavailable.</strong> This stateless bridge cannot assign these calls to Gemini, ChatGPT or Claude. Tool-call metadata is held in memory, limited to 32 events, and excludes argument values, file paths and outputs.</p>'+
    calls+'<p class="small muted">Backend-wide last successful tool: '+esc(time(remote.lastSuccessfulToolAt))+
    '. Latest tool-list page size across all clients: '+esc(amount(remote.lastToolListCount))+'. Neither is Gemini-specific.</p>';
}
function coordinatorStatus(status){
  const coordinator=status?.coordinator,limits=status?.limits;
  if(!shared(status)||!coordinator||coordinator.scope!=='shared-state-directory')return '<p class="notice">Shared scheduling is not verified. Older gateways may still apply their limit per instance. Finish existing work and reconnect those clients after upgrading.</p>';
  const available=coordinator.available===true,observedCount=value=>available?amount(value):'Unknown';
  const health=available?'Available':coordinator.available===false?'Blocked — coordinator unavailable':'Unknown — shared admission is not verified';
  let result=`<dl class="mcp-metrics">${metric('Coordinator',health)}${metric('Shared in-flight limit',amount(limits.maxInflightGlobal))}${metric('Reserved slots (including uncertain calls)',observedCount(coordinator.inflight))}${metric('Queued / shared queue capacity',observedCount(coordinator.queued)+' / '+amount(coordinator.queueCapacity))}${metric('Uncertain reservations',observedCount(coordinator.uncertain))}</dl>`;
  if(!available)result+='<p class="notice">Shared state could not be verified. New tool execution fails closed; reservation and queue counts are unknown.</p>';
  if(available&&coordinator.uncertain>0)result+='<p class="notice">An uncertain call may still be running. Its reservation remains until a definitive response arrives or the owner verifies completion and repairs the reservation. No automatic retries are made.</p>';
  const clients=available?coordinator.clients||[]:[];
  if(clients.length)result+=`<h3>Shared reservations by client</h3><div class="table-wrap"><table><thead><tr><th>Client</th><th>Reserved</th><th>Queued</th><th>Uncertain</th></tr></thead><tbody>${clients.map(client=>`<tr><td>${esc(client.client)}</td><td>${amount(client.inflight)}</td><td>${amount(client.queued)}</td><td>${amount(client.uncertain)}</td></tr>`).join('')}</tbody></table></div>`;
  const events=available?coordinator.recentEvents||[]:[];
  result+='<details class="mcp-events"><summary>Recent scheduler events</summary>'+(events.length?`<div class="table-wrap"><table><thead><tr><th>Time</th><th>Event</th><th>Client</th><th>Tool</th></tr></thead><tbody>${events.map(event=>`<tr><td>${esc(time(event.time))}</td><td>${esc(event.type)}</td><td>${esc(event.client||'Unknown')}</td><td>${esc(event.toolName||'—')}</td></tr>`).join('')}</tbody></table></div>`:`<p class="muted">${available?'No recent scheduler events were returned.':'Scheduler event history is unavailable.'}</p>`)+'<p class="small muted">Bounded operational history only. Tool arguments and command output are not displayed.</p></details>';
  return result;
}
function deploymentStatus(status){
  if(!status)return '<p class="muted">Version evidence is unavailable while the manager is offline.</p>';
  const record=status.deployment;
  return `<dl class="mcp-metrics">${metric('Running manager version',status.service?.version||'Unknown')}${metric('Node.js version',status.runtime?.nodeVersion||'Unknown')}${metric('Desktop Commander version',status.runtime?.packageVersion||'Unknown')}${metric('Desktop Commander installed',bool(status.runtime?.installed))}${metric('Manager uptime (seconds)',amount(status.service?.uptimeSeconds))}${metric('Recorded source commit',record?.sourceCommit||'No installation record')}${metric('Recorded installed time',time(record?.installedAt))}${metric('Recorded Worker version',record?.workerVersion||'No installation record')}</dl>`;
}
function updateJobForm(){
  const kind=$('#mcp-job-kind').value,requiresRepo=kind!=='vm_inventory';
  $('#mcp-job-repo-fields').hidden=!requiresRepo;
  $('#mcp-job-command-wrap').hidden=kind!=='run_tests';
  $('#mcp-job-root').required=requiresRepo;
  $('#mcp-job-relative').required=requiresRepo;
}
function renderToolkit(status) {
  const toolkit=status?.toolkit,jobs=status?.toolkitJobs,fieldset=$('#mcp-toolkit-fields');
  fieldset.disabled=busy||!snapshot?.connected||!toolkit;
  const allowed=!!snapshot?.connected&&status?.policy?.enabled===true&&
    status.policy.readOnly===false&&toolkit?.capabilities?.jobs===true;
  $('#mcp-job-submit-fields').disabled=busy||!allowed;
  $('#mcp-job-submit-state').textContent=!snapshot?.connected?'The manager is offline. Job submission is disabled.':
    !toolkit?.capabilities?.jobs?'Enable durable jobs in the toolkit and save that setting first.':
    status?.policy?.readOnly!==false||status?.policy?.enabled!==true?'Unpause managed tools and explicitly enable write-capable calls to submit jobs.':
    'Jobs run under local resource limits, with explicit cancellation and no automatic retry.';
  const rootSelect=$('#mcp-job-root'),previousRoot=rootSelect.value;
  rootSelect.replaceChildren(...(toolkit?.roots||[]).map(id=>new Option(id,id)));
  if((toolkit?.roots||[]).includes(previousRoot))rootSelect.value=previousRoot;
  updateJobForm();
  if(toolkit&&!toolkitDirty){
    document.querySelectorAll('[data-mcp-capability]').forEach(node=>{node.checked=toolkit.capabilities[node.dataset.mcpCapability]===true;});
    $('#mcp-job-limit').value=String(toolkit.maxConcurrentJobs);
    $('#mcp-job-timeout').value=String(toolkit.jobTimeoutSeconds);
  }
  $('#mcp-job-limit-value').textContent=$('#mcp-job-limit').value;
  $('#mcp-toolkit-summary').textContent=toolkitDirty?'Toolkit changes are unsaved; automatic refresh is paused.':toolkit?
    'Approved repository identifiers: '+(toolkit.roots.length?toolkit.roots.join(', '):'none — configure roots locally')+
    '. Durable jobs: '+toolkit.maxConcurrentJobs+' concurrent, '+toolkit.jobTimeoutSeconds+'s timeout.':
    'Toolkit status unavailable. No permissions have been assumed.';
  if(!jobs||jobs.available!==true){$('#mcp-jobs').innerHTML='<p class="muted">Durable job history is unavailable. No queue status has been assumed.</p>';return;}
  const counts=jobs.counts||{};
  const metrics=['queued','running','succeeded','failed','cancelled','interrupted'].map(state=>metric(state,amount(counts[state]))).join('');
  const rows=jobs.recent||[];
  $('#mcp-jobs').innerHTML='<dl class="mcp-metrics">'+metrics+'</dl>'+
    (rows.length?'<div class="table-wrap"><table><thead><tr><th>Job ID</th><th>Type</th><th>State</th><th>Submitted</th><th>Control</th></tr></thead><tbody>'+
      rows.map(job=>{const cancellable=['queued','running'].includes(job.state),resumable=['failed','interrupted','cancelled'].includes(job.state);
        const action=cancellable?'cancel':resumable?'resume':null;
        return '<tr><td><code>'+esc(job.id.slice(0,8))+'</code></td><td>'+esc(job.kind)+'</td><td>'+esc(job.state)+(job.cancelRequested?' · cancel requested':'')+'</td><td>'+esc(time(job.createdAt))+'</td><td>'+
          (action?'<button class="button secondary" type="button" data-mcp-job-action="'+action+'" data-mcp-job-id="'+esc(job.id)+'">'+(action==='cancel'?'Cancel':'Resume')+'</button>':'—')+'</td></tr>';
      }).join('')+'</tbody></table></div>':'<p class="muted">No durable jobs have been submitted.</p>');
}
function renderAndroid(android,managerConnected=false,hasSnapshot=false){
  const mode=$('#mcp-android-mode'),content=$('#mcp-android-content'),installed=android&&typeof android==='object';
  if(!managerConnected){mode.textContent=hasSnapshot?'Unavailable':'Checking status';content.innerHTML='<p class="muted">Android status is unavailable until the local manager connection can be checked. Session controls are disabled.</p>';}
  else if(!installed){mode.textContent='Not installed';content.innerHTML='<p class="muted">Android gameplay is not installed on this manager.</p>';}
  else{
    const known=['off','observe','control'].includes(android.mode),until=Date.parse(android.expiresAt||''),expired=Number.isFinite(until)&&until<=Date.now();
    const labels={off:'Off',observe:'Observe only',control:'Control active'};
    mode.textContent=expired?'Expired · off':known?labels[android.mode]:'Unknown mode';
    const steps=Number.isInteger(android.remaining)?`${Math.max(0,android.remaining)} steps remaining`:'Step budget unknown';
    const end=Number.isFinite(until)?time(android.expiresAt):'No expiry reported';
    const countdown=Number.isFinite(until)?`${Math.max(0,Math.ceil((until-Date.now())/1000))} seconds`:'No countdown';
    const actions=Array.isArray(android.actions)?android.actions:[];
    const actionList=actions.length?actions.map(item=>`<span class="mcp-android-chip">${esc(item)}</span>`).join(''):'<span class="muted">No actions reported</span>';
    content.innerHTML=`<div class="mcp-android-device"><div><span class="mcp-android-kicker">SELECTED PROFILE</span><strong>${esc(android.label||'Android profile')}</strong></div><span class="mcp-android-presence">${android.busy?'Action in progress':'No action running'}</span></div><div class="mcp-android-facts"><div><span>Step budget</span><strong>${esc(steps)}</strong></div><div><span>Control window ends</span><strong>${esc(end)}</strong><small id="mcp-android-countdown">${esc(countdown)}</small></div><div><span>Last screen observed</span><strong>${esc(android.lastScreen||'Not observed')}</strong><small>${esc(time(android.lastObservedAt))}</small></div><div><span>Last outcome</span><strong>${esc(android.lastOutcome||'No outcome reported')}</strong></div></div><div class="mcp-android-supported"><span>Reported actions</span><div>${actionList}</div></div>${expired?'<p class="mcp-android-expired" role="status">The control window expired. The session is treated as off; start a new session explicitly if needed.</p>':''}`;
  }
  const ready=Boolean(managerConnected&&csrf),policy=snapshot?.status?.policy,managerAllows=policy?.enabled===true&&policy?.readOnly===false;
  const observe=$('[data-android-mode="observe"]'),control=$('[data-android-mode="control"]'),stop=$('[data-android-stop]');
  observe.disabled=!ready||!installed||androidPending||busy;
  control.disabled=!ready||!installed||androidPending||busy||android?.busy===true||!android?.canControl||!managerAllows||Boolean(android?.expiresAt&&Date.parse(android.expiresAt)<=Date.now());
  control.title=!managerAllows?'Enable manager execution and disable read-only policy first.':'';
  // Stop bypasses page mutations, device busy state, manager policy, and mode pending state.
  stop.disabled=!ready||!installed||androidStopPending;
}
function render(){
  const value=snapshot,status=value?.status,entries=status?.inventory?.entries||[],tested=entries.filter(item=>item.tested===true).length,isShared=shared(status);
  $('#mcp-owner').textContent=value?`Signed in as ${value.owner}. Local tool management remains owner-only.`:'Owner session unavailable.';
  $('#mcp-observed').textContent=value?`Checked ${time(value.observedAt)}`:'Not checked';
  $('#mcp-evidence').innerHTML=evidence('Service configuration',value?.configured,value?.configured?'The Worker has an approved fixed origin and protected service credential.':'The private local-manager connection is not configured.')+
    evidence('Manager connection',value?.connected,value?.connected?'The local manager returned a valid status response.':'The PC, manager or private route may be unavailable. Controls remain disabled.')+
    evidence('Recorded client tests',entries.length?tested>0:null,entries.length?`${tested} of ${entries.length} inventory entries have recorded passing tests. These do not verify current browser sign-in.`:'No client test evidence has been returned.');
  renderAndroid(status?.android,value?.connected===true,Boolean(value));
  $('#mcp-policy-fields').disabled=busy||!value?.connected||!status?.policyValid;
  if(!dirty&&status?.policy){$('#mcp-enabled').checked=status.policy.enabled;$('#mcp-readonly').checked=status.policy.readOnly;$('#mcp-inflight').value=String(status.policy.maxInflight);}
  updateConcurrencyPreview();
  $('#mcp-inflight-label').textContent=isShared?'Simultaneous tool calls across enrolled gateways':'Simultaneous tool calls per managed instance (legacy)';
  $('#mcp-policy-scope').textContent=isShared?'The shared limit applies across upgraded local clients and the remote bridge. It does not cap CPU use or detached background jobs.':'Shared coordination is not verified. This older status reports only per-instance limits; it does not establish a combined request cap.';
  $('#mcp-policy-state').textContent=dirty?'Unsaved edits. Background refresh is paused.':!value?.connected?'Policy is unavailable. Refresh status before sending or retrying a change.':!status?.policyValid?'Local policy is invalid. Repair it on the PC before making changes here.':`Current policy: ${status.policy.enabled?(isShared&&status.coordinator?.available!==true?'enabled, execution blocked until shared admission is verified':'accepting new calls'):'paused'}, ${status.policy.readOnly?'read-only tools':'write-capable tools'}, up to ${status.policy.maxInflight} concurrent call(s) ${isShared?'across enrolled gateways':'per instance (legacy)'}.`;
  $('#mcp-policy-state').classList.toggle('mcp-policy-dirty',dirty);
  $('#mcp-remote-status').innerHTML=remoteStatus(status?.remoteMcp);
  $('#mcp-gemini-live').innerHTML=geminiDiagnostics(status?.remoteMcp);
  $('#mcp-coordinator').innerHTML=status?coordinatorStatus(status):'<p class="muted">Scheduler status is unknown while the manager is offline.</p>';
  $('#mcp-deployment').innerHTML=deploymentStatus(status);
  const resources=status?.resources,limits=status?.limits;
  $('#mcp-resources').innerHTML=status?`<dl class="mcp-metrics">${metric('Available / total RAM',memory(resources?.freeMemoryBytes)+' / '+memory(resources?.totalMemoryBytes))}${metric('Memory admission floor',memory(resources?.lowMemoryFloorBytes))}${metric('Manager resident memory',memory(resources?.managerResidentBytes))}${metric('Manager JavaScript heap used',memory(resources?.managerHeapUsedBytes))}${metric('Resource-gated tool admission',resources?.admissionOpen===true?'Open':resources?.admissionOpen===false?'Closed':'Unknown')}${metric('Installation disk free / total',memory(resources?.disk?.freeBytes)+' / '+memory(resources?.disk?.totalBytes))}${metric('Disk admission floor',memory(resources?.lowDiskFloorBytes))}${metric(isShared?'Shared queue capacity':'Queue capacity per instance (legacy)',amount(isShared?limits?.queueCapacityGlobal:limits?.queueCapacityPerInstance))}${metric('Detached jobs capped',bool(limits?.detachedJobsCapped))}</dl>${status.diagnosticCounts?.warnings?'<p class="notice">The local manager reported '+amount(status.diagnosticCounts.warnings)+' warning(s). Detailed diagnostics stay on the PC.</p>':''}`:'<p class="muted">Resources are unknown while the local manager is offline. No zero or healthy value has been assumed.</p>';
  $('#mcp-inventory').innerHTML=entries.length?`<table><thead><tr><th>Server / client</th><th>Route</th><th>Managed policy</th><th>Configured</th><th>Live evidence</th><th>Recorded test</th></tr></thead><tbody>${entries.map(item=>`<tr><td class="mcp-client-name"><strong>${esc(item.name||item.id)}</strong><span class="small">${esc(item.client)}</span></td><td>${esc(item.transport)}</td><td>${item.management==='managed'?'Managed local':item.management==='hosted'?'Hosted — own controls':'Unmanaged — own controls'}</td><td>${bool(item.configured)}</td><td>${item.management==='managed'&&item.connection==='connected'?'Active initialized heartbeat':esc(item.connection)}</td><td>${bool(item.tested)}</td></tr>`).join('')}</tbody></table><p class="small muted">Inventory captured ${esc(time(status.inventory.generatedAt))}. Hosted and unmanaged entries are informational, not controlled by this page.</p>`:'<p class="muted">No inventory evidence is available. This does not mean no other MCP servers exist.</p>';
  const instances=status?.instances||[],older=instances.filter(item=>item.state==='active'&&item.managerVersion!==status?.service?.version);
  $('#mcp-instances').innerHTML=(instances.length?`<table><thead><tr><th>Client</th><th>Heartbeat</th><th>Initialized</th><th>Manager version</th><th>Resident memory</th><th>In flight</th><th>Queued</th><th>Last seen</th></tr></thead><tbody>${instances.map(item=>`<tr><td class="mcp-client-name">${esc(item.client||item.id)}</td><td>${esc(item.state)}</td><td>${bool(item.initialized)}</td><td>${esc(item.managerVersion||'Unknown')}</td><td>${memory(item.residentBytes)}</td><td>${amount(item.inflight)}</td><td>${amount(item.queued)}</td><td>${esc(time(item.lastSeenAt))}</td></tr>`).join('')}</tbody></table>`:'<p class="muted">No managed instance heartbeats reported. Local clients normally start their MCP processes on demand.</p>')+
    (older.length?`<p class="notice">${older.length} active instance(s) report an older or unknown manager version. Their shared scheduling is not verified. Finish existing work, then reopen those client connections to load the current gateway.</p>`:'');
  renderToolkit(status);
}
async function refresh(){if(busy)return;busy=true;$('#mcp-refresh').disabled=true;try{snapshot=await api('/status');csrf=snapshot.csrf;if(!snapshot.connected)notice(snapshot.configured?'Local manager is unavailable. Policy state could not be verified; check its PC service and private route before retrying.':'Private manager connection is not configured. Status is unavailable and controls are disabled.',true,'connection');else if(noticeKind==='connection'){$('#mcp-notice').classList.add('hidden');noticeKind=null;}}catch(error){snapshot=null;csrf=null;notice(error.message,true,'connection');}finally{busy=false;$('#mcp-refresh').disabled=false;render();}}
async function latestAndroidStatus(){const latest=await api('/status');snapshot=latest;csrf=latest.csrf;render();return latest;}
const androidActions=$('#mcp-android-actions');
androidActions.addEventListener('click',async event=>{
  const stop=event.target.closest('[data-android-stop]');
  if(stop){
    if(stop.disabled||androidStopPending)return;
    const current=snapshot?.status?.android;if(!current||!snapshot?.connected||!csrf)return;
    androidStopPending=true;renderAndroid(current,snapshot.connected,true);
    try{
      await api('/android',{mode:'off',revision:current.revision});
      notice('Stop request sent to the Android session.');
    }catch(error){
      if(error.status===409){
        try{const latest=await latestAndroidStatus(),fresh=latest?.status?.android;
          if(latest?.connected&&fresh&&fresh.revision){await api('/android',{mode:'off',revision:fresh.revision});notice('Stop request sent using the latest session revision.');}
          else notice('Stop was rejected because the session revision changed. The latest revision is unavailable; refresh status and try again.',true);
        }catch(retryError){notice(retryError.message,true);}
      }else notice(error.message,true);
    }finally{androidStopPending=false;renderAndroid(snapshot?.status?.android,snapshot?.connected===true,Boolean(snapshot));if(!busy)await refresh();}
    return;
  }
  const button=event.target.closest('[data-android-mode]');
  if(!button||button.disabled||busy||androidPending)return;
  const android=snapshot?.status?.android,mode=button.dataset.androidMode;
  if(!android||!['observe','control'].includes(mode)||!snapshot?.connected||!csrf)return;
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(android.revision||'')){notice('Android session revision is unavailable. Refresh status before changing its mode.',true);return;}
  if(mode==='control'&&!confirm('Enable time-limited Android device control? This can send gameplay actions to the connected device.'))return;
  androidPending=true;renderAndroid(android,true,true);
  try{await api('/android',{mode,revision:android.revision});notice(mode==='observe'?'Observe-only mode requested.':'Control requested. Confirm the session status below.');}
  catch(error){if(error.status===409){try{await latestAndroidStatus();notice('Session changed in another client. Review the refreshed status before retrying.',true);}catch(refreshError){notice(refreshError.message,true);}}else notice(error.message,true);}
  finally{androidPending=false;renderAndroid(snapshot?.status?.android,snapshot?.connected===true,Boolean(snapshot));if(!busy)await refresh();}
});
$('#mcp-refresh').addEventListener('click',()=>refresh());
$('#mcp-copy-endpoint').addEventListener('click',async()=>{const input=$('#mcp-endpoint');try{await navigator.clipboard.writeText(input.value);notice('Endpoint URL copied. Complete OAuth owner sign-in separately in each AI client.');}catch{input.focus();input.select();notice('Select and copy the endpoint URL, then complete owner sign-in separately in each AI client.');}});
$('#mcp-policy').addEventListener('change',markPolicyDirty);
$('#mcp-inflight').addEventListener('input',()=>{updateConcurrencyPreview();markPolicyDirty();});
document.querySelectorAll('[data-mcp-capacity]').forEach(button=>button.addEventListener('click',()=>{
  $('#mcp-inflight').value=button.dataset.mcpCapacity;
  updateConcurrencyPreview();
  markPolicyDirty();
}));
$('#mcp-policy').addEventListener('submit',async event=>{event.preventDefault();if(busy||!csrf||!snapshot?.connected||!snapshot.status?.policyValid)return;
  const policy={enabled:$('#mcp-enabled').checked,readOnly:$('#mcp-readonly').checked,maxInflight:Number($('#mcp-inflight').value)};
  const oldGateways=(snapshot.status.instances||[]).filter(item=>item.state==='active'&&item.managerVersion!==snapshot.status.service?.version).length;
  if(policy.maxInflight>2&&oldGateways&&!confirm(`${oldGateways} older gateway(s) are still active. They may reject tool calls after raising the limit above 2 until their Codex/Claude sessions are reopened. Continue anyway?`))return;
  if(!policy.readOnly&&snapshot.status.policy.readOnly&&!confirm('Allow write-capable tools in managed local Desktop Commander clients? This can permit file changes and terminal commands within their existing local permissions. Hosted and unmanaged clients are unaffected.'))return;
  busy=true;$('#mcp-policy-fields').disabled=true;$('#mcp-refresh').disabled=true;
  try{await api('/policy',policy);dirty=false;notice('Policy verified by the local manager. It applies to new managed tool calls; running commands were not interrupted.');}
  catch(error){notice(error.message,true);dirty=false;}
  finally{busy=false;$('#mcp-refresh').disabled=false;await refresh();}
});
$('#mcp-toolkit').addEventListener('change',()=>{toolkitDirty=true;$('#mcp-toolkit-summary').textContent='Toolkit settings have unsaved changes.';});
$('#mcp-job-limit').addEventListener('input',()=>{$('#mcp-job-limit-value').textContent=$('#mcp-job-limit').value;toolkitDirty=true;});
$('#mcp-toolkit').addEventListener('submit',async event=>{
  event.preventDefault();const current=snapshot?.status?.toolkit;
  if(busy||!csrf||!snapshot?.connected||!current)return;
  const capabilities={};
  document.querySelectorAll('[data-mcp-capability]').forEach(node=>{capabilities[node.dataset.mcpCapability]=node.checked;});
  const settings={capabilities,maxConcurrentJobs:Number($('#mcp-job-limit').value),jobTimeoutSeconds:Number($('#mcp-job-timeout').value)};
  const elevated=['testRun','repoWrite','vmPower','jobs'].filter(key=>settings.capabilities[key]&&!current.capabilities[key]);
  if(elevated.length&&!confirm('Enable additional local execution permissions: '+elevated.join(', ')+
    '? The global read-only policy must also be disabled for write-capable tools. These permissions affect new calls from connected AI clients.'))return;
  busy=true;fieldsetStatus(true);
  try{await api('/toolkit',settings);toolkitDirty=false;notice('Toolkit settings verified by the local manager.');}
  catch(error){notice(error.message,true);}
  finally{busy=false;await refresh();}
});
function fieldsetStatus(disabled){$('#mcp-toolkit-fields').disabled=disabled;$('#mcp-refresh').disabled=disabled;}
$('#mcp-job-kind').addEventListener('change',updateJobForm);
$('#mcp-job-submit').addEventListener('submit',async event=>{
  event.preventDefault();
  if(busy||!csrf||!snapshot?.connected||$('#mcp-job-submit-fields').disabled)return;
  const kind=$('#mcp-job-kind').value;
  const body={kind};
  if(kind!=='vm_inventory'){
    body.rootId=$('#mcp-job-root').value;
    body.relativePath=$('#mcp-job-relative').value;
    if(!body.rootId||!body.relativePath){notice('Choose an approved root and the repository-relative directory.',true);return;}
    if(kind==='run_tests')body.command=$('#mcp-job-command').value;
  }
  if(kind==='run_tests'&&!confirm('Run the selected project test? Package scripts may execute arbitrary code inside this approved local repository.'))return;
  if(!['vm_inventory','repo_diagnostics','run_tests'].includes(kind))return;
  busy=true;$('#mcp-job-submit-fields').disabled=true;
  try{
    const result=await api('/jobs/submit',body);
    notice('Queued '+kind+' as '+result.job.id.slice(0,8)+'. Watch its state below.');
  }catch(error){notice(error.message,true);}
  finally{busy=false;await refresh();}
});
$('#mcp-jobs').addEventListener('click',async event=>{
  const button=event.target.closest('[data-mcp-job-action]');
  if(!button||busy||!snapshot?.connected||!csrf)return;
  const action=button.dataset.mcpJobAction,id=button.dataset.mcpJobId;
  if(!/^[a-f0-9-]{36}$/.test(id)||!['cancel','resume'].includes(action))return;
  const caution=action==='resume'?'Confirm you inspected the previous outcome. Resuming may repeat effects from an interrupted job.':
    'Cancel this job? A running command may still need separate verification after cancellation.';
  if(!confirm(caution))return;
  busy=true;button.disabled=true;
  try{await api('/jobs/'+action,action==='resume'?{id,confirm:true}:{id});notice('Job '+action+' request acknowledged by the local manager.');}
  catch(error){notice(error.message,true);}
  finally{busy=false;await refresh();}
});
document.addEventListener('visibilitychange',()=>{if(!document.hidden && !dirty && !toolkitDirty)refresh();});
setInterval(()=>{if(!document.hidden && !dirty && !toolkitDirty && !busy)refresh();},30000);
setInterval(()=>{const android=snapshot?.status?.android,node=$('#mcp-android-countdown');if(!node||!android)return;const expires=Date.parse(android.expiresAt||'');if(Number.isFinite(expires)){const left=Math.max(0,Math.ceil((expires-Date.now())/1000));node.textContent=`${left} seconds${left===0?' · expired':''}`;if(left===0&&$('#mcp-android-mode').textContent!=='Expired · off')renderAndroid(android,snapshot?.connected===true,true);}},1000);
refresh();
