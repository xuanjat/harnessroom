#!/usr/bin/env node
// Hub-clock latency analysis of a HarnessRoom event log (download rooms/<id>/log.jsonl from the hub).
//   node bench/analyze_log.mjs <log.jsonl> [--host H] [--worker W]
// Reports: chain verification, message.posted(host->worker) -> member.ack(worker), and per-task
// created -> claimed -> submitted -> accepted, all measured on the hub's own clock.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const core = await import('../lib/core.mjs');
const argv = process.argv.slice(2);
const file = argv.find((a) => !a.startsWith('--'));
const opt = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 ? argv[i + 1] : d; };
if (!file) { console.error('usage: analyze_log.mjs <log.jsonl> [--host H] [--worker W]'); process.exit(2); }
const text = fs.readFileSync(file, 'utf8');
const events = text.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
const host = opt('host', (events.find((e) => e.kind === 'room.created') || {}).from);
const worker = opt('worker', (events.find((e) => e.kind === 'task.claimed') || {}).from);
const T = (e) => Date.parse(e.ts);
const r3 = (x) => +Number(x).toFixed(3);
function stats(xs) { const s = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b); if (!s.length) return { n: 0 }; const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))]; const mean = s.reduce((a, b) => a + b, 0) / s.length; return { n: s.length, mean: r3(mean), median: r3(q(0.5)), p95: r3(q(0.95)), min: r3(s[0]), max: r3(s[s.length - 1]) }; }
const chain = core.verifyChain(events);
const out = { file, events: events.length, host, worker, chain_ok: chain.ok, chain_errors: chain.errors || chain, span_ms: events.length > 1 ? T(events[events.length - 1]) - T(events[0]) : 0, kinds: {} };
for (const e of events) out.kinds[e.kind] = (out.kinds[e.kind] || 0) + 1;
// directed messages host -> worker, acknowledged by the worker's next member.ack with ack_upto >= seq
const msgAck = [];
for (let i = 0; i < events.length; i++) {
  const e = events[i];
  if (e.kind !== 'message.posted' || e.from !== host || !(e.to || []).includes(worker)) continue;
  const ack = events.slice(i + 1).find((x) => x.kind === 'member.ack' && x.from === worker && x.body && !x.body.closing_seq && x.body.ack_upto >= e.seq);
  if (ack) msgAck.push(T(ack) - T(e));
}
out.message_to_ack_ms = stats(msgAck);
// task lifecycles
const tasks = {};
for (const e of events) {
  const id = e.body && e.body.id; if (!id) continue;
  const t = tasks[id] || (tasks[id] = { id });
  if (e.kind === 'task.created') t.created = T(e);
  if (e.kind === 'task.claimed') t.claimed = T(e);
  if (e.kind === 'task.submitted') t.submitted = T(e);
  if (e.kind === 'task.accepted') t.accepted = T(e);
}
out.tasks = Object.values(tasks).map((t) => ({ id: t.id, created_to_claim_ms: t.claimed - t.created, claim_to_submit_ms: t.submitted - t.claimed, submit_to_accept_ms: t.accepted - t.submitted, created_to_accept_ms: t.accepted - t.created }));
out.created_to_claim_ms = stats(out.tasks.map((t) => t.created_to_claim_ms));
out.claim_to_submit_ms = stats(out.tasks.map((t) => t.claim_to_submit_ms));
out.submit_to_accept_ms = stats(out.tasks.map((t) => t.submit_to_accept_ms));
out.created_to_accept_ms = stats(out.tasks.map((t) => t.created_to_accept_ms));
const closing = events.find((e) => e.kind === 'room.closing');
const closed = events.find((e) => e.kind === 'room.closed');
if (closing && closed) {
  out.closing_to_closed_ms = T(closed) - T(closing);
  out.closing_acks = events.filter((e) => e.kind === 'member.ack' && e.body && e.body.closing_seq).map((e) => ({ from: e.from, ms: T(e) - T(closing) }));
  out.report_sha256 = closed.body.report_sha256;
}
delete out.tasks;
console.log(JSON.stringify(out, null, 2));
