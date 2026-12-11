import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createReadStream, mkdirSync, realpathSync, statSync, existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const root = realpathSync(path.dirname(fileURLToPath(import.meta.url)));
const dbPath = path.resolve(process.env.INQUIRY_DB || path.join(root, '../../work/portfolio-inbox/inquiries.sqlite'));
mkdirSync(path.dirname(dbPath), {recursive:true});
const canonicalDB = existsSync(dbPath) ? realpathSync(dbPath) : path.join(realpathSync(path.dirname(dbPath)), path.basename(dbPath));
function inside(parent, target) {
  const rel = path.relative(parent, target);
  return !rel.startsWith('..') && !path.isAbsolute(rel);
}
if (inside(root, canonicalDB)) throw new Error('收件資料須存放在網站目錄以外。');
const db = new DatabaseSync(canonicalDB);
db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS inquiries (key TEXT PRIMARY KEY, receipt TEXT NOT NULL UNIQUE, created TEXT NOT NULL, payload TEXT NOT NULL)');
if (process.argv[2] === '--read' || process.argv[2] === '--list') {
  const result = process.argv[2] === '--list' ? db.prepare('SELECT receipt,created FROM inquiries ORDER BY created DESC').all() : db.prepare('SELECT receipt,created,payload FROM inquiries WHERE receipt=?').get(process.argv[3] || '');
  if (!result) process.exitCode = 1;
  console.log(JSON.stringify(result?.payload ? {...result,payload:JSON.parse(result.payload)} : result ?? null, null, 2));
  db.close();
} else {
  const port = Number(process.env.PORT || 8766);
  const types = {'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'application/javascript','.json':'application/json','.jpg':'image/jpeg','.jpeg':'image/jpeg','.png':'image/png','.webp':'image/webp','.avif':'image/avif','.svg':'image/svg+xml','.gif':'image/gif','.mp4':'video/mp4','.webm':'video/webm','.mp3':'audio/mpeg','.wav':'audio/wav','.ogg':'audio/ogg','.vtt':'text/vtt','.ico':'image/x-icon','.woff2':'font/woff2','.pdf':'application/pdf','.gltf':'model/gltf+json','.glb':'model/gltf-binary','.bin':'application/octet-stream'};
  const services = ['影片與短影音','網站與手機介面','音樂與 MV','照片故事','其他／想先討論'];
  function json(res, status, data) {
    res.writeHead(status, {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}).end(JSON.stringify(data));
  }
  async function submit(req, res) {
    if (req.headers['content-type']?.split(';')[0] !== 'application/json') return json(res,415,{message:'資料格式有誤。'});
    let total = 0;
    const chunks = [];
    for await (const chunk of req) {
      total += chunk.length;
      if (total > 32768) return json(res,413,{message:'需求字數過多。'});
      chunks.push(chunk);
    }
    let fields;
    try { fields = JSON.parse(Buffer.concat(chunks)); } catch { return json(res,400,{message:'資料格式有誤。'}); }
    if (!fields || typeof fields !== 'object' || !/^[a-f0-9-]{36}$/i.test(fields.key || '')) return json(res,400,{message:'送件識別碼有誤。'});
    const payload = {};
    for (const [key,limit] of Object.entries({name:80,email:254,service:40,brief:4000,scope:200,work:160})) {
      const value = fields[key] ?? '';
      if (typeof value !== 'string' || value.trim().length > limit) return json(res,422,{message:'請檢查欄位內容與字數。'});
      payload[key] = value.trim();
    }
    if (!payload.name || !payload.brief || !services.includes(payload.service) || !/^[^\s@]+@[^\s@]+$/.test(payload.email)) return json(res,422,{message:'請確認稱呼、Email、服務與需求皆已填妥。'});
    const serialized = JSON.stringify(payload);
    const receipt = 'CC-' + randomUUID().toUpperCase();
    const inserted = db.prepare('INSERT INTO inquiries (key,receipt,created,payload) VALUES (?,?,?,?) ON CONFLICT(key) DO NOTHING').run(fields.key, receipt, new Date().toISOString(), serialized);
    if (inserted.changes) return json(res,201,{receipt});
    const previous = db.prepare('SELECT receipt,payload FROM inquiries WHERE key=?').get(fields.key);
    if (previous.payload !== serialized) return json(res,409,{message:'送件內容已變更，請重新載入再送。'});
    json(res,200,{receipt:previous.receipt});
  }
  function serve(req,res,pathname) {
    const requested = path.resolve(root, '.' + pathname + (pathname.endsWith('/') ? 'index.html' : ''));
    const ext = path.extname(requested).toLowerCase();
    const library = ['lib','vendor'].some(folder => inside(path.join(root,folder),requested));
    const mime = ext === '.mjs' && library ? 'application/javascript' : types[ext];
    if (!mime || !inside(root,requested) || pathname.split('/').some(part => part.startsWith('.')) || !existsSync(requested)) return res.writeHead(404).end();
    const actual = realpathSync(requested);
    if (!inside(root,actual)) return res.writeHead(404).end();
    const st = statSync(actual);
    if (!st.isFile()) return res.writeHead(404).end();
    let start=0, end=st.size-1, status=200;
    const headers={'Content-Type':mime,'Accept-Ranges':'bytes'};
    if (req.headers.range) {
      const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
      if (range && (range[1] || range[2])) {
        start = range[1] ? Number(range[1]) : Math.max(0, st.size-Number(range[2]));
        if (range[1] && range[2]) end = Math.min(end, Number(range[2]));
      } else start = st.size;
      if (start>end) return res.writeHead(416,{'Content-Range':'bytes */'+st.size}).end();
      headers['Content-Range']='bytes '+start+'-'+end+'/'+st.size;
      status=206;
    }
    headers['Content-Length']=end-start+1;
    res.writeHead(status, headers);
    if (req.method === 'HEAD' || !st.size) return res.end();
    const stream = createReadStream(actual,{start,end});
    stream.on('error',()=>res.destroy());
    res.on('close',()=>stream.destroy());
    stream.pipe(res);
  }
  const server = http.createServer(async (req,res)=>{
    try {
      if (!['127.0.0.1:'+port, 'localhost:'+port].includes(req.headers.host) || (req.headers.origin && req.headers.origin !== 'http://'+req.headers.host)) return json(res,403,{message:'請從本機預覽開啟。'});
      const pathname=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
      if (pathname === '/api/inquiries/status' && req.method === 'GET') return json(res,200,{mode:'local'});
      if (pathname === '/api/inquiries' && req.method === 'POST') return await submit(req,res);
      if (!['GET','HEAD'].includes(req.method)) return json(res,405,{message:'此操作無法使用。'});
      serve(req,res,pathname);
    } catch {
      if (!res.headersSent) json(res,500,{message:'服務無法確認收件，請稍後重試。'});
      else res.destroy();
    }
  });
  server.listen(port,'127.0.0.1',()=>console.log('http://127.0.0.1:'+port));
}

