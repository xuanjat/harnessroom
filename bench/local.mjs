#!/usr/bin/env node
// HarnessRoom single-machine micro-benchmarks. Everything runs against a throw-away HROOM_HOME.
//   node bench/local.mjs --label mixian [--out bench/results/mixian.json] [--quick] [--tmp <parent-dir>]
//   --tmp picks the parent directory for the throw-away HROOM_HOME (default: os.tmpdir()),
//   so the same host can be measured on different file systems (e.g. /tmp tmpfs vs $HOME ext4).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d; };
const LABEL = opt('label', os.hostname().toLowerCase());
const QUICK = argv.includes('--quick');
const TMP_OPT = argv.indexOf('--tmp') >= 0 ? argv[argv.indexOf('--tmp') + 1] : null;
if (TMP_OPT) { fs.mkdirSync(TMP_OPT, { recursive: true }); process.env.TMPDIR = TMP_OPT; process.env.TMP = TMP_OPT; process.env.TEMP = TMP_OPT; }
const OUT = opt('out', '');
const HOME = fs.mkdtempSync(path.join(TMP_OPT || os.tmpdir(), 'hroom-bench-'));
process.env.HROOM_HOME = HOME;

const core = await import('../lib/core.mjs');
const ops = await import('../lib/ops.mjs');
const { McpClient } = await import('./mcpclient.mjs');

const now = () => performance.now();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hex = (n) => crypto.randomBytes(n).toString('hex');
const log = (s) => process.stderr.write(s + '\n');
const r3 = (x) => +Number(x).toFixed(3);
function stats(xs) {
  const s = [...xs].sort((a, b) => a - b);
  const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  const mean = s.reduce((a, b) => a + b, 0) / s.length;
  return { n: s.length, mean: r3(mean), median: r3(q(0.5)), p95: r3(q(0.95)), min: r3(s[0]), max: r3(s[s.length - 1]), stddev: r3(Math.sqrt(s.reduce((a, b) => a + (b - mean) ** 2, 0) / s.length)) };
}
const asHost = () => { process.env.HROOM_NONCE = HOST.nonce; };
const asWork = () => { process.env.HROOM_NONCE = WORK.nonce; };
const HOST = { name: 'bench-host', nonce: hex(16) };
const WORK = { name: 'bench-worker', nonce: hex(16) };
const results = { meta: {}, chain: [], messaging: {}, task_pipeline: {}, transport: {}, concurrent: {}, close: {} };

function envInfo() {
  let cpu = os.cpus()[0] ? os.cpus()[0].model.trim() : 'unknown';
  let fsType = 'unknown';
  if (process.platform === 'linux') { const r = spawnSync('stat', ['-f', '-c', '%T', HOME], { encoding: 'utf8' }); if (r.status === 0) fsType = r.stdout.trim(); }
  else if (process.platform === 'win32') { const r = spawnSync('powershell', ['-NoProfile', '-Command', "(Get-Volume -DriveLetter " + HOME[0] + ").FileSystem"], { encoding: 'utf8' }); if (r.status === 0) fsType = r.stdout.trim(); }
  results.meta = { label: LABEL, hostname: os.hostname(), platform: process.platform, os_release: os.release(), arch: process.arch, node: process.version, hroom_version: core.VERSION, cpu, logical_cores: os.cpus().length, memory_gb: r3(os.totalmem() / 2 ** 30), tmp_fs: fsType, data_root: HOME, started_at: new Date().toISOString(), quick: QUICK };
}

async function freshRoom(slug) {
  asHost();
  const r = await ops.up({ slug, host: HOST.name, harness: 'bench', briefText: '# bench\n' });
  await ops.join({ room: r.room, member: HOST.name, harness: 'bench', role: 'host', pid: process.pid });
  return r.room;
}
async function freshRoomWithWorker(slug) {
  const room = await freshRoom(slug);
  asWork();
  await ops.join({ room, member: WORK.name, harness: 'bench', role: 'worker', pid: process.pid });
  return room;
}

// E1: hash-chain scaling — append (single + batch200), verify, reduce vs log length.
async function fillRoom(n) {
  const room = await freshRoom('chain' + n);
  let count = 2;
  const drafts = (k, tag) => Array.from({ length: k }, (_, j) => ({ from: HOST.name, to: ['*'], kind: 'message.posted', body: { text: tag + j, refs: [], reply_to: null, intent: 'note' } }));
  while (count < n) { const k = Math.min(200, n - count); asHost(); await core.appendEvents(room, drafts(k, 'fill' + count + '-')); count += k; }
  return room;
}
async function e1() {
  for (const n of (QUICK ? [1000, 5000] : [1000, 2000, 5000, 10000])) {
    log('E1 chain n=' + n);
    const room = await fillRoom(n);
    const single = [];
    for (let i = 0; i < 30; i++) {
      asHost();
      const t0 = now();
      await core.appendEvents(room, [{ from: HOST.name, to: ['*'], kind: 'message.posted', body: { text: 'single', refs: [], reply_to: null, intent: 'note' } }]);
      single.push(now() - t0);
    }
    const batch = [];
    for (let i = 0; i < 5; i++) {
      asHost();
      const t0 = now();
      await core.appendEvents(room, Array.from({ length: 200 }, () => ({ from: HOST.name, to: ['*'], kind: 'message.posted', body: { text: 'batch', refs: [], reply_to: null, intent: 'note' } })));
      batch.push(now() - t0);
    }
    const events = core.readEvents(room);
    const verify = [], reduce = [];
    for (let i = 0; i < 5; i++) {
      let t0 = now(); core.verifyChain(events); verify.push(now() - t0);
      t0 = now(); core.reduce(events); reduce.push(now() - t0);
    }
    const bytes = fs.statSync(core.roomFile(room, 'log.jsonl')).size;
    results.chain.push({ events: events.length, log_bytes: bytes, bytes_per_event: r3(bytes / events.length), append_single_ms: stats(single), append_batch200_ms: stats(batch), verify_chain_ms: stats(verify), reduce_ms: stats(reduce) });
  }
}

// E2: two members, one process: targeted send -> wait(to=me) delivery latency (fs.watch path).
async function e2() {
  log('E2 messaging');
  const room = await freshRoomWithWorker('msg');
  // Drain the opening broadcasts (room.created, brief.posted, joins) so targeted waits start at the live cursor.
  for (let i = 0; i < 5; i++) {
    asWork();
    const d = await ops.waitFor({ room, member: WORK.name, timeout: 0 });
    if (d.token) await ops.ack({ room, member: WORK.name, token: d.token });
    if (!d.count || !d.blocked_by) break;
  }
  const send = [], delivery = [], total = [];
  const K = 60;
  for (let k = 0; k < K; k++) {
    asWork();
    const waiter = ops.waitFor({ room, member: WORK.name, to: 'me', timeout: 10 });
    await sleep(25);
    asHost();
    const t0 = now();
    await ops.send({ room, from: HOST.name, to: [WORK.name], text: 'ping ' + k });
    const t1 = now();
    const r = await waiter;
    const t2 = now();
    if (!r.ok || r.count !== 1) throw new Error('wait failed ' + JSON.stringify(r).slice(0, 300));
    asWork();
    await ops.ack({ room, member: WORK.name, token: r.token });
    send.push(t1 - t0); delivery.push(t2 - t1); total.push(t2 - t0);
  }
  results.messaging.inproc_two_member = { rounds: K, send_ms: stats(send), delivery_ms: stats(delivery), send_to_delivery_ms: stats(total) };
}

// E3: task pipeline in-process: add -> claim -> put(1KB) -> put(100KB) -> submit -> accept.
async function e3() {
  log('E3 task pipeline');
  const room = await freshRoomWithWorker('task');
  const N = QUICK ? 5 : 10;
  const small = 'x'.repeat(1024);
  const big = ('y'.repeat(79) + '\n').repeat(1280);
  const per = { add: [], claim: [], put_1k: [], put_100k: [], submit: [], accept: [] };
  const totals = [];
  for (let i = 0; i < N; i++) {
    const id = 'T' + (i + 1);
    const t0 = now();
    asHost();
    let t = now(); await ops.addTask({ room, host: HOST.name, id, title: 'task ' + id, requiredArtifacts: ['out.txt'] }); per.add.push(now() - t);
    asWork();
    t = now(); await ops.claimTask({ room, member: WORK.name, task: id }); per.claim.push(now() - t);
    t = now(); const a1 = await ops.putArtifact({ room, member: WORK.name, task: id, content: small, name: 'out.txt' }); per.put_1k.push(now() - t);
    t = now(); const a2 = await ops.putArtifact({ room, member: WORK.name, task: id, content: big, name: 'big.txt' }); per.put_100k.push(now() - t);
    t = now(); await ops.submitTask({ room, member: WORK.name, task: id, artifacts: [a1.artifact_id, a2.artifact_id] }); per.submit.push(now() - t);
    asHost();
    t = now(); await ops.acceptTask({ room, host: HOST.name, task: id }); per.accept.push(now() - t);
    totals.push(now() - t0);
  }
  results.task_pipeline.rounds = N;
  for (const k of Object.keys(per)) results.task_pipeline[k + '_ms'] = stats(per[k]);
  results.task_pipeline.total_ms = stats(totals);
}

// E4: transport overhead — in-process call vs CLI process spawn vs persistent stdio MCP.
async function e4() {
  log('E4 transport');
  const room = await freshRoom('xport');
  const inproc = [];
  for (let i = 0; i < 100; i++) { const t = now(); ops.status({ room }); inproc.push(now() - t); }
  results.transport.inprocess_status_ms = stats(inproc);

  const nodeStart = [];
  for (let i = 0; i < 5; i++) { const t = now(); await new Promise((res) => { const c = spawn(process.execPath, ['-e', '0'], { stdio: 'ignore', windowsHide: true }); c.on('exit', res); }); nodeStart.push(now() - t); }
  results.transport.node_startup_ms = stats(nodeStart);

  const cli = [];
  const CLI = path.join(ROOT, 'bin', 'hroom.mjs');
  for (let i = 0; i < (QUICK ? 5 : 10); i++) {
    const t = now();
    const r = await new Promise((res) => {
      const c = spawn(process.execPath, [CLI, 'status', '--room', room, '--json'], { env: { ...process.env, HROOM_NONCE: HOST.nonce }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      let out = ''; c.stdout.on('data', (d) => { out += d; }); c.on('exit', (code) => res({ code, out }));
    });
    if (r.code !== 0) throw new Error('cli failed ' + r.out);
    cli.push(now() - t);
  }
  results.transport.cli_status_ms = stats(cli);

  const mcpEnv = (who) => ({ HROOM_MEMBER: who.name, HROOM_NONCE: who.nonce, HROOM_ROOM: room });
  const MCP = path.join(ROOT, 'bin', 'hroom-mcp.mjs');
  const mcpH = new McpClient(process.execPath, [MCP], mcpEnv(HOST));
  await mcpH.start();
  const tools = await mcpH.listTools();
  const mcpStatus = [];
  for (let i = 0; i < 30; i++) { const r = await mcpH.call('status', { room }); if (!r.ok) throw new Error('mcp status ' + r.raw); mcpStatus.push(r.ms); }
  const mcpSend = [];
  for (let i = 0; i < 10; i++) { const r = await mcpH.call('send', { room, text: 'mcp ' + i }); if (!r.ok) throw new Error('mcp send ' + r.raw); mcpSend.push(r.ms); }
  results.transport.mcp = { startup_ms: r3(mcpH.startupMs), tool_count: tools.length, tool_names: tools.map((t) => t.name), status_ms: stats(mcpStatus), send_ms: stats(mcpSend) };

  // MCP task pipeline: host MCP + worker MCP, each op = one MCP round trip.
  const mcpW = new McpClient(process.execPath, [MCP], { ...mcpEnv(WORK), HROOM_ROLE: 'worker' });
  await mcpW.start();
  const j = await mcpW.call('join', { room });
  if (!j.ok) throw new Error('mcp join ' + j.raw);
  const mp = { add: [], claim: [], put_1k: [], submit: [], accept: [] };
  const mtot = [];
  const small = 'x'.repeat(1024);
  for (let i = 0; i < (QUICK ? 3 : 5); i++) {
    const id = 'M' + (i + 1);
    const t0 = now();
    let r = await mcpH.call('task_add', { room, id, title: 'mcp ' + id, required_artifacts: ['out.txt'] }); if (!r.ok) throw new Error(r.raw); mp.add.push(r.ms);
    r = await mcpW.call('task_claim', { room, task: id }); if (!r.ok) throw new Error(r.raw); mp.claim.push(r.ms);
    r = await mcpW.call('put', { room, task: id, content: small, name: 'out.txt' }); if (!r.ok) throw new Error(r.raw); mp.put_1k.push(r.ms); const aid = r.data.artifact_id;
    r = await mcpW.call('task_submit', { room, task: id, artifacts: [aid] }); if (!r.ok) throw new Error(r.raw); mp.submit.push(r.ms);
    r = await mcpH.call('task_accept', { room, task: id }); if (!r.ok) throw new Error(r.raw); mp.accept.push(r.ms);
    mtot.push(now() - t0);
  }
  results.transport.mcp_task_pipeline = { rounds: mp.add.length };
  for (const k of Object.keys(mp)) results.transport.mcp_task_pipeline[k + '_ms'] = stats(mp[k]);
  results.transport.mcp_task_pipeline.total_ms = stats(mtot);
  mcpH.close(); mcpW.close();
}

// E5: four concurrent MCP servers (separate processes) appending to one log; integrity check afterwards.
async function e5() {
  log('E5 concurrent');
  const room = await freshRoom('conc');
  const MCP = path.join(ROOT, 'bin', 'hroom-mcp.mjs');
  const PER = QUICK ? 20 : 50;
  const W = 4;
  const clients = [];
  for (let i = 0; i < W; i++) {
    const c = new McpClient(process.execPath, [MCP], { HROOM_MEMBER: 'w' + (i + 1), HROOM_ROOM: room, HROOM_ROLE: 'worker' });
    await c.start();
    const r = await c.call('join', { room });
    if (!r.ok) throw new Error('join ' + r.raw);
    clients.push(c);
  }
  const base = core.readEvents(room).length;
  const lat = [];
  const t0 = now();
  await Promise.all(clients.map(async (c, idx) => {
    for (let i = 0; i < PER; i++) {
      const r = await c.call('send', { room, text: 'c' + idx + '-' + i });
      if (!r.ok) throw new Error('send ' + r.raw);
      lat.push(r.ms);
    }
  }));
  const wall = now() - t0;
  const events = core.readEvents(room);
  const v = core.verifyChain(events);
  results.concurrent = { writers: W, sends_per_writer: PER, events_expected: base + W * PER, events_observed: events.length, chain_ok: v.ok, wall_ms: r3(wall), throughput_events_per_s: r3((W * PER) / (wall / 1000)), per_send_ms: stats(lat) };
  for (const c of clients) c.close();
}

// E6: two-phase close: closing -> online member ack -> finalize (REPORT.md).
async function e6() {
  log('E6 close');
  const room = await freshRoomWithWorker('close');
  asHost();
  let t = now();
  const c = await ops.closeRoom({ room, host: HOST.name, summary: 'bench close' });
  const closingMs = now() - t;
  const acks = [];
  for (const who of c.members) {
    process.env.HROOM_NONCE = who === WORK.name ? WORK.nonce : HOST.nonce;
    t = now();
    await ops.ack({ room, member: who, closing: c.closing_seq });
    acks.push(now() - t);
  }
  const ackMs = Math.max(...acks);
  asHost();
  t = now();
  const f = await ops.finalizeClose({ room, host: HOST.name });
  const finMs = now() - t;
  const report = core.roomFile(room, 'REPORT.md');
  results.close = { closing_ms: r3(closingMs), ack_ms: r3(ackMs), finalize_ms: r3(finMs), members_required_to_ack: c.members.length, report_exists: fs.existsSync(report), report_bytes: fs.existsSync(report) ? fs.statSync(report).size : 0, final_status: f.status };
}

envInfo();
log('data root ' + HOME);
try {
  await e1(); await e2(); await e3(); await e4(); await e5(); await e6();
} finally {
  results.meta.finished_at = new Date().toISOString();
  fs.rmSync(HOME, { recursive: true, force: true });
}
const text = JSON.stringify(results, null, 2);
if (OUT) { fs.mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true }); fs.writeFileSync(OUT, text); log('wrote ' + OUT); }
process.stdout.write(text + '\n');
