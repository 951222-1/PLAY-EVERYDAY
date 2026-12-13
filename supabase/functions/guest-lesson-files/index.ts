// @ts-nocheck
// Dependency-free, pure-JS-compatible TypeScript for Dashboard deployment.
// Never log environment credentials, capabilities, object paths or signed URLs.
// Official interfaces: supabase.com/docs/guides/functions/function-configuration
// and supabase.com/docs/reference/self-hosting-storage/upload-a-new-object.
// ZIP record layout: PKWARE APPNOTE, sections 4.3.7, 4.3.12 and 4.3.16.
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const MAX_BYTES = 20 * 1024 * 1024;
const TYPES = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', pdf: 'application/pdf', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'apikey, content-type, x-lesson-challenge, x-lesson-token, x-lesson-proof, x-file-slot', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
class FileError extends Error { constructor(message, status = 400) { super(message); this.status = status; } }
function response(data, status = 200) { return new Response(JSON.stringify(data), { status, headers: { ...CORS, 'Content-Type': 'application/json; charset=utf-8' } }); }
function invalid() { throw new FileError('附件格式、名稱、大小或檔案特徵不符。'); }
export function validateFile(bytes, file) {
  const ext = typeof file.name === 'string' ? file.name.split('.').pop().toLowerCase() : '';
  if (!file.name || file.name.length > 180 || /[\\/\u0000-\u001f\u007f]/.test(file.name) || TYPES[ext] !== file.mime || !Number.isSafeInteger(file.size) || file.size < 1 || file.size > MAX_BYTES || bytes.length !== file.size) invalid();
  const starts = signature => signature.every((byte, i) => bytes[i] === byte);
  let valid = false;
  switch (file.mime) {
    case 'application/pdf': valid = /^%PDF-[12]\.[0-9]/.test(new TextDecoder().decode(bytes.subarray(0, 8))); break;
    case 'image/jpeg': valid = starts([255, 216, 255]); break;
    case 'image/png': valid = starts([137, 80, 78, 71, 13, 10, 26, 10]); break;
    case 'image/webp': {
      const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      valid = bytes.length >= 12 && new TextDecoder().decode(bytes.subarray(0, 4)) === 'RIFF' && new TextDecoder().decode(bytes.subarray(8, 12)) === 'WEBP' && v.getUint32(4, true) + 8 === bytes.length;
      break;
    }
    case 'application/msword': valid = starts([208, 207, 17, 224, 161, 177, 26, 225]); break;
    case TYPES.docx: valid = validDocx(bytes); break;
  }
  if (!valid) invalid();
  return true; // File identification only; NEVER a malware verdict.
}
// Inspect ZIP records only. No decompression, XML execution, preview or malware claim.
function validDocx(bytes) {
  try {
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const u16 = p => v.getUint16(p, true), u32 = p => v.getUint32(p, true);
    const text = (p, n) => new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(p, p + n));
    let end = -1;
    for (let p = bytes.length - 22; p >= Math.max(0, bytes.length - 65557); p--) {
      if (u32(p) === 0x06054b50 && p + 22 + u16(p + 20) === bytes.length) { end = p; break; }
    }
    if (end < 0 || u16(end + 4) || u16(end + 6)) return false;
    const count = u16(end + 10), length = u32(end + 12), start = u32(end + 16);
    if (!count || count > 2048 || u16(end + 8) !== count || length > 1048576 || start + length !== end) return false;
    let p = start, expanded = 0; const names = new Set();
    for (let i = 0; i < count; i++) {
      if (p + 46 > end || u32(p) !== 0x02014b50) return false;
      const flags = u16(p + 8), method = u16(p + 10), compressed = u32(p + 20), size = u32(p + 24), n = u16(p + 28), extra = u16(p + 30), comment = u16(p + 32), local = u32(p + 42);
      if (!n || p + 46 + n + extra + comment > end || (flags & ~0x0808) || ![0, 8].includes(method) || u16(p + 34) || local + 30 > start || u32(local) !== 0x04034b50) return false;
      const name = text(p + 46, n);
      if (names.has(name) || /[\\\u0000-\u001f]/.test(name) || name.startsWith('/') || name.includes(':') || name.split('/').some(s => s === '..' || s === '.')) return false;
      if (u16(local + 6) !== flags || u16(local + 8) !== method || u16(local + 26) !== n || text(local + 30, n) !== name || local + 30 + n + u16(local + 28) + compressed > start) return false;
      expanded += size; if (expanded > 200 * 1024 * 1024 || compressed === 0xffffffff || size === 0xffffffff) return false;
      names.add(name); p += 46 + n + extra + comment;
    }
    return p === end && ['[Content_Types].xml', '_rels/.rels', 'word/document.xml'].every(name => names.has(name));
  } catch { return false; }
}
async function bounded(task, milliseconds, status = 503) {
  const controller = new AbortController(); let timer;
  try {
    return await Promise.race([Promise.resolve().then(() => task(controller.signal)), new Promise((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new FileError(status === 408 ? '附件讀取逾時，請保留檔案後重試。' : '附件服務逾時，請稍後重試。', status)); }, milliseconds); })]);
  } finally { clearTimeout(timer); }
}
async function readBody(request, size, timeout) {
  const reader = request.body?.getReader(); if (!reader) invalid();
  const deadline = performance.now() + timeout;
  let complete = false;
  try {
    return await bounded(async () => {
      const bytes = new Uint8Array(size); let length = 0;
      while (true) {
        const { done, value } = await reader.read();
        // Timer callbacks can be starved by an attacker supplying synchronous tiny chunks.
        if (performance.now() >= deadline) throw new FileError('附件讀取逾時，請保留檔案後重試。', 408);
        if (done) break;
        if (length + value.byteLength > size || length + value.byteLength > MAX_BYTES) throw new FileError('附件超過允許大小。', 413);
        bytes.set(value, length); length += value.byteLength;
      }
      if (length !== size) invalid();
      complete = true; return bytes;
    }, timeout, 408);
  } finally { if (!complete) void reader.cancel().catch(() => {}); else reader.releaseLock(); }
}
export function createServiceAdapter({ url, key, fetchImpl = fetch, ioTimeoutMs = 8000 }) {
  const base = new URL(url);
  if (base.protocol !== 'https:' || !key || base.username || base.password || base.pathname !== '/') throw new FileError('附件服務設定不完整。', 503);
  const headers = { apikey: key, Authorization: `Bearer ${key}` };
  async function call(path, init, signal) {
    const deadline = performance.now() + Math.min(ioTimeoutMs, 8000);
    return bounded(async localSignal => {
      const combined = signal ? AbortSignal.any([signal, localSignal]) : localSignal;
      try {
        const result = await fetchImpl(`${base.origin}${path}`, { ...init, redirect: 'error', signal: combined, headers: { ...headers, ...init.headers } });
        // Bound response-body reading too, not just receipt of response headers.
        const reader = result.body?.getReader(); const chunks = []; let size = 0;
        const cancel = () => { if (reader) void reader.cancel().catch(() => {}); };
        combined.addEventListener('abort', cancel, { once: true });
        try {
          if (combined.aborted) { cancel(); throw new Error(); }
          if (reader) while (true) {
            const part = await reader.read();
            if (performance.now() >= deadline) throw new Error();
            if (part.done) break;
            size += part.value.length; if (size > 65536) throw new Error();
            if (part.value.length) chunks.push(part.value);
          }
        } finally { combined.removeEventListener('abort', cancel); cancel(); }
        if (combined.aborted) throw new Error();
        if (!result.ok) throw new Error();
        const bytes = new Uint8Array(size); let offset = 0;
        for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
        return size ? JSON.parse(new TextDecoder().decode(bytes)) : {};
      } catch { throw new FileError('附件服務未完成，請保留文字與檔案後重試。', 503); }
    }, Math.min(ioTimeoutMs, 8000));
  }
  function objectPath(file) {
    const parts = file.object_path?.split('/');
    if (file.bucket !== 'lesson-guest-files' || parts?.length !== 3 || !parts.every(p => UUID.test(p)) || parts[1] !== file.file_id || parts[2] !== file.upload_nonce) throw new FileError('附件儲存位置不正確。', 503);
    return `/storage/v1/object/lesson-guest-files/${parts.join('/')}`;
  }
  return {
    async rpc(name, args, { signal } = {}) {
      if (!['guest_file_begin','guest_file_finish','guest_file_state','guest_file_fail'].includes(name)) throw new FileError('附件服務不支援此操作。', 503);
      return call(`/rest/v1/rpc/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(args) }, signal);
    },
    async upload(file, bytes, { signal } = {}) {
      await call(objectPath(file), { method: 'POST', headers: { 'Content-Type': file.mime, 'x-upsert': 'false', 'cache-control': 'no-store' }, body: bytes }, signal);
      return { created: true };
    },
    async remove(file, { signal } = {}) {
      await call(objectPath(file), { method: 'DELETE', headers: {} }, signal);
    }
  };
}
function safeReceipt(value, slot, expected) {
  if (!value || value.stored !== true || value.scan_status !== 'unscanned' || value.slot !== slot || !validMetadata(value) || (expected && ['name','mime','size'].some(key => value[key] !== expected[key]))) throw new FileError('附件保存狀態尚未確認，請稍後重試。', 503);
  return { slot: value.slot, name: value.name, mime: value.mime, size: value.size, stored: true, scan_status: 'unscanned' };
}
function validMetadata(file) {
  return typeof file.name === 'string' && file.name.length > 0 && file.name.length <= 180 && !/[\\/\u0000-\u001f\u007f]/.test(file.name) && TYPES[file.name.split('.').pop().toLowerCase()] === file.mime && Number.isSafeInteger(file.size) && file.size >= 1 && file.size <= MAX_BYTES;
}
export function createHandler(io, options = {}) {
  const bodyTimeout = Math.min(options.bodyTimeoutMs || 20000, 20000);
  const ioTimeout = Math.min(options.ioTimeoutMs || 8000, 8000);
  const rpc = (name, args) => bounded(signal => io.rpc(name, args, { signal }), ioTimeout);
  return async (request) => {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    if (request.method !== 'POST') return response({ error: '附件只接受上傳請求。' }, 405);
    const h = request.headers; let file, created = false, finishing = false;
    try {
      const challenge = h.get('x-lesson-challenge'), slot = Number(h.get('x-file-slot'));
      if (!UUID.test(challenge || '') || !/^[a-f0-9]{64}$/.test(h.get('x-lesson-token') || '') || !/^[a-f0-9]{1,8}$/.test(h.get('x-lesson-proof') || '') || !/^[0-2]$/.test(h.get('x-file-slot') || '')) throw new FileError('附件驗證格式不正確。');
      const length = h.get('content-length');
      if (length !== null && (!/^[0-9]{1,10}$/.test(length) || Number(length) > MAX_BYTES)) throw new FileError('附件超過允許大小。', 413);
      const result = await rpc('guest_file_begin', { p_challenge_id: challenge, p_client_token: h.get('x-lesson-token'), p_nonce: h.get('x-lesson-proof'), p_slot: slot });
      if (result?.stored === true) return response(safeReceipt(result, slot));
      if (!result || result.slot !== slot || !validMetadata(result) || result.bucket !== 'lesson-guest-files' || !UUID.test(result.file_id || '') || !UUID.test(result.upload_nonce || '') || result.object_path !== `${challenge}/${result.file_id}/${result.upload_nonce}`) throw new FileError('附件授權狀態不正確，請稍後重試。', 503);
      file = result;
      if (h.get('content-type') !== file.mime || (length !== null && Number(length) !== file.size)) invalid();
      const bytes = await readBody(request, file.size, bodyTimeout); validateFile(bytes, file);
      const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2, '0')).join('');
      const stored = await bounded(signal => io.upload(file, bytes, { signal }), ioTimeout);
      if (stored?.created !== true) throw new FileError('附件保存狀態尚未確認，請稍後重試。', 503);
      created = true; finishing = true;
      return response(safeReceipt(await rpc('guest_file_finish', { p_file_id: file.file_id, p_upload_nonce: file.upload_nonce, p_size: bytes.length, p_sha256: hash }), slot, file));
    } catch (error) {
      if (file) {
        const args = { p_file_id: file.file_id, p_upload_nonce: file.upload_nonce };
        // An interrupted finalize may already have committed. Never infer failure from transport.
        let knownIncomplete = !finishing;
        if (finishing) {
          try {
            const state = await rpc('guest_file_state', args);
            if (state?.same_attempt === true && state.status === 'uploaded') return response(safeReceipt(state.receipt, file.slot, file));
            knownIncomplete = state?.same_attempt === true && ['uploading', 'failed'].includes(state.status);
          } catch { knownIncomplete = false; }
        }
        if (knownIncomplete) {
          try {
            const failed = await rpc('guest_file_fail', args);
            // CAS failure acknowledgement closes the finish race before deleting this exact attempt.
            if (created && failed?.failed === true) await bounded(signal => io.remove(file, { signal }), ioTimeout);
          } catch { /* Preserve uncertain/orphan objects for exact-ID administrator inspection. */ }
        }
      }
      return response({ error: error instanceof FileError ? error.message : '附件保存未完成，請保留文字與檔案後重試，或改送純文字。' }, error instanceof FileError ? error.status : 503);
    } finally { if (!request.bodyUsed && request.body) void request.body.cancel().catch(() => {}); }
  };
}

// Supabase bundles this file; import.meta.main is not a reliable deployment guard.
// Node imports for local tests have no Deno global and never read runtime secrets.
if (typeof Deno !== 'undefined' && typeof Deno.serve === 'function') {
  let handler;
  try {
    handler = createHandler(createServiceAdapter({ url: Deno.env.get('SUPABASE_URL'), key: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') }));
  } catch {
    handler = () => response({ error: '私有附件服務尚未設定完成，請改送純文字。' }, 503);
  }
  Deno.serve(handler);
}
