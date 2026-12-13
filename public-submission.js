/* Browser-safe guest helpers. No secret credentials, Auth session or direct table writes. */
(function(root){
  'use strict';
  const categories=['懷舊活動','體適能/運動','手工藝/藝術','認知訓練','音樂活動','園藝活動','社交/團康'];
  const textFields={title:120,category:40,theme:160,target:1000,goal:2000,materials:2000,preparation:2000,safety_notes:2000,warmup_steps:3000,main_steps:3000,closing_steps:3000,adaptations:2000,source_note:1000,post_activity_notes:2000};
  const timeFields=['duration_minutes','warmup_minutes','main_minutes','closing_minutes'];
  const fileTypes={jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',webp:'image/webp',pdf:'application/pdf',doc:'application/msword',docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'};
  function buildFileManifest(files){
    if(!Array.isArray(files))throw Error('附件格式不正確。');
    if(files.length>3)throw Error('每份教案最多附上 3 個檔案。');
    return files.map(file=>{
      const extension=file&&typeof file.name==='string'?file.name.split('.').pop().toLowerCase():'';
      const mime=Object.hasOwn(fileTypes,extension)?fileTypes[extension]:'';
      if(!mime||(file.type&&file.type!==mime)||typeof file.arrayBuffer!=='function'||typeof file.slice!=='function')throw Error('附件格式不支援，請選擇 JPG、PNG、WebP、PDF 或 Word。');
      if(!Number.isInteger(file.size)||file.size<1||file.size>20*1024*1024)throw Error('每個附件須為 1 byte 至 20 MiB。');
      return {name:file.name,mime,size:file.size};
    });
  }
  function validatePayload(input){
    if(!input||Array.isArray(input)||typeof input!=='object')throw Error('教案格式不正確。');
    const result={};
    for(const key of Object.keys(input))if(!Object.hasOwn(textFields,key)&&!timeFields.includes(key))throw Error('投稿含有不支援的欄位。');
    for(const [key,max] of Object.entries(textFields)){
      const value=input[key]??'';
      if(typeof value!=='string')throw Error('教案欄位必須是文字。');
      const text=value.trim();
      if([...text].length>max)throw Error('教案欄位長度超過上限。');
      if(/<[^>]*>|[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(text))throw Error('請使用純文字，不接受 HTML 或控制字元。');
      result[key]=text;
    }
    if([...result.title].length<2)throw Error('教案名稱至少需要 2 個字。');
    if(!categories.includes(result.category))throw Error('請選擇支援的活動類別。');
    if(!result.goal)throw Error('請填寫活動目標。');
    if(!result.main_steps)throw Error('請填寫主要活動步驟。');
    for(const key of timeFields){
      const value=input[key]??null;
      if(value!==null&&(!Number.isInteger(value)||value<1||value>600||(key!=='duration_minutes'&&(value<5||value>60||value%5!==0))))throw Error('活動時間不正確。');
      result[key]=value;
    }
    if(new TextEncoder().encode(JSON.stringify(result)).length>24000)throw Error('整份教案長度超過上限，請精簡後再送出。');
    return result;
  }
  async function solveChallenge(challenge,{signal,onProgress=()=>{}}={}){
    const hex=/^[a-f0-9]{64}$/;
    if(!challenge||!hex.test(challenge.salt||'')||!hex.test(challenge.payload_hash||'')||!/^[a-f0-9-]{36}$/.test(challenge.id||'')||challenge.difficulty!==4)throw Error('投稿驗證資料不正確。');
    const expires=Date.parse(challenge.expires_at),start=Date.now();
    if(!Number.isFinite(expires)||expires<=start)throw Error('投稿驗證已逾時，請重新送出。');
    if(!root.crypto?.subtle)throw Error('目前瀏覽器無法完成安全驗證，請改用最新版 Chrome、Edge 或 Safari。');
    const prefix=`${challenge.id}:${challenge.salt}:${challenge.payload_hash}:`,encoder=new TextEncoder();
    for(let base=0;base<2097152;base+=64){
      if(signal?.aborted)throw Error('已取消送出。');
      if(Date.now()>expires||Date.now()-start>45000)throw Error('防灌水檢查逾時，欄位仍保留，請稍後再試。');
      const nonces=Array.from({length:64},(_,i)=>(base+i).toString(16));
      const hashes=await Promise.all(nonces.map(nonce=>root.crypto.subtle.digest('SHA-256',encoder.encode(prefix+nonce))));
      const found=hashes.findIndex(hash=>{const bytes=new Uint8Array(hash);return bytes[0]===0&&bytes[1]===0});
      if(found>=0)return nonces[found];
      if(base%1024===0){onProgress(base+64);await new Promise(resolve=>setTimeout(resolve,0))}
    }
    throw Error('未能完成防灌水檢查，欄位仍保留，請重新送出。');
  }
  let fallbackToken;
  function getClientToken(storage){
    let token;
    try{token=storage?.getItem('playeveryday-guest-token')}catch{}
    if(!/^[a-f0-9]{64}$/.test(token||'')){
      token=fallbackToken||Array.from(root.crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,'0')).join('');
      try{storage?.setItem('playeveryday-guest-token',token)}catch{}
    }
    fallbackToken=token;
    return token;
  }
  // uploadFile is an optional fetch-compatible transport for offline tests.
  function createPublisher(client,{solve=solveChallenge,endpoint,apiKey,uploadFile=(...args)=>root.fetch(...args)}={}){
    let busy=false;
    const run=query=>query?.abortSignal&&root.AbortSignal?.timeout?query.abortSignal(root.AbortSignal.timeout(20000)):query;
    return {async publish(input,{clientToken,honeypot='',signal,onProgress=()=>{},files=[]}={}){
      if(busy)throw Error('正在送出，請稍候。');
      busy=true;
      try{
        const checkCanceled=()=>{if(signal?.aborted)throw Error('已取消送出；文字與選檔仍保留。')};
        checkCanceled();
        const lesson=validatePayload(input);
        const manifest=buildFileManifest(files);
        if(!/^[a-f0-9]{64}$/.test(clientToken||''))throw Error('投稿驗證資料不正確。');
        if(manifest.length&&(!endpoint||!apiKey))throw Error('私有附件服務尚未設定，請改送純文字或聯絡管理者。');
        onProgress('正在檢查教案欄位…');
        const params={p_lesson:lesson,p_client_token:clientToken,p_honeypot:honeypot};
        if(manifest.length)params.p_files=manifest;
        const prepared=await run(client.rpc(manifest.length?'prepare_public_lesson_files':'prepare_public_lesson',params));
        if(prepared.error)throw Error(prepared.error.message||'無法建立投稿驗證，請稍後再試。');
        const challenge=prepared.data;
        onProgress('正在進行基本防灌水檢查，請稍候…');
        const nonce=await solve(challenge,{signal});
        checkCanceled();
        if(manifest.length){
          onProgress('正在預留私有附件空間…');
          const authorized=await run(client.rpc('authorize_public_lesson_files',{p_challenge_id:challenge.id,p_client_token:clientToken,p_nonce:nonce}));
          if(authorized.error)throw Error(authorized.error.message||'私有附件額度不足，請改送純文字或聯絡管理者。');
          for(let slot=0;slot<manifest.length;slot++){
            checkCanceled();
            onProgress(`正在私有保存附件 ${slot+1}/${manifest.length}…`,{slot,state:'uploading'});
            try{
              const response=await uploadFile(endpoint,{method:'POST',credentials:'omit',redirect:'error',headers:{apikey:apiKey,'Content-Type':manifest[slot].mime,'x-lesson-challenge':challenge.id,'x-lesson-token':clientToken,'x-lesson-proof':nonce,'x-file-slot':String(slot)},body:files[slot],signal});
              const receipt=await response.json(),expected=manifest[slot];
              if(!response.ok||receipt?.stored!==true||receipt.slot!==slot||receipt.name!==expected.name||receipt.mime!==expected.mime||receipt.size!==expected.size||receipt.scan_status!=='unscanned')throw Error('附件回執不符。');
              onProgress(`附件 ${slot+1}/${manifest.length} 已私有保存（未掃描）。`,{slot,state:'stored'});
            }catch{
              onProgress(`附件 ${slot+1}/${manifest.length} 未能確認保存；選檔保留。`,{slot,state:'failed'});
              throw Error('附件未能確認保存，文字與選檔仍保留；可稍後重試、改送純文字或聯絡管理者。');
            }
          }
        }
        checkCanceled();
        onProgress('正在保存到共用資料庫…');
        let result;
        try{result=await run(client.rpc('publish_public_lesson',{p_challenge_id:challenge.id,p_client_token:clientToken,p_nonce:nonce}))}catch(error){result={error}}
        // A dropped response can follow a committed write. Read the exact public id before deciding.
        const verified=await run(client.from('community_lessons').select('*').eq('id',challenge.id).maybeSingle());
        if(!verified.error&&verified.data?.id===challenge.id)return verified.data;
        if(result?.error)throw Error(result.error.message||'未能確認公開結果；請先重新整理教案庫，避免重複投稿。');
        throw Error('已送出，但未能確認公開結果；請先重新整理教案庫，避免重複投稿。');
      }finally{busy=false}
    }};
  }
  const api={validatePayload,buildFileManifest,solveChallenge,getClientToken,createPublisher};
  if(typeof module!=='undefined'&&module.exports)module.exports=api;else root.PublicLessonSubmission=api;
})(typeof window!=='undefined'?window:globalThis);
