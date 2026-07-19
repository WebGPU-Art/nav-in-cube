import { createServer } from 'node:http';
import { promises as fs } from 'node:fs';
import path from 'node:path';
const root = path.resolve(new URL('../public/shaders', import.meta.url).pathname);
const port = Number(process.env.PORT || 8787);
const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS' };
const send = (res, status, type, body) => { res.writeHead(status, { ...cors, 'Content-Type': type }); res.end(body); };
const log = async (file, body) => fs.appendFile(path.resolve(new URL(`../${file}`, import.meta.url).pathname), `[${new Date().toISOString()}] ${body}\n`).catch(() => {});
createServer(async (req, res) => {
  if (req.method === 'OPTIONS') return send(res, 204, 'text/plain', '');
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (req.method === 'GET' && url.pathname === '/shaders') { const files = (await fs.readdir(root)).filter(n => n.endsWith('.wgsl')).map(n => n.slice(0, -5)).sort(); return send(res, 200, 'application/json', JSON.stringify(files)); }
  const match = req.method === 'GET' && url.pathname.match(/^\/shaders\/([A-Za-z0-9_-]+)\.wgsl$/);
  if (match) { try { return send(res, 200, 'text/plain; charset=utf-8', await fs.readFile(path.join(root, `${match[1]}.wgsl`), 'utf8')); } catch { return send(res, 404, 'text/plain', 'Not found'); } }
  if (req.method === 'POST' && (url.pathname === '/report-error' || url.pathname === '/report-perf')) { let data=''; for await (const chunk of req) data += chunk; await log(url.pathname === '/report-error' ? 'shader-error.log' : 'shader-performance.log', data.slice(0, 20000)); return send(res, 200, 'text/plain', 'ok'); }
  return send(res, 404, 'text/plain', 'Not found');
}).listen(port, '0.0.0.0', () => console.log(`shader server listening on 0.0.0.0:${port}`));
