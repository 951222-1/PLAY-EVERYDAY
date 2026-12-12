"""Live public RPC test. Creates one clearly labeled synthetic lesson; admin must clean its reported id afterwards."""
import argparse,hashlib,json,re,secrets,time,urllib.request,urllib.error
from pathlib import Path
p=argparse.ArgumentParser();p.add_argument('--output',required=True);p.add_argument('--publish',action='store_true');a=p.parse_args()
config=Path('supabase-config.js').read_text(encoding='utf-8')
url_match=re.search(r"url:\s*'([^']+)'",config)
key_match=re.search(r"publishableKey:\s*'([^']+)'",config)
assert url_match and key_match, 'Missing public browser configuration'
url=url_match.group(1)
key=key_match.group(1)

def request(path,data=None,method=None):
    payload=None if data is None else json.dumps(data,ensure_ascii=False).encode()
    req=urllib.request.Request(url+'/rest/v1/'+path,data=payload,method=method,headers={'apikey':key,'Content-Type':'application/json','Prefer':'return=representation'})
    try:
        with urllib.request.urlopen(req,timeout=45) as r:return r.status,json.load(r) if r.status!=204 else None
    except urllib.error.HTTPError as e:
        body=e.read().decode()
        try:body=json.loads(body)
        except json.JSONDecodeError:pass
        return e.code,body

payload={'title':'功能驗證・免登入即時公開 '+secrets.token_hex(3),'category':'懷舊活動','goal':'這是匿名公開投稿功能的驗證資料，確認後會清除，不是真實教案或帶領建議。','main_steps':'驗證免登入送出後，另一個未登入瀏覽器能從同一網站讀到雲端教案。'}
token=secrets.token_hex(32)
status,challenge=request('rpc/prepare_public_lesson',{'p_lesson':payload,'p_client_token':token,'p_honeypot':''})
assert status==200,'Shared anonymous prepare endpoint unavailable: '+str((status,challenge))
report={'prepareStatus':status,'title':payload['title'],'challengeId':challenge['id']}
if a.publish:
    for bad in [{'title':'x'},dict(payload,status='published'),dict(payload,category='invalid'),dict(payload,main_minutes=3),dict(payload,title='<script>alert(1)</script>')]:
        code,body=request('rpc/prepare_public_lesson',{'p_lesson':bad,'p_client_token':secrets.token_hex(32),'p_honeypot':''})
        assert code>=400,(code,body)
    code,body=request('rpc/prepare_public_lesson',{'p_lesson':payload,'p_client_token':secrets.token_hex(32),'p_honeypot':'bot'})
    assert code>=400,(code,body)
    wrong='0'
    prefix=challenge['id']+':'+challenge['salt']+':'+challenge['payload_hash']+':'
    while hashlib.sha256((prefix+wrong).encode()).hexdigest().startswith('0000'):wrong+='0'
    code,body=request('rpc/publish_public_lesson',{'p_challenge_id':challenge['id'],'p_client_token':token,'p_nonce':wrong})
    assert code>=400,(code,body)
    start=time.monotonic();nonce=0
    while True:
        solution=format(nonce,'x')
        if hashlib.sha256((prefix+solution).encode()).digest().startswith(b'\x00\x00'):break
        nonce+=1
    report['proofSeconds']=round(time.monotonic()-start,3)
    code,body=request('rpc/publish_public_lesson',{'p_challenge_id':challenge['id'],'p_client_token':secrets.token_hex(32),'p_nonce':solution})
    assert code>=400,(code,body)
    code,published=request('rpc/publish_public_lesson',{'p_challenge_id':challenge['id'],'p_client_token':token,'p_nonce':solution})
    assert code==200,(code,published)
    assert published['id']==challenge['id']
    report['lessonId']=published['id']
    code,rows=request('community_lessons?id=eq.'+published['id']+'&select=*')
    assert code==200 and len(rows)==1 and rows[0]['title']==payload['title'],(code,rows)
    code,replayed=request('rpc/publish_public_lesson',{'p_challenge_id':challenge['id'],'p_client_token':token,'p_nonce':solution})
    assert code==200 and replayed['id']==published['id']
    for method,data in [('POST',{'title':'spoofed','category':'懷舊活動','lesson':payload}),('PATCH',{'title':'tampered'}),('DELETE',None)]:
        path='community_lessons'+('' if method=='POST' else '?id=eq.'+published['id'])
        code,body=request(path,data,method=method)
        assert code>=400,(method,code,body)
    code,rows=request('community_lessons?id=eq.'+published['id']+'&select=*')
    assert code==200 and len(rows)==1 and rows[0]['title']==payload['title']
    code,body=request('lesson_attachments?select=*')
    assert code>=400,(code,body)
    code,body=request('rpc/prepare_public_lesson',{'p_lesson':dict(payload,title=payload['title']+' duplicate'),'p_client_token':token,'p_honeypot':''})
    assert code>=400,(code,body)
    report.update(publicReadback=True,idempotentReplay=True,directWritesDenied=True,attachmentsPrivate=True,clientCooldown=True,invalidPayloadsDenied=True)
Path(a.output).write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
print(json.dumps(report,ensure_ascii=False,indent=2))
