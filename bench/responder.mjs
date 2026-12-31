#!/usr/bin/env node
// Hub-local worker for the seat benchmark: joins in-process on the hub (same clock as the event log),
// answers the host's directed messages (wait to:'me' + ack), runs claim/put/submit for each task and acks room.closing.
//   node bench/responder.mjs --room R --member nuomi-worker [--rounds 20] [--tasks 5] [--timeout 120] [--out bench/results/responder.json]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d; };
const ROOM = opt('room'), MEMBER = opt('member', 'nuomi-worker'), ROUNDS = +opt('rounds', 20), TASKS = +opt('tasks', 5), TIMEOUT = +opt('timeout', 120), OUT = opt('out', '');
if (!ROOM) { console.error('usage: responder.mjs --room <id> [--member name] [--rounds N] [--tasks N] [--timeout s] [--out file]'); process.exit(2); }
if (opt('home', '')) process.env.HROOM_HOME = opt('home', '');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const core = await import('../lib/core.mjs');
const ops = await import('../lib/ops.mjs');
const r3 = (x) => +Number(x).toFixed(3);
// wall clock: the responder runs on the hub machine, so Date.parse(ev.ts) (hub clock) is directly comparable
const now = () => Date.now();
const res = { meta: { hostname: os.hostname(), platform: process.platform, room: ROOM, member: MEMBER, rounds: ROUNDS, tasks: TASKS, started_at: new Date().toISOString() }, join_ms: null, delivery_ms: [], claim_ms: [], put_ms: [], submit_ms: [], closing_ack_ms: null, messages: 0, tasks_done: 0, errors: [] };
try {
  process.env.HROOM_NONCE = crypto.randomBytes(16).toString('hex');
  let t = now();
  res.join = await ops.join({ room: ROOM, member: MEMBER, harness: 'dsh', role: 'worker', pid: process.pid });
  res.join_ms = r3(now() - t);
  // drain opening broadcasts
  for (let i = 0; i < 5; i++) { const d = await ops.waitFor({ room: ROOM, member: MEMBER, timeout: 0 }); if (d.token) await ops.ack({ room: ROOM, member: MEMBER, token: d.token }); if (!d.count) break; }
  const t1 = now() + TIMEOUT * 1000 * 3;
  while (res.messages < ROUNDS && now() < t1) {
    const d = await ops.waitFor({ room: ROOM, member: MEMBER, to: 'me', timeout: 30 });
    if (d.blocked_by && !d.count) { for (let i = 0; i < 5; i++) { const x = await ops.waitFor({ room: ROOM, member: MEMBER, timeout: 0 }); if (x.token) await ops.ack({ room: ROOM, member: MEMBER, token: x.token }); if (!x.count) break; } continue; }
    if (d.token) await ops.ack({ room: ROOM, member: MEMBER, token: d.token });
    for (const ev of d.events) { res.messages++; const ts = Date.parse(ev.ts); if (!Number.isNaN(ts)) res.delivery_ms.push(r3(now() - ts)); }
  }
  const done = new Set();
  const t2 = now() + TIMEOUT * 1000 * 3;
  while (done.size < TASKS && now() < t2) {
    const d = await ops.waitFor({ room: ROOM, member: MEMBER, timeout: 30 });
    if (d.token) await ops.ack({ room: ROOM, member: MEMBER, token: d.token });
    for (const ev of d.events) {
      if (ev.kind === 'task.created' && ev.body && ev.body.id && !done.has(ev.body.id)) {
        const id = ev.body.id;
        t = now(); await ops.claimTask({ room: ROOM, member: MEMBER, task: id }); res.claim_ms.push(r3(now() - t));
        t = now(); const p = await ops.putArtifact({ room: ROOM, member: MEMBER, task: id, content: 'x'.repeat(1024), name: 'out.txt' }); res.put_ms.push(r3(now() - t));
        t = now(); await ops.submitTask({ room: ROOM, member: MEMBER, task: id, artifacts: [p.artifact_id], summary: 'responder' }); res.submit_ms.push(r3(now() - t));
        done.add(id);
      }
    }
  }
  res.tasks_done = done.size;
  const t3 = now() + 180000;
  let acked = false;
  while (!acked && now() < t3) {
    const d = await ops.waitFor({ room: ROOM, member: MEMBER, timeout: 30 });
    if (d.token) await ops.ack({ room: ROOM, member: MEMBER, token: d.token });
    for (const ev of d.events) if (ev.kind === 'room.closing') { t = now(); await ops.ack({ room: ROOM, member: MEMBER, closing: ev.seq }); res.closing_ack_ms = r3(now() - t); acked = true; }
  }
  res.closing_acked = acked;
} catch (e) { res.errors.push(String(e && e.message ? e.message : e)); process.exitCode = 1; }
res.finished_at = new Date().toISOString();
const text = JSON.stringify(res, null, 2);
if (OUT) { fs.mkdirSync(path.dirname(OUT), { recursive: true }); fs.writeFileSync(OUT, text); } else process.stdout.write(text + '\n');
process.stderr.write('responder ' + MEMBER + ' messages=' + res.messages + ' tasks=' + res.tasks_done + ' closing=' + res.closing_acked + ' errors=' + res.errors.length + '\n');
