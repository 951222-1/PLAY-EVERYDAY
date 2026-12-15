"""Manual navigation, reality orientation, warm palette and RWD via Chrome CDP 9334."""
import argparse
import base64
import json
from pathlib import Path
import time
import urllib.request
import websocket

p=argparse.ArgumentParser()
p.add_argument('--mode',choices=['baseline','palette','all'],default='all')
p.add_argument('--output',required=True)
a=p.parse_args()
out=Path(a.output);out.mkdir(parents=True,exist_ok=True)
req=urllib.request.Request('http://127.0.0.1:9334/json/new?http://127.0.0.1:8765/',method='PUT')
with urllib.request.urlopen(req,timeout=15) as r: tab=json.load(r)
ws=websocket.create_connection(tab['webSocketDebuggerUrl'],suppress_origin=True,timeout=25)
seq=0

def cdp(method,params=None):
    global seq
    seq+=1; ident=seq
    ws.send(json.dumps({'id':ident,'method':method,'params':params or {}}))
    while True:
        r=json.loads(ws.recv())
        if r.get('id')==ident:
            if 'error' in r: raise RuntimeError(r['error'])
            return r.get('result',{})

def ev(code):
    r=cdp('Runtime.evaluate',{'expression':code,'returnByValue':True,'awaitPromise':True})
    if 'exceptionDetails' in r:raise RuntimeError(r['exceptionDetails'])
    return r.get('result',{}).get('value')

def shot(name):
    r=cdp('Page.captureScreenshot',{'format':'png','captureBeyondViewport':False})
    (out/name).write_bytes(base64.b64decode(r['data']))

cdp('Page.enable');cdp('Runtime.enable');cdp('Network.enable')
cdp('Network.setCacheDisabled',{'cacheDisabled':True})
# Local-only smoke: block external HTTPS and use read-only empty cloud fixtures.
# Nothing in this harness can submit a lesson or touch real Supabase/Storage.
cdp('Network.setBlockedURLs',{'urls':['https://*']})
cdp('Page.addScriptToEvaluateOnNewDocument',{'source':"Object.defineProperty(window,'supabase',{get:()=>({createClient:()=>({auth:{getSession:async()=>({data:{session:null}}),onAuthStateChange(){}},from(){const q={select:()=>q,order:()=>q,range:async()=>({data:[]}),then(resolve,reject){return Promise.resolve({data:[]}).then(resolve,reject)}};return q}})}),set(){}})"})
cdp('Page.addScriptToEvaluateOnNewDocument',{'source':"window.__manualErrors=[];addEventListener('error',e=>e.message&&__manualErrors.push(e.message));addEventListener('unhandledrejection',e=>__manualErrors.push(String(e.reason)))"})
cdp('Emulation.setDeviceMetricsOverride',{'width':1440,'height':1000,'deviceScaleFactor':1,'mobile':False})
cdp('Page.navigate',{'url':'http://127.0.0.1:8765/'})
for _ in range(70):
    time.sleep(.15)
    if ev("document.readyState==='complete' && typeof renderGuide==='function'"):break

ev("go('manual');renderGuide(0);window.scrollTo({top:0,behavior:'instant'})")
report={}
if a.mode=='baseline':
    shot('manual-before.png')
else:
    report['palette']=ev("""(()=>{const color=s=>getComputedStyle(document.querySelector(s));return {next:color('#manual-next').backgroundColor,active:color('.manual-step-tab[aria-current=step]').backgroundColor,art:color('#manual-art').backgroundColor,progress:color('#manual-progress-fill').backgroundColor,illustrationStroke:getComputedStyle(document.querySelector('#manual-art path')).stroke}})()""")
    assert report['palette']['next']=='rgb(139, 99, 46)', 'Manual primary button must use warm amber, not blue: '+str(report)
    assert report['palette']['active']=='rgb(251, 242, 226)'
    assert report['palette']['illustrationStroke']=='rgb(139, 99, 46)'
    report['illustrations']=[]
    for chapter,count in [('guide',4),('plan',5)]:
        for i in range(count):
            ev(f"{'renderGuide' if chapter=='guide' else 'renderPlan'}({i})")
            colors=ev(f"[...document.querySelectorAll('#{'manual-art' if chapter=='guide' else 'plan-art'} svg *')].flatMap(e=>{{const s=getComputedStyle(e);return [s.fill,s.stroke]}})")
            assert 'rgb(0, 113, 227)' not in colors and 'rgb(232, 242, 255)' not in colors, (chapter,i,colors)
            report['illustrations'].append({'chapter':chapter,'step':i+1,'noLegacyBlue':True})
    ev("go('manual');renderGuide(0)")
    report['contrast']=ev("""(()=>{const L=c=>{const v=c.match(/[\\d.]+/g).slice(0,3).map(Number).map(x=>x/255).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4);return v[0]*.2126+v[1]*.7152+v[2]*.0722};return ['#manual-next','#manual-prev','.manual-step-tab[aria-current=step] .step-num'].map(selector=>{const s=getComputedStyle(document.querySelector(selector));return {selector,ratio:(Math.max(L(s.color),L(s.backgroundColor))+.05)/(Math.min(L(s.color),L(s.backgroundColor))+.05)}})})()""")
    assert all(x['ratio']>=4.5 for x in report['contrast']),report['contrast']
    if a.mode=='all':
        report['flow']=ev("""(()=>{renderGuide(0);const titles=[];for(let i=0;i<4;i++){titles.push(document.getElementById('manual-title').textContent);document.getElementById('manual-next').click()}const quizOpened=!document.getElementById('manual-quiz').classList.contains('hide');const locked=document.getElementById('quiz-next').disabled;document.getElementById('quiz-next').click();const stayed=quizIndex===0;document.querySelectorAll('[data-quiz-option]')[1].click();const incorrect=document.querySelectorAll('.quiz-option.incorrect').length===1;document.getElementById('quiz-next').click();for(let i=1;i<5;i++){document.querySelectorAll('[data-quiz-option]')[quizQuestions[i].answer].click();document.getElementById('quiz-next').click()}const score=quizScore;const complete=!document.getElementById('manual-quiz-complete').classList.contains('hide');document.getElementById('to-planning').click();const plans=[];for(let i=0;i<5;i++){plans.push(document.getElementById('plan-title').textContent);document.getElementById('plan-next').click()}const created=current==='create';go('manual');renderGuide(2);document.getElementById('manual-prev').click();const back=guideIndex===1;document.querySelector('[data-manual-step="3"]').click();const direct=guideIndex===3;document.getElementById('manual-facilitation').classList.remove('hide');document.getElementById('manual-planning').classList.add('hide');renderGuide(0);return {titles,quizOpened,locked,stayed,incorrect,score,complete,plans,created,back,direct,legacyWritesDisabled:!submissionsEnabled&&document.getElementById('auth-google').disabled,guestInputMatchesFlag:document.getElementById('lesson-files').disabled===!guestAttachmentsEnabled}})()""")
        assert len(report['flow']['titles'])==4 and len(report['flow']['plans'])==5
        # Guest uploads were enabled in the previous verified release; only legacy Auth writes stay disabled.
        for key in ['quizOpened','locked','stayed','incorrect','complete','created','back','direct','legacyWritesDisabled','guestInputMatchesFlag']:assert report['flow'][key],(key,report)
        assert report['flow']['score']==4
        report['planning_return']=ev("""(()=>{
          go('manual');for(let i=0;i<guideSteps.length;i++)document.getElementById('manual-next').click();
          for(let i=0;i<quizQuestions.length;i++){const answer=quizQuestions[i].answer;document.querySelectorAll('[data-quiz-option]')[i===0?(answer+1)%3:answer].click();document.getElementById('quiz-next').click()}
          const before={quizScore,quizIndex,quizAnswered};document.getElementById('to-planning').click();
          const enabled=!document.getElementById('plan-prev').disabled;document.getElementById('plan-prev').click();
          const returned=!document.getElementById('manual-quiz-complete').classList.contains('hide')&&document.getElementById('manual-planning').classList.contains('hide');
          const preserved=JSON.stringify(before)===JSON.stringify({quizScore,quizIndex,quizAnswered})&&before.quizScore===quizQuestions.length-1;
          document.getElementById('to-planning').click();const resumed=planIndex===0&&!document.getElementById('manual-planning').classList.contains('hide');
          document.getElementById('plan-prev').click();document.getElementById('quiz-result-back').click();
          const returnedToTeaching=!document.getElementById('manual-facilitation').classList.contains('hide')&&['manual-quiz','manual-quiz-complete','manual-planning'].every(id=>document.getElementById(id).classList.contains('hide'))&&guideIndex===guideSteps.length-1;
          const teachingPreserved=JSON.stringify(before)===JSON.stringify({quizScore,quizIndex,quizAnswered});
          document.getElementById('manual-next').click();const explicitRetakeResets=quizScore===0&&quizIndex===0&&!quizAnswered;
          return {enabled,returned,preserved,resumed,returnedToTeaching,teachingPreserved,explicitRetakeResets}
        })()""")
        assert all(report['planning_return'].values()),report['planning_return']
        report['orientation']=ev("""(()=>{renderGuide(1);const guide=document.getElementById('manual-title').textContent+document.getElementById('manual-copy').textContent+document.getElementById('manual-do-list').textContent;renderPlan(3);const plan=document.getElementById('plan-do-list').textContent;go('create');document.getElementById('f-title').value='節慶分享活動';document.getElementById('f-category').value='懷舊活動';document.getElementById('f-theme-preset').value='__custom__';document.getElementById('f-theme-preset').dispatchEvent(new Event('change',{bubbles:true}));document.getElementById('f-theme').value='節慶活動';document.getElementById('f-time').value='40';document.getElementById('f-target').value='依意願分享的長者';document.getElementById('f-goal').value='選擇圖片或分享經驗';document.getElementById('f-goal').dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('[data-ai-field=warm]').click();if(document.getElementById('ai-replace-dialog').open)document.getElementById('ai-replace-apply').click();const field=document.getElementById('f-warm');return {guide,plan,hint:document.getElementById('warm-orientation-hint').textContent,describedBy:field.getAttribute('aria-describedby'),demo:field.value}})()""")
        for key in ['guide','plan','hint','demo']:assert '現實導向' in report['orientation'][key],(key,report['orientation'])
        assert report['orientation']['describedBy']=='warm-orientation-hint'
        assert all(x in report['orientation']['demo'] for x in ['日期','星期','場所','不考問','不要求答對','節慶活動'])
        report['manual_entries']=ev("""(()=>{
          const cases=[],field=document.getElementById('f-warm'),original=field.value;
          for(const entry of ['sidebar','home'])for(const stage of ['guide','quiz','results','planning']){
            go('manual');if(stage==='guide')renderGuide(2);else{
              for(let i=0;i<guideSteps.length;i++)document.getElementById('manual-next').click();
              if(stage==='quiz')document.querySelectorAll('[data-quiz-option]')[0].click();else{
                for(let i=0;i<quizQuestions.length;i++){document.querySelectorAll('[data-quiz-option]')[quizQuestions[i].answer].click();document.getElementById('quiz-next').click()}
                if(stage==='planning'){document.getElementById('to-planning').click();renderPlan(2)}
              }
            }
            field.value='入口切換保留草稿';document.querySelector('.nav [data-view="home"]').click();
            document.querySelector(entry==='sidebar'?'.nav [data-view="manual"]':'#view-home [data-go="manual"]').click();
            cases.push({entry,stage,first:current==='manual'&&guideIndex===0&&!document.getElementById('manual-facilitation').classList.contains('hide'),onlyTeaching:['manual-quiz','manual-quiz-complete','manual-planning'].every(id=>document.getElementById(id).classList.contains('hide')),reset:quizScore===0&&quizIndex===0&&!quizAnswered&&planIndex===0,draftKept:field.value==='入口切換保留草稿'})
          }
          renderGuide(2);document.querySelector('.nav [data-view="manual"]').click();
          cases.push({entry:'sidebar-again',stage:'already-manual',first:guideIndex===0,onlyTeaching:!document.getElementById('manual-facilitation').classList.contains('hide'),reset:quizScore===0,draftKept:field.value==='入口切換保留草稿'});
          field.value=original;return cases
        })()""")
        assert len(report['manual_entries'])==9
        for case in report['manual_entries']:assert all(case[k] for k in ['first','onlyTeaching','reset','draftKept']),case
        ev("clearTimeout(toastTimer);document.getElementById('toast').classList.remove('show')")
        report['viewports']=[]
        for width,height in [(1440,1000),(1366,768),(768,1024),(390,844),(320,740)]:
            cdp('Emulation.setDeviceMetricsOverride',{'width':width,'height':height,'deviceScaleFactor':1,'mobile':False})
            for chapter in ['guide','plan','quiz','results']:
                ev("go('manual');document.getElementById('manual-quiz-complete').classList.add('hide');document.getElementById('manual-facilitation').classList.toggle('hide',"+('false' if chapter=='guide' else 'true')+");document.getElementById('manual-planning').classList.toggle('hide',"+('false' if chapter=='plan' else 'true')+");document.getElementById('manual-quiz').classList.toggle('hide',"+('false' if chapter=='quiz' else 'true')+");renderGuide(1);renderPlan(0);renderQuiz();window.scrollTo({top:0,behavior:'instant'});document.activeElement?.blur()")
                if chapter=='results':ev("document.getElementById('manual-quiz').classList.add('hide');document.getElementById('manual-quiz-complete').classList.remove('hide')")
                time.sleep(.1)
                metrics=ev("({width:innerWidth,scrollWidth:document.documentElement.scrollWidth})")
                assert metrics['width']==width and metrics['scrollWidth']<=width,(width,chapter,metrics)
                report['viewports'].append({'width':width,'chapter':chapter,'noOverflow':True})
                section={'guide':'manual-facilitation','plan':'manual-planning','quiz':'manual-quiz','results':'manual-quiz-complete'}[chapter]
                controls=ev("""(()=>{const r=[...document.querySelectorAll('#"""+section+""" .manual-controls>*')].map(e=>{const b=e.getBoundingClientRect();return {left:b.left,right:b.right,top:b.top,bottom:b.bottom}});return {inViewport:r.every(b=>b.left>=0&&b.right<=innerWidth),noOverlap:r.every((a,i)=>r.slice(i+1).every(b=>!(a.left<b.right&&a.right>b.left&&a.top<b.bottom&&a.bottom>b.top)))}})()""")
                assert all(controls.values()),(width,chapter,controls)
                if chapter in ['guide','plan','results'] and width in [1440,390]:
                    shot(f'{chapter}-after-{width}.png')
                    if chapter=='plan':
                        ev("document.querySelector('#manual-planning .manual-controls').scrollIntoView({block:'center',behavior:'instant'})")
                        shot(f'plan-controls-after-{width}.png')
            ev("go('create');document.getElementById('warm-orientation-hint').scrollIntoView({block:'center',behavior:'instant'})")
            form_metrics=ev("""(()=>{const hint=document.getElementById('warm-orientation-hint'),field=document.getElementById('f-warm'),r=hint.getBoundingClientRect();return {noOverflow:document.documentElement.scrollWidth<=innerWidth,hintVisible:r.height>0&&r.top>=0&&r.bottom<=innerHeight,describedBy:field.getAttribute('aria-describedby')==='warm-orientation-hint',draftRetained:field.value.includes('現實導向')}})()""")
            assert all(form_metrics.values()),(width,form_metrics)
            report.setdefault('form_viewports',[]).append({'width':width,**form_metrics})
            if width==390:shot('opening-form-after-390.png')
        report['errors']=ev('window.__manualErrors||[]')
        assert not report['errors'],report['errors']
print(json.dumps(report,ensure_ascii=False,indent=2))
(out/(a.mode+'.json')).write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
ws.close()
