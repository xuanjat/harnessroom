#!/usr/bin/env node
// Print a compact summary (median/p95) of one or more bench/local.mjs result files.
//   node bench/summarize.mjs bench/results/mixian.json bench/results/nuomi.json
import fs from 'node:fs';
const s = (x) => (x && typeof x === 'object' && x.median !== undefined) ? x.median + '/' + x.p95 : '-';
for (const f of process.argv.slice(2)) {
  const r = JSON.parse(fs.readFileSync(f, 'utf8'));
  console.log('# ' + r.meta.label + '  ' + r.meta.platform + '/' + r.meta.os_release + ' node' + r.meta.node + ' ' + r.meta.cpu + ' x' + r.meta.logical_cores + ' ' + r.meta.memory_gb + 'GB fs=' + r.meta.tmp_fs);
  for (const c of r.chain) console.log('  chain ' + c.events + ' events (' + c.log_bytes + ' B, ' + c.bytes_per_event + ' B/ev): append1 ' + s(c.append_single_ms) + '  append200 ' + s(c.append_batch200_ms) + '  verify ' + s(c.verify_chain_ms) + '  reduce ' + s(c.reduce_ms));
  const m = r.messaging.inproc_two_member;
  console.log('  msg send ' + s(m.send_ms) + '  delivery ' + s(m.delivery_ms) + '  total ' + s(m.send_to_delivery_ms));
  const t = r.task_pipeline;
  console.log('  task add ' + s(t.add_ms) + '  claim ' + s(t.claim_ms) + '  put1k ' + s(t.put_1k_ms) + '  put100k ' + s(t.put_100k_ms) + '  submit ' + s(t.submit_ms) + '  accept ' + s(t.accept_ms) + '  total ' + s(t.total_ms));
  const x = r.transport;
  console.log('  xport inproc ' + s(x.inprocess_status_ms) + '  node-start ' + s(x.node_startup_ms) + '  cli ' + s(x.cli_status_ms) + '  mcp-start ' + x.mcp.startup_ms + '  mcp-status ' + s(x.mcp.status_ms) + '  mcp-send ' + s(x.mcp.send_ms) + '  tools=' + x.mcp.tool_count);
  const p = x.mcp_task_pipeline;
  console.log('  mcp pipe add ' + s(p.add_ms) + '  claim ' + s(p.claim_ms) + '  put ' + s(p.put_1k_ms) + '  submit ' + s(p.submit_ms) + '  accept ' + s(p.accept_ms) + '  total ' + s(p.total_ms));
  const cc = r.concurrent;
  console.log('  concurrent ' + cc.writers + 'x' + cc.sends_per_writer + ' ok=' + cc.chain_ok + ' ' + cc.events_observed + '/' + cc.events_expected + ' ' + cc.throughput_events_per_s + ' ev/s  per-send ' + s(cc.per_send_ms));
  console.log('  close closing ' + r.close.closing_ms + '  ack ' + r.close.ack_ms + '  finalize ' + r.close.finalize_ms + '  report=' + r.close.report_exists + ' (' + r.close.report_bytes + ' B)');
}
