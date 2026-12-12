import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';

const load=name=>readFile(new URL(`../public/${name}`,import.meta.url),'utf8');

test('Android dashboard is prominent, accessible, and honest about client setup',async()=>{
  const html=await load('mcp.html');
  const android=html.indexOf('id="mcp-android"'),connect=html.indexOf('id="mcp-connect"');
  assert.ok(android>=0&&android<connect,'Android panel appears before the client connection guide');
  assert.match(html,/aria-labelledby="mcp-android-heading"/);
  assert.match(html,/aria-live="polite"/);
  for(const mode of ['observe','control'])assert.match(html,new RegExp(`data-android-mode="${mode}"`));
  assert.match(html,/data-android-stop/);
  assert.match(html,/Screenshots can expose private information/);
  assert.match(html,/does not verify their sign-in/);
});

test('Android controls use revisioned API requests and fail closed',async()=>{
  const js=await load('mcp.js');
  assert.match(js,/api\('\/android',\{mode:'off',revision:current\.revision\}\)/);
  assert.match(js,/api\('\/android',\{mode,revision:android\.revision\}\)/);
  assert.match(js,/error\.status===409/);
  assert.match(js,/Stop bypasses page mutations, device busy state, manager policy, and mode pending state/);
  assert.match(js,/policy\?\.enabled===true&&policy\?\.readOnly===false/);
  assert.match(js,/android\?\.canControl/);
  assert.match(js,/Enable time-limited Android device control\?/);
  assert.match(js,/mcp-android-countdown/);
  assert.match(js,/steps remaining/);
  assert.doesNotMatch(js,/Session revision/);
});

test('Android dashboard has narrow-screen and keyboard focus treatments',async()=>{
  const css=await load('mcp.css');
  assert.match(css,/\.mcp-android-actions button:focus-visible/);
  assert.match(css,/@media\(max-width:600px\)\{\.mcp-android-facts/);
  assert.match(css,/button:disabled/);
});

test('Android controls work in headless Edge and Chrome against local API mocks',async t=>{
  if(process.env.RUN_ANDROID_BROWSER_TESTS!=='1'){t.skip('Set RUN_ANDROID_BROWSER_TESTS=1 to run local Playwright browser coverage.');return;}
  const python=String.raw`
import json, os, threading, time
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from playwright.sync_api import sync_playwright

root=Path(os.environ['ANDROID_UI_ROOT'])
state={'mode':'control','busy':True,'revision':'123e4567-e89b-42d3-a456-426614174000','remaining':7,'expires':time.time()+120,'readonly':False,'connected':True,'installed':True,'delay_status':False,'stale_next':False}
requests=[]
class Handler(BaseHTTPRequestHandler):
  def log_message(self,*args): pass
  def do_GET(self):
    if self.path.endswith('/api/status'):
      if state['delay_status']:time.sleep(.55)
      android={'mode':state['mode'],'revision':state['revision'],'label':'Pixel Test Device','canControl':True,'expiresAt':datetime.fromtimestamp(state['expires'],timezone.utc).isoformat(),'remaining':state['remaining'],'busy':state['busy'],'lastScreen':'Home screen','lastOutcome':'Ready','actions':['tap','swipe'],'lastObservedAt':datetime.now(timezone.utc).isoformat()}
      result={'csrf':'local-csrf','connected':state['connected'],'configured':True,'owner':'local-test','observedAt':datetime.now(timezone.utc).isoformat(),'status':{'android':android if state['installed'] else None,'policy':{'enabled':True,'readOnly':state['readonly'],'maxInflight':1},'policyValid':True,'instances':[],'service':{'version':'test'},'inventory':{'entries':[],'generatedAt':None},'toolkit':None,'toolkitJobs':None,'resources':{},'limits':{}}}
      payload=json.dumps(result).encode();self.send_response(200);self.send_header('Content-Type','application/json');self.send_header('Content-Length',str(len(payload)));self.end_headers();self.wfile.write(payload);return
    paths={'/admin/mcp':'mcp.html','/admin/mcp/assets/mcp.js':'mcp.js','/admin/mcp/assets/mcp.css':'mcp.css','/admin/mcp/assets/style.css':'style.css'}
    path=paths.get(self.path)
    if not path:self.send_error(404);return
    body=(root/'public'/path).read_bytes();kind='text/html' if path.endswith('.html') else 'text/css' if path.endswith('.css') else 'application/javascript'
    self.send_response(200);self.send_header('Content-Type',kind+'; charset=utf-8');self.send_header('Content-Length',str(len(body)));self.end_headers();self.wfile.write(body)
  def do_POST(self):
    size=int(self.headers.get('Content-Length','0'));body=json.loads(self.rfile.read(size) or b'{}')
    if self.path.endswith('/android'):
      requests.append(body)
      if state['stale_next']:
        state['stale_next']=False;state['revision']='123e4567-e89b-42d3-a456-426614174001';payload=json.dumps({'error':'revision changed'}).encode();self.send_response(409);self.send_header('Content-Type','application/json');self.send_header('Content-Length',str(len(payload)));self.end_headers();self.wfile.write(payload);return
      state['mode']=body.get('mode',state['mode']);state['busy']=False
      payload=json.dumps({'android':{'mode':state['mode']}}).encode();self.send_response(200);self.send_header('Content-Type','application/json');self.send_header('Content-Length',str(len(payload)));self.end_headers();self.wfile.write(payload);return
    self.send_error(404)
server=ThreadingHTTPServer(('127.0.0.1',0),Handler);threading.Thread(target=server.serve_forever,daemon=True).start();origin=f'http://127.0.0.1:{server.server_port}'
def run(executable):
  state.update({'mode':'control','busy':True,'expires':time.time()+120,'readonly':False,'connected':True,'installed':True,'delay_status':False,'stale_next':False});requests.clear()
  with sync_playwright() as p:
    browser=p.chromium.launch(headless=True,executable_path=executable)
    page=browser.new_page(viewport={'width':1280,'height':900});page.set_default_timeout(8000);page.on('dialog',lambda dialog:dialog.accept());page.on('pageerror',lambda error: print('pageerror',str(error),flush=True));page.on('requestfailed',lambda req: print('failed request',req.url,flush=True));page.goto(origin+'/admin/mcp');page.wait_for_timeout(1000)
    assert page.locator('#mcp-android-mode').inner_text()=='Control active'
    assert '7 steps remaining' in page.locator('#mcp-android-content').inner_text()
    assert '123e4567' not in page.locator('#mcp-android-content').inner_text()
    assert page.locator('[data-android-mode="control"]').is_disabled()
    assert not page.locator('[data-android-stop]').is_disabled()
    state['delay_status']=True;state['stale_next']=True;page.locator('#mcp-refresh').click();page.wait_for_timeout(80)
    page.locator('[data-android-stop]').click();page.wait_for_function("document.querySelector('#mcp-android-mode').textContent === 'Off'",timeout=8000)
    assert [request['mode'] for request in requests[-2:]]==['off','off']
    assert requests[-1]['revision']=='123e4567-e89b-42d3-a456-426614174001'
    state['delay_status']=False;state['readonly']=True;state['busy']=False
    page.locator('#mcp-refresh').click();page.wait_for_function("document.querySelector('#mcp-readonly').checked")
    assert page.locator('[data-android-mode="control"]').is_disabled()
    page.locator('[data-android-mode="observe"]').click();page.wait_for_function("document.querySelector('#mcp-android-mode').textContent === 'Observe only'")
    assert requests[-1]['mode']=='observe'
    page.locator('[data-android-stop]').click();page.wait_for_function("document.querySelector('#mcp-android-mode').textContent === 'Off'")
    assert requests[-1]['mode']=='off'
    state['readonly']=False;page.locator('#mcp-refresh').click();page.wait_for_function("!document.querySelector('#mcp-readonly').checked")
    page.locator('[data-android-mode="control"]').click();page.wait_for_function("document.querySelector('#mcp-android-mode').textContent === 'Control active'")
    assert requests[-1]['mode']=='control'
    page.set_viewport_size({'width':390,'height':844});page.wait_for_timeout(50)
    assert page.locator('.mcp-android-actions').evaluate("e => getComputedStyle(e).display")=='grid'
    assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')
    page.wait_for_function("!document.querySelector('#mcp-refresh').disabled");state['expires']=time.time()+1.3;page.locator('#mcp-refresh').click();page.wait_for_function("!document.querySelector('#mcp-refresh').disabled")
    page.wait_for_function("document.querySelector('#mcp-android-mode').textContent === 'Expired · off'",timeout=6000)
    assert page.locator('#mcp-android-mode').inner_text()=='Expired · off',page.locator('#mcp-android-mode').inner_text()
    assert 'steps remaining' in page.locator('#mcp-android-content').inner_text()
    assert requests[-1]['mode']=='control'
    state['connected']=False;page.reload();page.wait_for_function("document.querySelector('#mcp-android-mode').textContent === 'Unavailable'")
    assert page.locator('[data-android-stop]').is_disabled()
    state['connected']=True;state['installed']=False;page.reload();page.wait_for_function("document.querySelector('#mcp-android-mode').textContent === 'Not installed'")
    browser.close()
for executable in [r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe',r'C:\Program Files\Google\Chrome\Application\chrome.exe']:
  if not Path(executable).exists():raise RuntimeError('Missing browser: '+executable)
  run(executable)
server.shutdown()
print('Headless Edge and Chrome passed local Android UI mocks.')
`;
  const result=spawnSync('python',['-c',python],{encoding:'utf8',timeout:120000,env:{...process.env,ANDROID_UI_ROOT:process.cwd()}});
  assert.equal(result.status,0,result.stdout+'\n'+result.stderr);
  assert.match(result.stdout,/Headless Edge and Chrome passed/);
});
