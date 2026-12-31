#!/usr/bin/env node
// Member-side benchmark over an SSH seat (HarnessRoom cross-device v0.9).
// The member's MCP server runs on the hub:  ssh -T <hub> "HROOM_HOME=<hub-home> hroom-seat <room> <member>"
// This script only speaks newline-delimited JSON-RPC 2.0 over that pipe and records client-side round trips.
//   node bench/seat.mjs --hub user@hub --hub-home /home/user/.harnessroom --room R --member host --role host
//                      [--key ~/.ssh/id_x] [--rounds 20] [--tasks 5] [--status 20] [--wait-minutes 0] [--out results/seat-host.json]
//   role=host   : wait for --peer to come online, send --rounds directed messages, add --tasks tasks, accept each
//                 submission, close the room (all online members ack) and finalize.
//   role=worker : receive --rounds directed messages (wait to:'me' + ack), then claim/put/submit --tasks tasks,
//                 then ack room.closing.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { McpClient } from './mcpclient.mjs';

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d; };
const HUB = opt('hub'), HUB_HOME = opt('hub-home', ''), ROOM = opt('room'), MEMBER = opt('member'), ROLE = opt('role', 'worker');
const KEY = opt('key', ''), ROUNDS = +opt('rounds', 20), TASKS = +opt('tasks', 5), OUT = opt('out', '');
const PEER = opt('peer', ROLE === 'host' ? 'worker' : 'host'), WAIT_PEER_MIN = +opt('wait-minutes', 0);
const STATUS_N = +opt('status', 20), TIMEOUT = +opt('timeout', 60);
if (!HUB || !ROOM || !MEMBER) { console.error('usage: seat.mjs --hub <ssh target> [--hub-home <dir>] --room <id> --member <name> --role host|worker [options]'); process.exit(2); }

const r3 = (x) => +Number(x).toFixed(3);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function stats(xs) {
  const s = [...xs].sort((a, b) => a - b);
  if (!s.length) return { n: 0 };
  const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  const mean = s.reduce((a, b) => a + b, 0) / s.length;
  return { n: s.length, mean: r3(mean), median: r3(q(0.5)), p95: r3(q(0.95)), min: r3(s[0]), max: r3(s[s.length - 1]), stddev: r3(Math.sqrt(s.reduce((a, b) => a + (b - mean) ** 2, 0) / s.length)) };
}
const sshArgs = ['-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', '-o', 'ServerAliveInterval=30', '-o', 'ServerAliveCountMax=3',
  ...(KEY ? ['-i', KEY] : []), HUB, (HUB_HOME ? 'HROOM_HOME=' + HUB_HOME + ' ' : '') + 'hroom-seat ' + ROOM + ' ' + MEMBER];

let cpu = 'unknown';
try { const m = os.cpus()[0]; if (m) cpu = m.model.trim(); } catch (_) {}
const res = {
  meta: { label: MEMBER, role: ROLE, hub: HUB, hub_home: HUB_HOME, room: ROOM, member: MEMBER, peer: PEER, hostname: os.hostname(), platform: process.platform, os_release: os.release(), node: process.version, cpu, logical_cores: os.cpus().length, rounds: ROUNDS, tasks: TASKS, started_at: new Date().toISOString() },
  startup_ms: null, tool_count: 0, join: null, status_ms: [], send_ms: [], task_add_ms: [], task_accept_ms: [],
  claim_ms: [], put_ms: [], submit_ms: [], wait_ms: [], delivery_ms: [], close: null, finalize: null, events_seen: {}, errors: []
};
const mcp = new McpClient('ssh', sshArgs);
const seen = (evs) => { for (const e of evs || []) res.events_seen[e.kind] = (res.events_seen[e.kind] || 0) + 1; };
async function call(name, args) {
  const r = await mcp.call(name, args);
  if (!r.ok) { res.errors.push(name + ': ' + String(r.raw).slice(0, 200)); throw new Error(name + ' ' + String(r.raw).slice(0, 300)); }
  return r;
}
async function drain() {
  for (let i = 0; i < 10; i++) {
    const r = await call('wait', { room: ROOM, timeout: 0 });
    seen(r.data.events);
    if (r.data.token && r.data.count) await call('ack', { room: ROOM, token: r.data.token }); else return;
  }
}

async function hostFlow() {
  const deadline = performance.now() + WAIT_PEER_MIN * 60000;
  let online = false;
  while (performance.now() < deadline) {
    const r = await call('status', { room: ROOM });
    const m = (r.data.members || []).find((x) => x.id === PEER);
    if (m && m.online) { online = true; break; }
    await sleep(2000);
  }
  res.peer_online_at = new Date().toISOString();
  if (!online) throw new Error('peer not online: ' + PEER);
  await drain();
  for (let i = 0; i < ROUNDS; i++) {
    const r = await call('send', { room: ROOM, to: PEER, text: 'seat round ' + i });
    res.send_ms.push(r.ms);
    await sleep(50);
  }
  for (let k = 0; k < TASKS; k++) {
    const id = 'T' + (k + 1);
    const r = await call('task_add', { room: ROOM, id, title: 'seat task ' + id, required_artifacts: ['out.txt'] });
    res.task_add_ms.push(r.ms);
  }
  const accepted = new Set();
  const tEnd = performance.now() + TIMEOUT * 1000;
  while (accepted.size < TASKS && performance.now() < tEnd) {
    const r = await call('wait', { room: ROOM, timeout: Math.min(30, TIMEOUT) });
    res.wait_ms.push(r.ms);
    if (r.data.token) await call('ack', { room: ROOM, token: r.data.token });
    for (const ev of r.data.events || []) {
      if (ev.kind === 'task.submitted' && ev.body && ev.body.id) {
        const id = ev.body.id;
        const a = await call('task_accept', { room: ROOM, task: id, note: 'seat bench' });
        res.task_accept_ms.push(a.ms);
        accepted.add(id);
      }
    }
  }
  res.tasks_accepted = accepted.size;
  const c = await call('close', { room: ROOM, summary: 'seat bench done' });
  res.close = { ms: r3(c.ms), closing_seq: c.data.closing_seq, members: c.data.members, ack_deadline: c.data.ack_deadline };
  await call('ack', { room: ROOM, closing: c.data.closing_seq });
  // wait for the peer's closing ack, then finalize
  const tClose = performance.now() + 120000;
  let peerAcked = false;
  while (!peerAcked && performance.now() < tClose) {
    // the peer's closing ack may land BEFORE our own closing ack advances the cursor, so scan from the closing event, not from cursor.last_seq
    const r = await call('wait', { room: ROOM, after: c.data.closing_seq, timeout: 30 });
    if (r.data.token) await call('ack', { room: ROOM, token: r.data.token });
    for (const ev of r.data.events || []) if (ev.kind === 'member.ack' && ev.from === PEER && ev.body && ev.body.closing_seq) peerAcked = true;
  }
  res.peer_closing_ack = peerAcked;
  const f = await call('close', { room: ROOM, finalize: true });
  res.finalize = { ms: r3(f.ms), report_path: f.data.report_path, report_sha256: f.data.report_sha256, unacked: f.data.unacked };
}

async function workerFlow() {
  // Phase 1: directed messages (inbox semantics: wait to:'me', ack each batch)
  let got = 0;
  const t1 = performance.now() + TIMEOUT * 1000 * 3;
  while (got < ROUNDS && performance.now() < t1) {
    const r = await call('wait', { room: ROOM, to: 'me', timeout: 30 });
    res.wait_ms.push(r.ms);
    if (r.data.blocked_by && !r.data.count) { // a broadcast slipped in: drain it without the inbox filter
      await drain();
      continue;
    }
    if (r.data.token) await call('ack', { room: ROOM, token: r.data.token });
    for (const ev of r.data.events || []) {
      got++;
      const ts = Date.parse(ev.ts);
      if (!Number.isNaN(ts)) res.delivery_ms.push(r3(Date.now() - (ts + res.clock_offset_ms)));
    }
  }
  res.messages_received = got;
  // Phase 2: tasks
  const done = new Set();
  const t2 = performance.now() + TIMEOUT * 1000 * 3;
  while (done.size < TASKS && performance.now() < t2) {
    const r = await call('wait', { room: ROOM, timeout: 30 });
    if (r.data.token) await call('ack', { room: ROOM, token: r.data.token });
    for (const ev of r.data.events || []) {
      if (ev.kind === 'task.created' && ev.body && ev.body.id && !done.has(ev.body.id)) {
        const id = ev.body.id;
        const c = await call('task_claim', { room: ROOM, task: id }); res.claim_ms.push(c.ms);
        const p = await call('put', { room: ROOM, task: id, content: 'x'.repeat(1024), name: 'out.txt' }); res.put_ms.push(p.ms);
        const s = await call('task_submit', { room: ROOM, task: id, artifacts: [p.data.artifact_id], summary: 'seat bench' }); res.submit_ms.push(s.ms);
        done.add(id);
      }
      if (ev.kind === 'room.closing') res.closing_seen_at = ev.ts;
    }
  }
  res.tasks_done = done.size;
  // Phase 3: closing ack
  const t3 = performance.now() + 180000;
  let acked = false;
  while (!acked && performance.now() < t3) {
    const r = await call('wait', { room: ROOM, timeout: 30 });
    if (r.data.token) await call('ack', { room: ROOM, token: r.data.token });
    for (const ev of r.data.events || []) {
      if (ev.kind === 'room.closing') {
        const a = await call('ack', { room: ROOM, closing: ev.seq });
        acked = true; res.closing_ack_ms = r3(a.ms);
      }
    }
  }
  res.closing_acked = acked;
}

try {
  const t0 = performance.now();
  await mcp.start(60000);
  res.startup_ms = r3(performance.now() - t0);
  res.tool_count = (await mcp.listTools()).length;
  const j = await call('join', { room: ROOM });
  res.join = { ms: r3(j.ms), state: j.data.state, member: j.data.member };
  for (let i = 0; i < STATUS_N; i++) { const r = await call('status', { room: ROOM }); res.status_ms.push(r.ms); }
  // Rough clock offset (local wall clock - hub wall clock, half-RTT compensated); only used for delivery_ms, hub-side analyze_log.mjs is authoritative.
  { const tS = Date.now(); const r = await call('wait', { room: ROOM, timeout: 0 }); const tE = Date.now(); const evs = r.data.events || []; if (evs.length) res.clock_offset_ms = r3(tE - (tE - tS) / 2 - Date.parse(evs[evs.length - 1].ts)); else res.clock_offset_ms = 0; }
  await drain();
  if (ROLE === 'host') await hostFlow(); else await workerFlow();
} catch (e) {
  res.errors.push(String(e && e.message ? e.message : e));
  process.exitCode = 1;
} finally {
  mcp.close();
  res.stderr_tail = mcp.stderr.slice(-400);
  res.finished_at = new Date().toISOString();
  const text = JSON.stringify(res, null, 2);
  if (OUT) { fs.mkdirSync(path.dirname(OUT), { recursive: true }); fs.writeFileSync(OUT, text); }
  else process.stdout.write(text + '\n');
  process.stderr.write('seat ' + MEMBER + ' (' + ROLE + ') startup=' + res.startup_ms + 'ms status=' + JSON.stringify(stats(res.status_ms)) + ' send=' + JSON.stringify(stats(res.send_ms)) + ' errors=' + res.errors.length + '\n');
}
