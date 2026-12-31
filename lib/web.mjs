import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {
  fail, homeDir, roomDir, roomFile, nowIso, rand, sleep, readEventsTolerant, reduce, readJson,
  listRooms, assertRoomId, writeJsonAtomic, unlinkQuiet, VERSION,
} from './core.mjs';
import { workflowView } from './ops.mjs';
import { describeEvent, exportSweep } from './export.mjs';
import { INDEX_HTML, ROOM_HTML } from './pages.mjs';

// 本地监视页：只绑定回环地址、只接受GET、只经由/api给出派生视图，绝不把房间目录当静态文件提供。
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);
export const DEFAULT_PORT = 18090;

export function monitorFile() {
  return path.join(homeDir(), 'monitor.pid');
}

export function roomsSummary() {
  const rooms = [];
  for (const cache of listRooms()) {
    // room.json缓存里的tasks只是任务ID列表；状态要从日志现算（房间少、轮询2秒一次，代价可接受）。
    const ids = Array.isArray(cache.tasks) ? cache.tasks : Object.keys(cache.tasks || {});
    let done = 0;
    let awaiting = 0;
    let total = ids.length;
    try {
      const ts = Object.values(reduce(readEventsTolerant(cache.room)).tasks || {});
      if (ts.length) total = ts.length;
      done = ts.filter((x) => x.status === 'accepted').length;
      awaiting = ts.filter((x) => x.status === 'submitted').length;
    } catch (_) {}
    rooms.push({
      room: cache.room, state: cache.state, host: cache.host, slug: cache.slug, last_seq: cache.last_seq, updated_at: cache.updated_at,
      tasks_total: total,
      tasks_done: done,
      awaiting,
    });
  }
  return { ok: true, home: homeDir(), rooms };
}

// 房间视图：阶段看板、成员、交付物、导出落点，加上since之后的全部事件（每条已转成一句话）。
export function roomView(room, since) {
  assertRoomId(room);
  const events = readEventsTolerant(room);
  const state = reduce(events);
  if (!state.room.id) fail('E_ROOM_NOT_FOUND', '房间没有room.created事件: ' + room, '检查log.jsonl');
  const sinceN = Math.max(0, Number(since) || 0);
  const wv = workflowView({ room });
  const fresh = events
    .filter((ev) => ev.seq > sinceN)
    .map((ev) => ({
      seq: ev.seq, ts: ev.ts, kind: ev.kind, from: ev.from, to: ev.to || [], intent: ev.body ? ev.body.intent : undefined,
      text: ev.kind === 'message.posted' ? String((ev.body && ev.body.text) || '') : '',
      desc: ev.kind === 'message.posted' ? '' : describeEvent(ev, state),
    }));
  const deliverables = Object.values(state.artifacts)
    .filter((a) => a.status === 'accepted' && a.role === 'deliverable')
    .sort((a, b) => a.seq - b.seq)
    .map((a) => ({ id: a.id, task: a.task, name: a.path, sha256: a.sha256, bytes: a.bytes, final_path: a.final_path, seq: a.seq }));
  return {
    ok: true, room, state: state.room.state, host: state.room.host, slug: state.room.slug, created_at: state.room.created_at, closed_at: state.room.closed_at || null,
    last_seq: state.last_seq, log_sha256: events.length ? events[events.length - 1].hash : null,
    members: Object.values(state.members).map((m) => ({ id: m.id, harness: m.harness, role: m.role, active: !!m.active, last_seen_seq: m.last_seen_seq })),
    workflows: wv.workflows, loose_tasks: wv.loose_tasks, awaiting_user: wv.awaiting_user, user_decisions: state.user_decisions,
    deliverables, exports: readJson(roomFile(room, 'exports.json'), null), events: fresh,
  };
}

function safeRoom(s) {
  let id;
  try { id = decodeURIComponent(s); } catch (_) { return null; }
  try { return assertRoomId(id); } catch (_) { return null; }
}

function send(res, status, body, type) {
  const buf = Buffer.from(String(body), 'utf8');
  res.writeHead(status, { 'Content-Type': type || 'application/json; charset=utf-8', 'Content-Length': buf.length, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(buf);
}

async function viewWhenChanged(room, since, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = roomView(room, since);
    if (v.last_seq > since || Date.now() >= deadline) return v;
    await sleep(Math.min(400, Math.max(50, deadline - Date.now())));
  }
}

async function handle(req, res, ctx) {
  if (req.method !== 'GET') return send(res, 405, 'method not allowed', 'text/plain; charset=utf-8');
  const u = new URL(req.url, 'http://127.0.0.1');
  const p = u.pathname;
  if (p === '/' || p === '/index.html') return send(res, 200, INDEX_HTML, 'text/html; charset=utf-8');
  if (p === '/favicon.ico') { res.writeHead(204); res.end(); return; }
  if (p === '/api/rooms') return send(res, 200, JSON.stringify(roomsSummary()));
  if (p === '/api/health') return send(res, 200, JSON.stringify({ ok: true, pid: process.pid, started_at: ctx.info.started_at, version: VERSION }));
  if (p === '/api/shutdown') {
    if (u.searchParams.get('token') !== ctx.info.token) return send(res, 403, 'forbidden', 'text/plain; charset=utf-8');
    send(res, 200, JSON.stringify({ ok: true, stopping: true }));
    setTimeout(() => stopServer(ctx.self), 50);
    return;
  }
  let m = /^\/room\/([^/]+)$/.exec(p);
  if (m) {
    const id = safeRoom(m[1]);
    if (!id || !fs.existsSync(roomDir(id))) return send(res, 404, 'room not found', 'text/plain; charset=utf-8');
    return send(res, 200, ROOM_HTML(id), 'text/html; charset=utf-8');
  }
  m = /^\/api\/room\/([^/]+)\/view$/.exec(p);
  if (m) {
    const id = safeRoom(m[1]);
    if (!id || !fs.existsSync(roomDir(id))) return send(res, 404, JSON.stringify({ ok: false, code: 'E_ROOM_NOT_FOUND' }));
    const since = Math.max(0, Number(u.searchParams.get('since')) || 0);
    const timeout = Math.min(60, Math.max(0, Number(u.searchParams.get('timeout')) || 0));
    try { return send(res, 200, JSON.stringify(await viewWhenChanged(id, since, timeout * 1000))); }
    catch (e) { return send(res, 500, JSON.stringify({ ok: false, code: e.code || 'E_INTERNAL', message: e.message })); }
  }
  return send(res, 404, 'not found', 'text/plain; charset=utf-8');
}

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

function openBrowser(url) {
  if (process.platform === 'win32') {
    try { spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref(); } catch (_) {}
    return;
  }
  try { spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref(); } catch (_) {}
}

export async function startServer(opts) {
  const o = opts || {};
  const host = String(o.host || '127.0.0.1');
  if (!LOOPBACK.has(host)) fail('E_USAGE', '监视页只绑定回环地址，不接受 --host ' + host, '保持默认127.0.0.1；远程查看走SSH端口转发');
  const port = Number(o.port === undefined ? DEFAULT_PORT : o.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) fail('E_USAGE', '端口无效: ' + o.port);
  const info = { pid: process.pid, host, token: rand(16), started_at: nowIso() };
  const ctx = { info, self: null };
  const server = http.createServer((req, res) => {
    handle(req, res, ctx).catch((e) => { try { send(res, 500, JSON.stringify({ ok: false, code: 'E_INTERNAL', message: e.message })); } catch (_) {} });
  });
  try {
    await new Promise((resolve, reject) => {
      const onErr = (e) => reject(e);
      server.once('error', onErr);
      server.listen(port, host, () => { server.off('error', onErr); resolve(); });
    });
  } catch (e) {
    if (e && e.code === 'EADDRINUSE') fail('E_PORT_IN_USE', '端口已被占用: ' + port, '换 --port，或先运行 hroom serve --stop');
    throw e;
  }
  const addr = server.address();
  info.port = addr.port;
  info.url = 'http://' + host + ':' + addr.port + '/';
  const seen = new Map();
  const sweep = setInterval(() => { exportSweep(seen).catch(() => {}); }, 1000);
  if (sweep.unref) sweep.unref();
  ensureHome();
  writeJsonAtomic(monitorFile(), info);
  const closed = new Promise((resolve) => {
    server.on('close', () => {
      clearInterval(sweep);
      try { const cur = readJson(monitorFile(), null); if (cur && cur.pid === process.pid) unlinkQuiet(monitorFile()); } catch (_) {}
      resolve();
    });
  });
  const self = { server, url: info.url, port: addr.port, host, info, closed };
  ctx.self = self;
  if (o.open) openBrowser(info.url);
  return self;
}

function ensureHome() {
  try { fs.mkdirSync(homeDir(), { recursive: true }); } catch (_) {}
}

export function stopServer(s) {
  if (!s || !s.server) return;
  try { s.server.close(); } catch (_) {}
  if (s.server.closeAllConnections) { try { s.server.closeAllConnections(); } catch (_) {} }
}

// hroom serve --stop：按monitor.pid找到在跑的监视页，凭pid文件里的token请求它自行退出。
export async function stopRunning() {
  const info = readJson(monitorFile(), null);
  if (!info || !info.pid) return { ok: true, running: false, message: 'monitor.pid不存在，监视页没有在运行' };
  if (!pidAlive(info.pid)) {
    unlinkQuiet(monitorFile());
    return { ok: true, running: false, stale: true, pid: info.pid, message: '清理了失效的monitor.pid（pid ' + info.pid + ' 已不存在）' };
  }
  const url = 'http://' + info.host + ':' + info.port + '/api/shutdown?token=' + encodeURIComponent(info.token);
  const status = await new Promise((resolve) => {
    const req = http.get(url, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.on('error', () => resolve(0));
    req.setTimeout(4000, () => { req.destroy(); resolve(0); });
  });
  const deadline = Date.now() + 6000;
  while (pidAlive(info.pid) && Date.now() < deadline) await sleep(150);
  const gone = !pidAlive(info.pid);
  if (gone) { try { const cur = readJson(monitorFile(), null); if (cur && cur.pid === info.pid) unlinkQuiet(monitorFile()); } catch (_) {} }
  return { ok: gone, running: !gone, pid: info.pid, url: info.url, http_status: status, message: gone ? '监视页已停止' : '监视页进程仍在（HTTP ' + status + '），可结束pid ' + info.pid };
}
