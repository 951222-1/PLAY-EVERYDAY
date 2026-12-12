"""Two isolated, unauthenticated browser sessions verify real shared guest publication."""
import argparse,base64,json,secrets,time,urllib.request,websocket
from pathlib import Path
p=argparse.ArgumentParser();p.add_argument('--url',default='http://127.0.0.1:8765/');p.add_argument('--output',required=True);p.add_argument('--publish',action='store_true');a=p.parse_args()
out=Path(a.output);out.mkdir(parents=True,exist_ok=True)
class CDP:
 def __init__(self,url):self.ws=websocket.create_connection(url,suppress_origin=True,timeout=80);self.seq=0
 def call(self,method,params=None):
  self.seq+=1;i=self.seq;self.ws.send(json.dumps({'id':i,'method':method,'params':params or {}}))
  while True:
   m=json.loads(self.ws.recv())
   if m.get('id')==i:
    if 'error' in m:raise RuntimeError(m['error'])
    return m.get('result',{})
 def ev(self,expr):
  r=self.call('Runtime.evaluate',{'expression':expr,'returnByValue':True,'awaitPromise':True})
  if r.get('exceptionDetails'):raise RuntimeError(r['exceptionDetails'])
  return r.get('result',{}).get('value')
with urllib.request.urlopen('http://127.0.0.1:9334/json/version') as r:browser=CDP(json.load(r)['webSocketDebuggerUrl'])
contexts=[];pages=[];report={}
def page():
 context=browser.call('Target.createBrowserContext')['browserContextId'];contexts.append(context)
 target=browser.call('Target.createTarget',{'url':'about:blank','browserContextId':context})['targetId']
 with urllib.request.urlopen('http://127.0.0.1:9334/json/list') as r:tabs=json.load(r)
 t=next(t for t in tabs if t['id']==target);c=CDP(t['webSocketDebuggerUrl']);pages.append(c)
 c.call('Page.enable');c.call('Runtime.enable');c.call('Network.enable');c.call('Network.setCacheDisabled',{'cacheDisabled':True})
 c.call('Emulation.setDeviceMetricsOverride',{'width':1366,'height':900,'deviceScaleFactor':1,'mobile':False})
 c.call('Page.addScriptToEvaluateOnNewDocument',{'source':"window.__publicErrors=[];window.__authCalls=[];addEventListener('error',e=>e.message&&__publicErrors.push(e.message));addEventListener('unhandledrejection',e=>__publicErrors.push(String(e.reason)));const f=window.fetch;window.fetch=function(input,...rest){const u=String(input?.url||input);if(u.includes('/auth/v1/'))__authCalls.push(u.split('?')[0]);return f.call(this,input,...rest)}"})
 c.call('Page.navigate',{'url':a.url})
 for _ in range(80):
  time.sleep(.15)
  if c.ev("document.readyState==='complete' && typeof go==='function' && !!document.querySelector('#home-lessons .lesson-mini')"):break
 return c
try:
 author=page();author.ev("go('create')")
 report['composition']=author.ev("({consent:!!document.getElementById('public-publish-consent'),status:!!document.getElementById('public-submit-status'),helper:!!window.PublicLessonSubmission,uploadDisabled:document.getElementById('lesson-files').disabled,googleDisabled:document.getElementById('auth-google').disabled})")
 assert all(report['composition'].values()),report['composition']
 if a.publish:
  assert author.ev("typeof publicSubmissionsEnabled!=='undefined' && publicSubmissionsEnabled && !document.querySelector('#lesson-form button[type=submit]').disabled && currentSession===null"), '免帳號文字投稿尚未啟用'
  title='功能驗證・瀏覽器免帳號公開 '+secrets.token_hex(3)
  author.ev("(()=>{document.getElementById('f-title').value="+json.dumps(title)+";document.getElementById('f-category').value='懷舊活動';document.getElementById('f-goal').value='這是公開投稿的瀏覽器功能驗證資料，驗證後會清除，不是真實活動建議。';document.getElementById('f-main').value='檢查送出後立即保存，另一個無登入、無共用瀏覽資料的訪客能看到同一筆教案。';document.getElementById('public-publish-consent').checked=true;document.getElementById('lesson-form').requestSubmit()})()")
  for _ in range(150):
   time.sleep(.4)
   state=author.ev("({state:document.getElementById('public-submit-status').dataset.state,text:document.getElementById('public-submit-status').textContent,id:document.getElementById('public-submit-status').dataset.lessonId})")
   if state.get('state') in ['success','error']:break
  report['author']=state
  # Write the receipt immediately, so a later assertion failure never hides test data to clean.
  (out/'browser.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
  assert state.get('state')=='success',state
  assert author.ev("currentSession===null && document.getElementById('auth-dialog').open===false && window.__authCalls.length===0")
  viewer=page()
  for _ in range(60):
   if viewer.ev("lessons.some(x=>x.id==="+json.dumps(state['id'])+")"):break
   time.sleep(.25)
  report['viewer']=viewer.ev("(()=>{go('library');const id="+json.dumps(state['id'])+";const row=lessons.find(x=>x.id===id);if(row)showDetail(id);return {found:!!row,title:row?.title,anonymous:currentSession===null,noAuthCalls:__authCalls.length===0,noGuestToken:!localStorage.getItem('playeveryday-guest-token'),detail:document.querySelector('#detail-content h2')?.textContent}})()")
  assert report['viewer']['found'] and report['viewer']['title']==title and report['viewer']['detail']==title
  assert all(report['viewer'][k] for k in ['anonymous','noAuthCalls','noGuestToken'])
  for width,height in [(1366,900),(390,844),(320,740)]:
   viewer.call('Emulation.setDeviceMetricsOverride',{'width':width,'height':height,'deviceScaleFactor':1,'mobile':False});viewer.ev("go('create');window.scrollTo({top:0,behavior:'instant'})");time.sleep(.1)
   assert viewer.ev('document.documentElement.scrollWidth<=innerWidth')
   if width==390:
    shot=viewer.call('Page.captureScreenshot',{'format':'png','captureBeyondViewport':False});(out/'public-form-mobile.png').write_bytes(base64.b64decode(shot['data']))
 report['errors']=[c.ev('window.__publicErrors||[]') for c in pages]
 assert all(not errors for errors in report['errors']),report['errors']
 print(json.dumps(report,ensure_ascii=False,indent=2))
finally:
 (out/'browser.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
 for c in pages:c.ws.close()
 for context in contexts:browser.call('Target.disposeBrowserContext',{'browserContextId':context})
 browser.ws.close()
