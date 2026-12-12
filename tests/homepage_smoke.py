"""Local Chrome CDP checks. Run with Python + websocket-client, isolated Chrome port 9334.
No database writes, sign-ins, uploads or remote publishing are performed.
"""
import argparse
import base64
import json
import pathlib
import time
import urllib.request
import websocket

parser = argparse.ArgumentParser()
parser.add_argument('--mode', choices=['baseline', 'composition', 'search', 'regression', 'all'], default='all')
parser.add_argument('--url', default='http://127.0.0.1:8765/')
parser.add_argument('--output', required=True)
args = parser.parse_args()
output = pathlib.Path(args.output)
output.mkdir(parents=True, exist_ok=True)
req = urllib.request.Request('http://127.0.0.1:9334/json/new?' + args.url, method='PUT')
with urllib.request.urlopen(req, timeout=15) as response:
    tab = json.load(response)
ws = websocket.create_connection(tab['webSocketDebuggerUrl'], suppress_origin=True, timeout=25)
seq = 0

def cdp(method, params=None):
    global seq
    seq += 1
    ident = seq
    ws.send(json.dumps({'id': ident, 'method': method, 'params': params or {}}))
    while True:
        message = json.loads(ws.recv())
        if message.get('id') == ident:
            if 'error' in message:
                raise RuntimeError(message['error'])
            return message.get('result', {})

def evaluate(expression):
    result = cdp('Runtime.evaluate', {'expression': expression, 'returnByValue': True, 'awaitPromise': True})
    if 'exceptionDetails' in result:
        raise RuntimeError(result['exceptionDetails'])
    return result.get('result', {}).get('value')

def screenshot(name):
    result = cdp('Page.captureScreenshot', {'format': 'png', 'captureBeyondViewport': False})
    (output / name).write_bytes(base64.b64decode(result['data']))

cdp('Page.enable')
cdp('Network.enable')
cdp('Network.setCacheDisabled', {'cacheDisabled': True})
cdp('Runtime.enable')
cdp('Page.addScriptToEvaluateOnNewDocument', {'source': "window.__uiErrors=[];addEventListener('error',e=>{if(e.message)window.__uiErrors.push(e.message)});addEventListener('unhandledrejection',e=>window.__uiErrors.push(String(e.reason)));"})
cdp('Emulation.clearDeviceMetricsOverride')
platform_scale = evaluate('window.devicePixelRatio')
cdp('Emulation.setDeviceMetricsOverride', {'width': 1366, 'height': 768, 'deviceScaleFactor': platform_scale, 'mobile': False})
cdp('Page.navigate', {'url': args.url})
for _ in range(50):
    time.sleep(.2)
    if evaluate("document.readyState==='complete' && !!document.querySelector('#home-lessons .lesson-mini')"):
        break
report = {}
if args.mode == 'baseline':
    report = evaluate("({cards:[...document.querySelectorAll('#home-lessons .lesson-mini')].map(e=>({top:e.getBoundingClientRect().top,bottom:e.getBoundingClientRect().bottom})),width:innerWidth,height:innerHeight,scrollWidth:document.documentElement.scrollWidth})")
    screenshot('before-desktop.png')
else:
    if args.mode in ['composition', 'all']:
        report['composition'] = evaluate("({search:document.getElementById('home-search')?.type==='search',quickRows:document.querySelectorAll('#view-home .quick-row').length,paths:document.querySelectorAll('#view-home .equal-paths .path').length,topics:document.querySelectorAll('[data-home-topic]').length})")
        assert report['composition']['search'], 'Home needs an embedded, labeled search form: '+str(evaluate("({url:location.href,html:document.querySelector('.home-intro')?.outerHTML,inputs:[...document.querySelectorAll('input')].map(x=>({id:x.id,type:x.type})),errors:window.__uiErrors})"))
        assert report['composition']['quickRows'] == 0, 'Remove duplicated common-work shortcuts'
        assert report['composition']['paths'] == 2, 'Preserve the two equal-priority entry paths'
        assert report['composition']['topics'] == 4, 'Provide four topic shortcuts'
        assert evaluate("document.querySelectorAll('#home-lessons .lesson-cover').length===3 && !!document.querySelector('#home-lessons .lesson-open')"), 'Sample cards need a category visual slot and a keyboard-accessible button'
    if args.mode in ['search', 'all']:
        assert evaluate("!!document.getElementById('home-search-form')"), 'Home search must exist'
        report['search'] = evaluate("(()=>{document.getElementById('category').value='音樂活動';document.getElementById('home-search').value='童年';document.getElementById('home-search-form').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));return {active:document.querySelector('.view.active').id,query:document.getElementById('search').value,category:document.getElementById('category').value,titles:[...document.querySelectorAll('#lesson-list h3')].map(x=>x.textContent)}})()")
        assert report['search']['active'] == 'view-library'
        assert report['search']['query'] == '童年' and report['search']['category'] == ''
        assert '我的童年回憶' in report['search']['titles']
        evaluate("go('home');document.getElementById('home-search').value='  音樂  ';document.getElementById('home-search').focus()")
        cdp('Input.dispatchKeyEvent', {'type':'keyDown','key':'Enter','code':'Enter','windowsVirtualKeyCode':13,'text':'\r','unmodifiedText':'\r'})
        cdp('Input.dispatchKeyEvent', {'type':'keyUp','key':'Enter','code':'Enter','windowsVirtualKeyCode':13})
        report['keyboardSearch'] = evaluate("({view:current,query:document.getElementById('search').value})")
        assert report['keyboardSearch'] == {'view':'library','query':'音樂'}, report['keyboardSearch']
        evaluate("go('home');document.querySelector('#home-lessons .lesson-open').focus()")
        cdp('Input.dispatchKeyEvent', {'type':'keyDown','key':'Enter','code':'Enter','windowsVirtualKeyCode':13,'text':'\r','unmodifiedText':'\r'})
        cdp('Input.dispatchKeyEvent', {'type':'keyUp','key':'Enter','code':'Enter','windowsVirtualKeyCode':13})
        assert evaluate("current==='detail'"), 'Sample cards must open with keyboard Enter'
        report['topics'] = evaluate("(()=>{go('home');document.querySelector('[data-home-topic=memory]').click();const memory={query:document.getElementById('search').value,category:document.getElementById('category').value,active:current};go('home');document.querySelector('[data-home-topic=movement]').click();const movement={category:document.getElementById('category').value,titles:[...document.querySelectorAll('#lesson-list h3')].map(x=>x.textContent)};go('home');document.querySelector('[data-home-topic=craft]').click();const craft={category:document.getElementById('category').value};go('home');document.querySelector('[data-home-topic=festival]').click();return {memory,movement,craft,festival:{query:document.getElementById('search').value,category:document.getElementById('category').value,active:current}}})()")
        assert report['topics']['memory']['category'] == '懷舊活動'
        assert report['topics']['movement']['category'] == '體適能/運動'
        assert '節奏踏步操' in report['topics']['movement']['titles']
        assert report['topics']['craft']['category'] == '手工藝/藝術'
        assert report['topics']['festival']['query'] == '節慶'
        assert report['topics']['festival']['category'] == ''
    if args.mode in ['regression', 'all']:
        report['contrast'] = evaluate("""(() => {
          const light=color=>{const v=color.match(/[\\d.]+/g).slice(0,3).map(Number).map(x=>x/255).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4);return v[0]*.2126+v[1]*.7152+v[2]*.0722};
          const ratio=(a,b)=>(Math.max(light(a),light(b))+.05)/(Math.min(light(a),light(b))+.05);
          const selectors=['.path.new .btn','.path.daily .btn','.lesson-cover.blue','.lesson-cover.sage','.lesson-cover.amber','#home-lessons .tag','#cloud-status','#auth-open'];
          return selectors.map(selector=>{const style=getComputedStyle(document.querySelector(selector));return {selector,ratio:ratio(style.color,style.backgroundColor)}});
        })()""")
        assert all(item['ratio'] >= 4.5 for item in report['contrast']), report['contrast']
        report['flows'] = evaluate("(()=>{go('home');document.querySelector('.path.new [data-go]').click();const manual=current;document.querySelector('[data-view=create]').click();const create=current;go('home');document.querySelector('#home-lessons .lesson-mini').click();const detail={view:current,title:document.querySelector('#detail-content h2').textContent};go('home');return {manual,create,detail,privateWritesDisabled:!submissionsEnabled&&document.getElementById('auth-google').disabled&&document.getElementById('lesson-files').disabled,publicTextEnabled:publicSubmissionsEnabled&&!document.querySelector('#lesson-form button[type=submit]').disabled}})()")
        assert report['flows']['manual'] == 'manual' and report['flows']['create'] == 'create'
        assert report['flows']['detail']['view'] == 'detail'
        # Approved change: public text writes are enabled; legacy auth/file writes must remain disabled.
        assert report['flows']['privateWritesDisabled'], 'Preserve private attachment/Auth gates'
        assert report['flows']['publicTextEnabled'], 'Enable the approved no-login public text path'
        report['viewports'] = []
        for width, height in [(1440,900),(1366,768),(1024,768),(768,1024),(390,844),(320,740)]:
            cdp('Emulation.setDeviceMetricsOverride', {'width':width,'height':height,'deviceScaleFactor':1,'mobile':False})
            evaluate("go('home');document.getElementById('home-search').value='';window.scrollTo({top:0,behavior:'instant'});document.activeElement?.blur()")
            time.sleep(.15)
            metrics = evaluate("({width:innerWidth,height:innerHeight,scrollWidth:document.documentElement.scrollWidth,background:getComputedStyle(document.body).backgroundColor,paths:[...document.querySelectorAll('.equal-paths .path')].map(e=>({width:e.getBoundingClientRect().width,height:e.getBoundingClientRect().height,borderTop:getComputedStyle(e).borderTopWidth})),cards:[...document.querySelectorAll('#home-lessons .lesson-mini')].map(e=>({top:e.getBoundingClientRect().top,bottom:e.getBoundingClientRect().bottom})),statusBorder:getComputedStyle(document.getElementById('auth-open')).borderTopWidth})")
            assert metrics['scrollWidth'] <= width, f'Horizontal page overflow: {metrics}'
            assert abs(metrics['paths'][0]['width']-metrics['paths'][1]['width']) < 1
            assert all(p['borderTop']=='1px' for p in metrics['paths']), 'Remove colored top rails'
            if width >= 1366:
                assert all(c['bottom'] <= height for c in metrics['cards']), f'All sample cards must fit desktop first screen: {metrics}'
            report['viewports'].append(metrics)
            if width in [1366,390]: screenshot(f'after-{width}.png')
    report['errors'] = evaluate('window.__uiErrors||[]')
    assert not report['errors'], report['errors']
print(json.dumps(report, ensure_ascii=False, indent=2))
(output / (args.mode+'.json')).write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
ws.close()
