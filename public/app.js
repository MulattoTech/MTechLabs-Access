'use strict';
const $=s=>document.querySelector(s);
const state={session:null,data:null,filter:'active',query:'',hideRedeemed:false,serverOffset:0};
const escape=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const stamp=t=>t?new Date(t*1000).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}):'Not yet';
const canReport=()=>state.session?.kind!=='guild'&&['guild_member','editor','operator','administrator','owner'].includes(state.session?.role);
const labels={corroborated:'Corroborated',player_confirmed:'Player-confirmed working',likely_active:'Listed as active',unverified:'Unverified',expired:'Expired',disputed:'Disputed'};
function notice(message,error=false){const el=$('#notice');el.textContent=message;el.classList.remove('hidden');el.classList.toggle('error',error);}
async function api(path,body){const options=body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':state.session?.csrf||''},body:JSON.stringify(body)};const res=await fetch(path,options);const data=await res.json();if(!res.ok)throw new Error(data.error||'Request failed.');return data;}
async function start(){try{state.session=await api('/api/session');$('#loading').classList.add('hidden');$('#owner-link').href=state.session.ownerUrl;
  if(state.session.authenticated){$('#tracker').classList.remove('hidden');$('#login').classList.add('hidden');$('#logout').classList.remove('hidden');await loadCodes();loadPremium();}
  else{$('#login').classList.remove('hidden');$('#tracker').classList.add('hidden');$('#logout').classList.add('hidden');$('#guild-form').classList.toggle('hidden',!state.session.guildEnabled);$('#google-state').textContent=state.session.googleConfigured?'Approved Google accounts can sign in here.':'Google sign-in is awaiting owner setup. The existing Cloudflare owner login is available.';$('#account-login').firstChild.textContent=state.session.googleConfigured?'Sign in with Google or Cloudflare ':'Owner sign-in with Cloudflare ';}}
  catch(error){$('#loading').classList.add('hidden');notice(error.message,true);}}
async function loadCodes(){state.data=await api('/api/codes');state.serverOffset=state.data.serverTime-Math.floor(Date.now()/1000);render();}
function render(){const {codes,sources,scan}=state.data;const active=codes.filter(x=>['corroborated','player_confirmed','likely_active'].includes(x.status));
  const stats=[[active.length,'Active or likely active'],[codes.filter(x=>x.isNew).length,'New in the last 7 days'],[codes.filter(x=>x.redeemed).length,'Marked redeemed'],[sources.filter(x=>x.enabled&&x.last_success&&!x.last_error).length,'Sources responding']];
  $('#stats').innerHTML=stats.map(([n,label])=>`<div class="stat"><strong>${n}</strong><span>${escape(label)}</span></div>`).join('');
  $('#scan-status').textContent=scan.lease_until>now()?'A shared scan is running':scan.last_error?'Some sources need attention':scan.last_success?'Code watch is up to date':'Waiting for the first scan';
  $('#scan-dot').classList.toggle('warning',!!scan.last_error);$('#last-scan').textContent=`Last completed scan: ${stamp(scan.last_finished)}${scan.baseline_completed?'':' · Establishing the historical baseline'}`;
  $('#sources').innerHTML=sources.map(s=>`<div class="source"><strong><a href="${safeUrl(s.url)}" target="_blank" rel="noopener noreferrer">${escape(s.name)} ↗</a></strong><small>${s.enabled?`Last successful check: ${stamp(s.last_success)}`:'Available adapter · not scheduled'}</small>${s.last_error?`<small class="danger">${escape(s.last_error)}</small>`:s.enabled?`<small>${Number(s.last_count)} observations in the latest successful scan</small>`:''}</div>`).join('');
  renderList();updateClock();}
function safeUrl(value){try{const url=new URL(value);return url.protocol==='https:'?escape(url.href):'#';}catch{return '#';}}
function renderList(){if(!state.data)return;const codes=state.data.codes.filter(c=>{
  if(state.hideRedeemed&&c.redeemed)return false;
  if(state.query&&!`${c.code} ${c.rewards||''}`.toLowerCase().includes(state.query))return false;
  if(state.filter==='new')return c.isNew;
  if(state.filter==='active')return ['corroborated','player_confirmed','likely_active'].includes(c.status);
  if(state.filter==='unverified')return ['unverified','disputed'].includes(c.status);
  if(state.filter==='expired')return c.status==='expired';
  return true;});
  $('#result-count').textContent=`${codes.length} code${codes.length===1?'':'s'}${state.session.kind==='guild'?' · Your checklist belongs to this guild session':''}`;
  $('#codes').innerHTML=codes.length?codes.map(c=>{
    const css=c.status==='expired'||c.status==='disputed'?'bad':c.status==='unverified'?'warn':c.status==='likely_active'?'dim':'';
    const sources=[...new Map(c.sources.map(s=>[s.source_domain,s])).values()];
    return `<article class="code-card${c.redeemed?' redeemed':''}"><div class="card-top"><span class="badge ${css}">${escape(labels[c.status]||c.status)}</span>${c.isNew?'<span class="badge">NEW</span>':''}</div><h3 class="code-name">${escape(c.code)}</h3><p class="rewards">${escape(c.rewards||'Rewards not yet confirmed')}</p><div class="evidence">${sources.length?sources.slice(0,4).map(s=>`<a href="${safeUrl(s.source_url)}" target="_blank" rel="noopener noreferrer">${escape(s.source_domain.replace('www.',''))}</a>`).join(''):'Historical import · awaiting source evidence'}${c.expires_at?`<div>Reported expiry: ${escape(c.expires_at)}</div>`:''}${c.restrictions?`<div>${escape(c.restrictions)}</div>`:''}</div><div class="card-actions"><button class="button secondary" data-copy="${escape(c.code)}">Copy code</button><button class="button secondary" data-share="${escape(c.code)}">Code + rewards</button></div><div class="card-bottom"><label class="checkbox"><input type="checkbox" data-redeemed="${escape(c.code)}" ${c.redeemed?'checked':''}> Mark redeemed</label>${canReport()?`<select data-report="${escape(c.code)}" aria-label="Report redemption for ${escape(c.code)}"><option value="">Report result…</option value="working">Worked for me</option><option value="failed">Failed for me</option></select>`:`<span class="small muted">${state.session.kind==='guild'?'Session checklist':'Personal checklist only'}</span>`}</div></article>`;}).join(''):'<div class="empty">No codes in this view. Try another category or search.</div>';
}
function now(){return Math.floor(Date.now()/1000)+state.serverOffset;}
function updateClock(){if(!state.data)return;const s=state.data.scan,wait=Math.max(0,s.next_allowed-now()),running=s.lease_until>now();$('#refresh').disabled=wait>0||running;$('#cooldown').textContent=running?'Scan in progress':wait?`Refresh in ${Math.floor(wait/60)}m ${String(wait%60).padStart(2,'0')}s`:'Refresh available';}
$('#guild-form').addEventListener('submit',async e=>{e.preventDefault();const button=e.target.querySelector('button');button.disabled=true;try{await api('/api/guild-login',{passphrase:$('#passphrase').value});$('#passphrase').value='';await start();}catch(error){notice(error.message,true);}finally{button.disabled=false;}});
$('#request-form').addEventListener('submit',async e=>{e.preventDefault();const button=e.target.querySelector('button');button.disabled=true;try{const r=await api('/api/request-access',{email:$('#request-email').value,displayName:$('#request-name').value,website:$('#website').value});notice(r.message);e.target.reset();}catch(error){notice(error.message,true);}finally{button.disabled=false;}});
$('#logout').addEventListener('click',async()=>{try{await api('/api/logout',{});state.data=null;await start();}catch(error){notice(error.message,true);}});
$('#refresh').addEventListener('click',async()=>{try{const result=await api('/api/refresh',{});notice(result.message);state.data.scan=result.scan;updateClock();if(result.started){setTimeout(()=>loadCodes().catch(e=>notice(e.message,true)),6000);setTimeout(()=>loadCodes().catch(e=>notice(e.message,true)),15000);}}catch(error){notice(error.message,true);}});
document.querySelectorAll('[data-filter]').forEach(button=>button.addEventListener('click',()=>{state.filter=button.dataset.filter;document.querySelectorAll('[data-filter]').forEach(x=>x.classList.toggle('selected',x===button));renderList();}));
$('#search').addEventListener('input',e=>{state.query=e.target.value.toLowerCase().trim();renderList();});$('#hide-redeemed').addEventListener('change',e=>{state.hideRedeemed=e.target.checked;renderList();});
$('#codes').addEventListener('click',async e=>{const button=e.target.closest('[data-copy],[data-share]');if(!button)return;const code=button.dataset.copy||button.dataset.share;const item=state.data.codes.find(c=>c.code===code);try{await navigator.clipboard.writeText(button.dataset.share?`${code}\n${item.rewards||'Rewards not yet confirmed'}`:code);const old=button.textContent;button.textContent='Copied ✓';setTimeout(()=>button.textContent=old,1800);}catch{notice('Your browser blocked clipboard access. Select and copy the code text.',true);}});
$('#codes').addEventListener('change',async e=>{try{if(e.target.dataset.redeemed){const code=e.target.dataset.redeemed;await api('/api/redeemed',{code,redeemed:e.target.checked});state.data.codes.find(c=>c.code===code).redeemed=e.target.checked;render();}else if(e.target.dataset.report&&e.target.value){await api('/api/report',{code:e.target.dataset.report,outcome:e.target.value});notice('Your redemption report was recorded. It is separate from your personal checklist.');await loadCodes();}}catch(error){notice(error.message,true);}});

const OPPORTUNITY_FEED='https://raw.githubusercontent.com/MulattoTech/MTechLabs-Access/main/data/tacticus-opportunities.json';
let premiumLoaded=false;
async function loadPremium(){
  if(premiumLoaded)return;premiumLoaded=true;
  const root=$('#premium-offers'),status=$('#premium-status');
  const add=(parent,tag,content,css)=>{const el=document.createElement(tag);el.textContent=content;if(css)el.className=css;parent.append(el);return el;};
  const link=(parent,label,url)=>{try{const u=new URL(url);if(u.protocol!=='https:'||u.username||u.password)return;const el=add(parent,'a',label,'button secondary');el.href=u.href;el.target='_blank';el.rel='noopener noreferrer';}catch{}};
  try{
    const response=await fetch(OPPORTUNITY_FEED,{credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',signal:AbortSignal.timeout(8000)});
    if(!response.ok)throw new Error('Feed unavailable');
    const reader=response.body.getReader();let total=0;const chunks=[];for(;;){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>65536){await reader.cancel();throw new Error('Feed too large');}chunks.push(value);}
    const bytes=new Uint8Array(total);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
    const feed=JSON.parse(new TextDecoder().decode(bytes));
    if(feed.schemaVersion!==1||!Array.isArray(feed.opportunities)||feed.opportunities.length>50||!/^\d{4}-\d{2}-\d{2}$/.test(feed.checkedAt))throw Error('Invalid feed');
    const today=new Date().toISOString().slice(0,10);
    const stale=Date.now()-Date.parse(feed.checkedAt)>7*86400000;
    status.textContent='Last reviewed: '+feed.checkedAt+(stale?' ? Review is stale; verify availability':'');
    root.replaceChildren();
    for(const o of feed.opportunities){
      if(!o||typeof o.title!=='string'||!['free','paid','giveaway'].includes(o.category)||!['confirmed','availability_unconfirmed','closed','upcoming'].includes(o.status))continue;
      const closed=o.status==='closed'||(o.signupDeadline&&o.signupDeadline<today)||(o.redeemDeadline&&o.redeemDeadline<today);
      const card=add(root,'article','','code-card');
      add(card,'span',closed?'Closed / deadline passed':o.status==='confirmed'&&!stale?'Confirmed offer':o.status==='upcoming'?'Upcoming':'Availability unconfirmed','badge');
      add(card,'h3',o.title.slice(0,200),'code-name');
      for(const [label,key] of [['Reward','reward'],['Cost','cost'],['Eligibility','eligibility'],['Sign-up deadline','signupDeadline'],['Redeem by','redeemDeadline'],['Notes','notes']])if(typeof o[key]==='string')add(card,'p',label+': '+o[key].slice(0,700),'small');
      link(card,'Official source ?',o.url);if(!closed)link(card,'Claim / learn more ?',o.claimUrl);
      if(o.priceUrl)link(card,'Price source ?',o.priceUrl);
    }
    if(!root.childElementCount)add(root,'p','No reviewed opportunities currently listed.','muted');
  }catch{status.textContent='Premium feed unavailable. Public code tracking is unaffected.';premiumLoaded=false;}
}
$('#copy-guild').addEventListener('click',async()=>{
  const codes=(state.data?.codes||[]).filter(c=>!c.redeemed&&['corroborated','player_confirmed','likely_active'].includes(c.status));
  if(!codes.length){notice('No unredeemed active codes to share.');return;}
  try{await navigator.clipboard.writeText(codes.map(c=>c.code+'\n'+(c.rewards||'Rewards not yet confirmed')).join('\n\n'));notice('Guild-ready codes copied.');}catch{notice('Clipboard unavailable.',true);}
});

setInterval(updateClock,1000);start();
