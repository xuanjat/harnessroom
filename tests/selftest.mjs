import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import * as ops from '../lib/ops.mjs';
import { createInvite } from '../lib/invite.mjs';
import * as seat from '../lib/seat.mjs';
import { homeDir, readEvents, verifyChain, isHroomError, sha256, VERSION, DEFAULT_HOME } from '../lib/core.mjs';

const baseHome = process.env.HROOM_HOME || DEFAULT_HOME;
const root = path.join(baseHome, '_selftest', 'run-' + Date.now());
process.env.HROOM_HOME = root;
fs.mkdirSync(root, { recursive: true });
let passed = 0;
let failed = 0;
const failures = [];

async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log('PASS ' + name);
  } catch (e) {
    failed += 1;
    failures.push({ name, error: e });
    console.log('FAIL ' + name + ' :: ' + (e.message || e));
  }
}

async function expectCode(code, fn) {
  try {
    await fn();
    assert.fail('expected HroomError ' + code);
  } catch (e) {
    assert.equal(isHroomError(e), true, 'expected HroomError, got ' + (e.stack || e));
    assert.equal(e.code, code, 'expected ' + code + ', got ' + e.code + ': ' + e.message);
  }
}

const HOST = 'dsh-lead';
const WORKER = 'codex-1';
let room;
let t1;
let inputArtifact;
let deliverable;
// 房间外的真实文件：Windows用系统目录，其他系统用/etc/passwd
const FOREIGN_FILE = process.platform === 'win32' ? 'C:\\Windows\\win.ini' : '/etc/passwd';

await check('up creates room, brief and sealed log', async () => {
  const r = await ops.up({ slug: 'selftest', host: HOST, briefText: '# selftest brief\n' });
  room = r.room;
  assert.match(room, /^[0-9]{8}-[0-9]{6}-selftest$/);
  assert.equal(fs.existsSync(path.join(root, 'rooms', room, 'brief.v1.md')), true);
  const events = readEvents(room);
  assert.equal(events.length, 2);
  assert.equal(events[0].kind, 'room.created');
  assert.equal(events[1].kind, 'brief.posted');
  assert.equal(verifyChain(events).ok, true);
});

await check('join host and worker; duplicate worker join is idempotent', async () => {
  const a = await ops.join({ room, member: HOST, harness: 'dsh', role: 'host', pid: 1001 });
  assert.equal(a.joined_seq, 3);
  const b = await ops.join({ room, member: WORKER, harness: 'codex', role: 'worker', pid: 1002 });
  assert.equal(b.joined_seq, 4);
  const c = await ops.join({ room, member: WORKER, harness: 'codex', role: 'worker', pid: 1002 });
  assert.equal(c.resumed, true);
  assert.equal(readEvents(room).length, 4);
});

await check('task add with required input blocks claim until input.ready', async () => {
  const r = await ops.addTask({ room, host: HOST, id: 'T1', title: 'selftest task', requiredInputs: 'spec', requiredArtifacts: 'report.md' });
  t1 = r.task;
  assert.equal(r.status, 'proposed');
  await expectCode('E_INPUT_NOT_READY', () => ops.claimTask({ room, member: WORKER, task: t1 }));
});

await check('host put input then worker claims task', async () => {
  const r = await ops.putArtifact({ room, member: HOST, task: t1, content: 'input spec\n', name: 'spec.md', role: 'input', inputName: 'spec' });
  inputArtifact = r.artifact_id;
  assert.equal(r.input_ready, true);
  const c = await ops.claimTask({ room, member: WORKER, task: t1 });
  assert.equal(c.status, 'claimed');
  assert.equal(c.owner, WORKER);
});

await check('worker put deliverable, submit, host accept copies final', async () => {
  const p = await ops.putArtifact({ room, member: WORKER, task: t1, content: '# report\n\ndone\n', name: 'report.md' });
  deliverable = p.artifact_id;
  assert.equal(p.role, 'deliverable');
  await expectCode('E_TEXT_TOO_LONG', () => ops.send({ room, from: HOST, text: 'x'.repeat(3000) }));
  await expectCode('E_PATH_ESCAPE', () => ops.putArtifact({ room, member: WORKER, task: t1, file: FOREIGN_FILE }));
  const safe = await ops.putArtifact({ room, member: WORKER, task: t1, content: 'safe', name: '../evil.md' });
  assert.equal(safe.path.includes('..'), false);
  assert.ok(safe.path.startsWith('files/work/' + WORKER + '/'));
  const s = await ops.submitTask({ room, member: WORKER, task: t1, artifacts: [deliverable], summary: 'done' });
  assert.equal(s.status, 'submitted');
  const a = await ops.acceptTask({ room, host: HOST, task: t1 });
  assert.equal(a.status, 'accepted');
  const finalRel = a.final_paths[deliverable];
  assert.ok(finalRel.startsWith('files/final/T1/'));
  assert.equal(fs.existsSync(path.join(root, 'rooms', room, finalRel)), true);
  const g = ops.getArtifact({ room, artifact: deliverable });
  assert.equal(g.rel, finalRel);
  assert.equal(g.buffer.toString('utf8'), '# report\n\ndone\n');
});

await check('wait returns pending batch once, ack advances, preview never issues token', async () => {
  await ops.send({ room, from: HOST, to: '*', text: 'hello worker' });
  const w1 = await ops.waitFor({ room, member: WORKER, after: 0, timeout: 0.2 });
  assert.ok(w1.count >= 1);
  assert.ok(w1.token);
  const w1b = await ops.waitFor({ room, member: WORKER, after: 0, timeout: 0.2 });
  assert.equal(w1b.token, w1.token);
  assert.equal(w1b.resumed_pending, true);
  await ops.ack({ room, member: WORKER, token: w1.token });
  const w2 = await ops.waitFor({ room, member: WORKER, after: 0, timeout: 0.2 });
  assert.equal(w2.count, 0);
  assert.equal(w2.token, null);
  const w3 = await ops.waitFor({ room, member: WORKER, after: 999, timeout: 0.2 });
  assert.equal(w3.preview, true);
  assert.equal(w3.token, null);
  await expectCode('E_TOKEN_EXPIRED', () => ops.ack({ room, member: WORKER, token: w1.token }));
});

await check('reject -> rework -> claim -> resubmit -> accept', async () => {
  await ops.addTask({ room, host: HOST, id: 'T2', title: 'rework path' });
  await ops.claimTask({ room, member: WORKER, task: 'T2' });
  const p1 = await ops.putArtifact({ room, member: WORKER, task: 'T2', content: 'v1\n', name: 'r.md' });
  await ops.submitTask({ room, member: WORKER, task: 'T2', artifacts: [p1.artifact_id] });
  const rj = await ops.rejectTask({ room, host: HOST, task: 'T2', reasons: 'missing detail' });
  assert.equal(rj.status, 'rework');
  await ops.claimTask({ room, member: WORKER, task: 'T2' });
  const p2 = await ops.putArtifact({ room, member: WORKER, task: 'T2', content: 'v2 with detail\n', name: 'r.md' });
  await ops.submitTask({ room, member: WORKER, task: 'T2', artifacts: [p2.artifact_id] });
  const a = await ops.acceptTask({ room, host: HOST, task: 'T2' });
  assert.equal(a.status, 'accepted');
});

await check('close requires all tasks accepted; force finalize writes REPORT.md', async () => {
  const c = await ops.closeRoom({ room, host: HOST, summary: 'selftest close' });
  assert.equal(c.status, 'closing');
  await ops.ack({ room, member: HOST, closing: c.closing_seq });
  const f = await ops.finalizeClose({ room, host: HOST, force: true });
  assert.equal(f.status, 'closed');
  assert.equal(fs.existsSync(path.join(root, 'rooms', room, 'REPORT.md')), true);
  await expectCode('E_ROOM_CLOSED', () => ops.send({ room, from: HOST, text: 'after close' }));
  const d = ops.doctor({ room });
  assert.equal(d.checks.find((x) => x.name === 'log_chain').ok, true);
  const events = readEvents(room);
  assert.equal(verifyChain(events).ok, true);
});

await check('MCP server lists 23 tools and answers status', async () => {
  const srv = path.join(import.meta.dirname, '..', 'bin', 'hroom-mcp.mjs');
  const child = spawnSync(process.execPath, [srv], {
    input: [
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
      JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'status', arguments: { room } } }),
    ].join('\n') + '\n',
    encoding: 'utf8',
    env: { ...process.env, HROOM_MEMBER: WORKER, HROOM_HARNESS: 'codex' },
  });
  assert.equal(child.status, 0, child.stderr);
  const lines = child.stdout.trim().split('\n').filter(Boolean).map((x) => JSON.parse(x));
  const list = lines.find((m) => m.id === 2);
  assert.equal(list.result.tools.length, 23);
  const call = lines.find((m) => m.id === 3);
  assert.equal(call.result.isError, false);
  const body = JSON.parse(call.result.content[0].text);
  assert.equal(body.state, 'closed');
});


let room2;
let secTask;
let secArtifact;

await check('workflow: plan waits for user, assignee gate, per-stage user review, auto handoff', async () => {
  const room = (await ops.up({ slug: 'wf', host: HOST, briefText: 'wf' })).room;
  await ops.join({ room, member: HOST, harness: 'dsh', role: 'host', pid: 3001 });
  await ops.join({ room, member: WORKER, harness: 'codex', role: 'worker', pid: 3002 });
  await ops.join({ room, member: 'other-1', harness: 'other', role: 'worker', pid: 3003 });
  const stages = [
    { id: 'S1', title: 'draft', assignee: 'codex', acceptance: '有正文', required_artifacts: ['draft.md'] },
    { id: 'S2', title: 'polish', assignee: WORKER, depends_on: ['S1'], acceptance: '基于draft', required_artifacts: ['final.md'], required_inputs: ['draft.md'] },
  ];
  const wf = await ops.createWorkflow({ room, host: HOST, id: 'WF1', goal: 'test', stages });
  assert.equal(wf.status, 'draft');
  await expectCode('E_CYCLE', () => ops.createWorkflow({ room, host: HOST, id: 'WF2', goal: 'x', stages: [{ id: 'A', depends_on: ['B'] }, { id: 'B', depends_on: ['A'] }] }));
  await expectCode('E_DEP_NOT_FOUND', () => ops.createWorkflow({ room, host: HOST, id: 'WF3', goal: 'x', stages: [{ id: 'A', depends_on: ['ZZ'] }] }));
  await expectCode('E_TASK_DUP', () => ops.createWorkflow({ room, host: HOST, id: 'WF4', goal: 'x', stages: [{ id: 'S1' }] }));
  await expectCode('E_USER_GATE', () => ops.claimTask({ room, member: WORKER, task: 'S1' }));
  await expectCode('E_REASON', () => ops.decide({ room, host: HOST, workflow: 'WF1', decision: 'reject' }));
  const ap = await ops.decide({ room, host: HOST, workflow: 'WF1', decision: 'approve', quote: '可以' });
  assert.equal(ap.workflow_approved, true);
  await expectCode('E_NOT_ASSIGNEE', () => ops.claimTask({ room, member: 'other-1', task: 'S1' }));
  await expectCode('E_DEP_NOT_READY', () => ops.claimTask({ room, member: WORKER, task: 'S2' }));
  await ops.claimTask({ room, member: WORKER, task: 'S1' });
  await ops.putArtifact({ room, member: WORKER, task: 'S1', role: 'deliverable', name: 'draft.md', content: '# d' });
  let a1 = ops.workflowView({ room }).workflows[0].stages[0].artifacts;
  await ops.submitTask({ room, member: WORKER, task: 'S1', artifacts: a1, summary: 's1' });
  await expectCode('E_USER_GATE', () => ops.acceptTask({ room, host: HOST, task: 'S1' }));
  const rev = await ops.decide({ room, host: HOST, task: 'S1', decision: 'revise', note: '再写长一点' });
  assert.equal(rev.task_status, 'rework');
  await ops.claimTask({ room, member: WORKER, task: 'S1' });
  await ops.putArtifact({ room, member: WORKER, task: 'S1', role: 'deliverable', name: 'draft.md', content: '# draft long' });
  a1 = ops.workflowView({ room }).workflows[0].stages[0].artifacts;
  await ops.submitTask({ room, member: WORKER, task: 'S1', artifacts: a1, summary: 's1b' });
  await ops.decide({ room, host: HOST, task: 'S1', decision: 'approve', quote: '通过' });
  const acc = await ops.acceptTask({ room, host: HOST, task: 'S1' });
  assert.deepEqual(acc.handoff.done, ['S2']);
  const v2 = ops.workflowView({ room }).workflows[0].stages[1];
  assert.equal(v2.phase, 'ready');
  assert.equal(v2.inputs[0].from_task, 'S1');
  await ops.decide({ room, host: HOST, workflow: 'WF1', decision: 'pause', note: '先停' });
  assert.equal(ops.workflowView({ room }).workflows[0].stages[1].phase, 'paused');
  await expectCode('E_USER_GATE', () => ops.claimTask({ room, member: WORKER, task: 'S2' }));
  await ops.decide({ room, host: HOST, workflow: 'WF1', decision: 'resume', note: '继续' });
  const nx = ops.nextUp({ room });
  assert.ok(nx.items.some((i) => i.kind === 'handoff' && i.task === 'S2'));
  const card = ops.handoff({ room, task: 'S2' });
  assert.match(card.markdown, /task_claim/);
  const mon = ops.monitor({ room });
  assert.match(mon.markdown, /S2/);
  assert.ok(mon.awaiting_user.length === 0);
});

await check('security room setup: accepted task has one fixed final', async () => {
  const r = await ops.up({ slug: 'sec', host: HOST, briefText: '# sec\n' });
  room2 = r.room;
  await ops.join({ room: room2, member: HOST, harness: 'dsh', role: 'host', pid: 2001 });
  await ops.join({ room: room2, member: WORKER, harness: 'codex', role: 'worker', pid: 2002 });
  await ops.addTask({ room: room2, host: HOST, id: 'T1', title: 'security task', requiredArtifacts: 'report.md' });
  await ops.claimTask({ room: room2, member: WORKER, task: 'T1' });
  const p = await ops.putArtifact({ room: room2, member: WORKER, task: 'T1', content: '# sec report\n', name: 'report.md' });
  secArtifact = p.artifact_id;
  await ops.submitTask({ room: room2, member: WORKER, task: 'T1', artifacts: [secArtifact] });
  const a = await ops.acceptTask({ room: room2, host: HOST, task: 'T1' });
  secTask = a.task;
  const rel = a.final_paths[secArtifact];
  const abs = path.join(root, 'rooms', room2, rel);
  assert.equal(fs.existsSync(abs), true);
  assert.equal(fs.readdirSync(path.dirname(abs)).filter((x) => x.startsWith(secArtifact)).length, 1);
  const again = await ops.acceptTask({ room: room2, host: HOST, task: 'T1' });
  assert.equal(again.idempotent, true);
  assert.equal(fs.readdirSync(path.dirname(abs)).filter((x) => x.startsWith(secArtifact)).length, 1);
  fs.writeFileSync(abs, 'tampered\n');
  await expectCode('E_HASH_MISMATCH', () => ops.closeRoom({ room: room2, host: HOST }));
});

await check('nonce binds member and never appears in log.jsonl', async () => {
  const nonce = 'a'.repeat(32);
  const prev = process.env.HROOM_NONCE;
  try {
    process.env.HROOM_NONCE = nonce;
    const j = await ops.join({ room: room2, member: 'gemini-1', harness: 'gemini', role: 'worker', pid: 2101 });
    assert.equal(j.resumed, false);
    const presence = JSON.parse(fs.readFileSync(path.join(root, 'rooms', room2, 'presence', 'gemini-1.json'), 'utf8'));
    assert.equal(presence.nonce_sha256.length, 64);
    process.env.HROOM_NONCE = 'b'.repeat(32);
    await expectCode('E_NONCE_MISMATCH', () => ops.send({ room: room2, from: 'gemini-1', text: 'bad nonce' }));
    process.env.HROOM_NONCE = nonce;
    const ok = await ops.send({ room: room2, from: 'gemini-1', text: 'nonce ok' });
    assert.equal(ok.ok, true);
    const log = fs.readFileSync(path.join(root, 'rooms', room2, 'log.jsonl'), 'utf8');
    assert.equal(log.includes(nonce), false);
    assert.equal(log.includes('nonce_sha256'), false);
  } finally {
    if (prev === undefined) delete process.env.HROOM_NONCE;
    else process.env.HROOM_NONCE = prev;
  }
});

await check('join rejects pid mismatch and late nonce binding', async () => {
  await ops.join({ room: room2, member: 'late-1', harness: 'codex', role: 'worker', pid: process.pid });
  await expectCode('E_MEMBER_ACTIVE', () => ops.join({ room: room2, member: 'late-1', harness: 'codex', role: 'worker', pid: process.pid + 1 }));
  const prev = process.env.HROOM_NONCE;
  try {
    process.env.HROOM_NONCE = 'e'.repeat(32);
    await expectCode('E_MEMBER_ACTIVE', () => ops.join({ room: room2, member: 'late-1', harness: 'codex', role: 'worker', pid: process.pid + 2 }));
    await expectCode('E_PID_INVALID', () => ops.join({ room: room2, member: 'pid-bad', harness: 'codex', role: 'worker', pid: 0 }));
    await expectCode('E_PID_INVALID', () => ops.join({ room: room2, member: 'pid-bad', harness: 'codex', role: 'worker', pid: 'abc' }));
  } finally {
    if (prev === undefined) delete process.env.HROOM_NONCE;
    else process.env.HROOM_NONCE = prev;
  }
});

await check('directed message is hidden from others and ack survives cursor loss', async () => {
  const nonce = 'a'.repeat(32);
  const prevNonce = process.env.HROOM_NONCE;
  try {
    process.env.HROOM_NONCE = nonce;
    const baseline = await ops.waitFor({ room: room2, member: 'gemini-1', after: 0, timeout: 0.1 });
    assert.ok(baseline.token);
    await ops.ack({ room: room2, member: 'gemini-1', token: baseline.token });
    const secret = 'secret-' + Date.now();
    await ops.send({ room: room2, from: HOST, to: 'gemini-1', text: secret });
    const cw = await ops.waitFor({ room: room2, member: WORKER, after: 0, timeout: 0.1 });
    assert.equal(cw.events.some((e) => e.body && e.body.text === secret), false);
    if (cw.token) await ops.ack({ room: room2, member: WORKER, token: cw.token });
    const gw = await ops.waitFor({ room: room2, member: 'gemini-1', toMe: true, timeout: 0.2 });
    assert.equal(gw.events.some((e) => e.body && e.body.text === secret), true);
    assert.ok(gw.token);
    await ops.ack({ room: room2, member: 'gemini-1', token: gw.token });
    const cp = path.join(root, 'rooms', room2, 'cursors', 'gemini-1.json');
    fs.rmSync(cp, { force: true });
    const after = await ops.waitFor({ room: room2, member: 'gemini-1', timeout: 0.05 });
    assert.equal(after.events.some((e) => e.body && e.body.text === secret), false);
  } finally {
    if (prevNonce === undefined) delete process.env.HROOM_NONCE;
    else process.env.HROOM_NONCE = prevNonce;
  }
});

await check('toMe waits block on unaddressed broadcast without issuing a token', async () => {
  const nonce = 'a'.repeat(32);
  const prevNonce = process.env.HROOM_NONCE;
  try {
    process.env.HROOM_NONCE = nonce;
    const marker = 'broadcast-' + Date.now();
    await ops.send({ room: room2, from: HOST, text: marker });
    const w = await ops.waitFor({ room: room2, member: 'gemini-1', toMe: true, timeout: 0.2 });
    assert.equal(w.events.length, 0);
    assert.equal(w.token, null);
    assert.equal(w.blocked_by && w.blocked_by.reason, 'to-me-broadcast');
    const normal = await ops.waitFor({ room: room2, member: 'gemini-1', timeout: 0.2 });
    assert.ok(normal.token);
    await ops.ack({ room: room2, member: 'gemini-1', token: normal.token });
  } finally {
    if (prevNonce === undefined) delete process.env.HROOM_NONCE;
    else process.env.HROOM_NONCE = prevNonce;
  }
});

await check('toMe waits ignore private messages addressed to other members', async () => {
  const r = await ops.up({ slug: 'tome', host: HOST, briefText: '# tome\n' });
  await ops.join({ room: r.room, member: HOST, harness: 'dsh', role: 'host', pid: 4100 });
  await ops.join({ room: r.room, member: WORKER, harness: 'codex', role: 'worker', pid: 4101 });
  await ops.join({ room: r.room, member: 'gemini-b01', harness: 'gemini', role: 'worker', pid: 4102 });
  const boot = await ops.waitFor({ room: r.room, member: WORKER, timeout: 0.2 });
  assert.ok(boot.token);
  await ops.ack({ room: r.room, member: WORKER, token: boot.token });
  const base = boot.ack_upto;
  assert.ok(base);
  const stranger = 'stranger-' + Date.now();
  await ops.send({ room: r.room, from: HOST, to: 'gemini-b01', text: stranger });
  const w = await ops.waitFor({ room: r.room, member: WORKER, toMe: true, after: base, timeout: 0.2 });
  assert.equal(w.events.length, 0);
  assert.equal(w.token, null);
  assert.equal(w.blocked_by, null);
  assert.equal(w.timed_out, true);
  const direct = 'direct-' + Date.now();
  await ops.send({ room: r.room, from: HOST, to: WORKER, text: direct });
  const d = await ops.waitFor({ room: r.room, member: WORKER, toMe: true, after: base, timeout: 0.2 });
  assert.equal(d.events.some((e) => e.body && e.body.text === direct), true);
  assert.ok(d.token);
  await ops.ack({ room: r.room, member: WORKER, token: d.token });
});

await check('wait can be aborted by supervisor shutdown', async () => {
  const ac = new AbortController();
  const p = ops.waitFor({ room: room2, member: WORKER, after: readEvents(room2).at(-1).seq, timeout: 10, signal: ac.signal });
  setTimeout(() => ac.abort(), 50);
  const w = await p;
  assert.equal(w.code, 'E_ABORTED');
  assert.equal(w.aborted, true);
});

await check('invite kit is bound to one nonce and consumed on join', async () => {
  const nonce = 'c'.repeat(32);
  const prevNonce = process.env.HROOM_NONCE;
  try {
    process.env.HROOM_NONCE = nonce;
    const r = await ops.up({ slug: 'invite', host: HOST, briefText: '# invite\n' });
    await ops.join({ room: r.room, member: HOST, harness: 'dsh', role: 'host', pid: 3000 });
    const kit = path.join(root, 'kits', r.room, 'codex-1');
    const inv = await createInvite({ room: r.room, host: HOST, member: 'codex-1', harness: 'codex', out: kit });
    for (const f of ['invite.json', 'env.ps1', 'env.cmd', 'codex-mcp-add.ps1', 'codex-mcp-remove.ps1', 'run-codex.ps1', 'prompt.md', 'JOIN.md']) {
      assert.equal(fs.existsSync(path.join(kit, f)), true, f);
    }
    const raw = fs.readFileSync(path.join(kit, 'invite.json'), 'utf8');
    const envText = fs.readFileSync(path.join(kit, 'env.ps1'), 'utf8');
    const inviteNonce = (envText.match(/HROOM_NONCE = '([0-9a-f]{32})'/) || [])[1];
    assert.ok(inviteNonce);
    assert.equal(raw.includes(inviteNonce), false);
    assert.equal(raw.includes(inv.nonce_sha256), true);
    assert.equal(envText.includes(inviteNonce), true);
    assert.equal(fs.existsSync(inv.invite_record), true);
    const runCodex = fs.readFileSync(path.join(kit, 'run-codex.ps1'), 'utf8');
    assert.match(runCodex, /Remove-Item Env:HROOM_NONCE/);
    assert.match(runCodex, /-C \$roomDir/);
    const promptText = fs.readFileSync(path.join(kit, 'prompt.md'), 'utf8');
    assert.match(promptText, /room 必须显式填/);
    const removePs = fs.readFileSync(path.join(kit, 'codex-mcp-remove.ps1'), 'utf8');
    assert.match(removePs, /OpenAI\.Codex_\*/);
    const joinDoc = fs.readFileSync(path.join(kit, 'JOIN.md'), 'utf8');
    assert.match(joinDoc, /config\.toml/);
    assert.match(joinDoc, /codex mcp remove hroom/);
    process.env.HROOM_NONCE = 'd'.repeat(32);
    await expectCode('E_NONCE_MISMATCH', () => ops.join({ room: r.room, member: 'codex-1', harness: 'codex', role: 'worker', pid: 3001 }));
    process.env.HROOM_NONCE = inviteNonce;
    const j = await ops.join({ room: r.room, member: 'codex-1', harness: 'codex', role: 'worker', pid: 3001 });
    assert.equal(j.resumed, false);
    assert.equal(fs.existsSync(inv.invite_record), false);
    process.env.HROOM_NONCE = nonce;
    await expectCode('E_INVITE_PATH', () => createInvite({ room: r.room, host: HOST, member: 'codex-2', harness: 'codex', out: path.join(root, 'rooms', r.room, 'kit') }));
    const kit2 = path.join(root, 'kits', r.room, 'codex-2');
    await createInvite({ room: r.room, host: HOST, member: 'codex-2', harness: 'codex', out: kit2 });
    await expectCode('E_INVITE_EXISTS', () => createInvite({ room: r.room, host: HOST, member: 'codex-2', harness: 'codex', out: kit2 }));
    const forced = await createInvite({ room: r.room, host: HOST, member: 'codex-2', harness: 'codex', out: kit2, force: true });
    assert.equal(forced.ok, true);
  } finally {
    if (prevNonce === undefined) delete process.env.HROOM_NONCE;
    else process.env.HROOM_NONCE = prevNonce;
  }
});

await check('antigravity invite kit is wrapper-based; config add/remove is reversible and preserves other servers', async () => {
  const nonce = 'e'.repeat(32);
  const prevNonce = process.env.HROOM_NONCE;
  try {
    process.env.HROOM_NONCE = nonce;
    const r = await ops.up({ slug: 'antigravity', host: HOST, briefText: '# antigravity\n' });
    await ops.join({ room: r.room, member: HOST, harness: 'dsh', role: 'host', pid: 3600 });
    const member = 'gemini-antigravity';
    const kit = path.join(root, 'kits', r.room, member);
    const inv = await createInvite({ room: r.room, host: HOST, member, harness: 'antigravity', out: kit });
    assert.equal(inv.adapter, 'antigravity');
    assert.equal(inv.kit_files.includes('hroom-mcp-wrapper.mjs'), true);
    for (const f of ['invite.json', 'env.ps1', 'env.cmd', 'prompt.md', 'JOIN.md', 'join-env.json', 'hroom-mcp-wrapper.mjs', 'antigravity-mcp-config.mjs', 'antigravity-mcp-add.ps1', 'antigravity-mcp-remove.ps1', 'run-antigravity.ps1']) {
      assert.equal(fs.existsSync(path.join(kit, f)), true, f);
    }
    const raw = fs.readFileSync(path.join(kit, 'invite.json'), 'utf8');
    const joinEnv = JSON.parse(fs.readFileSync(path.join(kit, 'join-env.json'), 'utf8'));
    assert.equal(raw.includes(joinEnv.HROOM_NONCE), false);
    assert.equal(raw.includes(inv.nonce_sha256), true);
    assert.equal(joinEnv.HROOM_MEMBER, member);
    assert.equal(joinEnv.HROOM_HARNESS, 'antigravity');
    assert.equal(joinEnv.HROOM_NONCE.length, 32);
    const wrapper = fs.readFileSync(path.join(kit, 'hroom-mcp-wrapper.mjs'), 'utf8');
    assert.match(wrapper, /join-env\.json/);
    assert.match(wrapper, /HROOM_MCP/);
    const joinDoc = fs.readFileSync(path.join(kit, 'JOIN.md'), 'utf8');
    assert.match(joinDoc, /antigravity-mcp-add\.ps1/);
    assert.match(joinDoc, /--dangerously-skip-permissions/);
    const runPs = fs.readFileSync(path.join(kit, 'run-antigravity.ps1'), 'utf8');
    assert.match(runPs, /--print-timeout/);
    assert.match(runPs, /\$TimeoutSeconds\.ToString\(\) \+ 's'/);
    assert.match(runPs, /GetTempPath\(\)/);
    assert.match(runPs, /--settings/);
    assert.match(runPs, /--dangerously-skip-permissions/);
    assert.match(fs.readFileSync(path.join(kit, 'antigravity-mcp-add.ps1'), 'utf8'), /antigravity-mcp-config\.mjs/);

    const cfg = path.join(kit, 'probe-mcp_config.json');
    fs.writeFileSync(cfg, JSON.stringify({ mcpServers: { keepme: { command: 'x' } } }, null, 2));
    const env = { ...process.env, HROOM_AGY_MCP_CONFIG: cfg };
    const node = process.execPath;
    const add = spawnSync(node, [path.join(kit, 'antigravity-mcp-config.mjs'), 'add'], { env, encoding: 'utf8' });
    assert.equal(add.status, 0, add.stderr);
    const afterAdd = JSON.parse(fs.readFileSync(cfg, 'utf8'));
    assert.ok(afterAdd.mcpServers.hroom);
    assert.equal(afterAdd.mcpServers.hroom.args[0], path.join(kit, 'hroom-mcp-wrapper.mjs'));
    assert.ok(afterAdd.mcpServers.keepme);
    assert.equal(JSON.stringify(afterAdd).includes(joinEnv.HROOM_NONCE), false);
    assert.equal(fs.existsSync(cfg + '.hroom-backup'), true);
    const rem = spawnSync(node, [path.join(kit, 'antigravity-mcp-config.mjs'), 'remove'], { env, encoding: 'utf8' });
    assert.equal(rem.status, 0, rem.stderr);
    const afterRemove = JSON.parse(fs.readFileSync(cfg, 'utf8'));
    assert.equal(afterRemove.mcpServers.hroom, undefined);
    assert.ok(afterRemove.mcpServers.keepme);

    const init = spawnSync(node, [path.join(kit, 'hroom-mcp-wrapper.mjs')], {
      env: { ...process.env },
      input: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'selftest', version: '1' } } }) + '\n',
      encoding: 'utf8',
      timeout: 10000,
    });
    assert.equal(init.status, 0, init.stderr);
    assert.match(init.stdout, /"result"/);
    const initLine = init.stdout.trim().split(/\r?\n/)[0];
    const initMsg = JSON.parse(initLine);
    assert.equal(initMsg.result.serverInfo.name, 'hroom');
    assert.equal(initMsg.result.serverInfo.version, VERSION);

    process.env.HROOM_NONCE = joinEnv.HROOM_NONCE;
    const j = await ops.join({ room: r.room, member, harness: 'antigravity', role: 'worker', pid: 3601 });
    assert.equal(j.resumed, false);
    assert.equal(fs.existsSync(inv.invite_record), false);
  } finally {
    if (prevNonce === undefined) delete process.env.HROOM_NONCE;
    else process.env.HROOM_NONCE = prevNonce;
  }
});

await check('generic invite adapter leaves a portable template for future harnesses', async () => {
  const nonce = 'a'.repeat(32);
  const prevNonce = process.env.HROOM_NONCE;
  try {
    process.env.HROOM_NONCE = nonce;
    const r = await ops.up({ slug: 'generic-invite', host: HOST, briefText: '# generic\n' });
    await ops.join({ room: r.room, member: HOST, harness: 'dsh', role: 'host', pid: 3700 });
    const member = 'future-harness';
    const kit = path.join(root, 'kits', r.room, member);
    const inv = await createInvite({ room: r.room, host: HOST, member, harness: 'future-harness', out: kit });
    assert.equal(inv.adapter, 'generic');
    for (const f of ['invite.json', 'env.ps1', 'env.cmd', 'prompt.md', 'JOIN.md', 'mcp-config.template.json']) {
      assert.equal(fs.existsSync(path.join(kit, f)), true, f);
    }
    const template = JSON.parse(fs.readFileSync(path.join(kit, 'mcp-config.template.json'), 'utf8'));
    assert.equal(template.mcpServers.hroom.env.HROOM_HARNESS, 'future-harness');
    assert.equal(template.mcpServers.hroom.env.HROOM_MEMBER, member);
    assert.equal(template.mcpServers.hroom.command, process.execPath);
    assert.match(template.mcpServers.hroom.args[0], /bin[\\/]hroom-mcp\.mjs$/);
    assert.equal(template.mcpServers.hroom.env.HROOM_NONCE.length, 32);
    assert.equal(fs.readFileSync(path.join(kit, 'invite.json'), 'utf8').includes(template.mcpServers.hroom.env.HROOM_NONCE), false);
    assert.equal(fs.existsSync(path.resolve(import.meta.dirname, '..', 'docs', 'NEW_MEMBER_GUIDE.md')), true);
    const joinDoc = fs.readFileSync(path.join(kit, 'JOIN.md'), 'utf8');
    assert.match(joinDoc, /NEW_MEMBER_GUIDE\.md/);
    assert.match(joinDoc, /mcp-config\.template\.json/);
  } finally {
    if (prevNonce === undefined) delete process.env.HROOM_NONCE;
    else process.env.HROOM_NONCE = prevNonce;
  }
});

await check('leave revokes old nonce and a new invite restores join', async () => {
  const hostNonce = 'c'.repeat(32);
  const prev = process.env.HROOM_NONCE;
  try {
    process.env.HROOM_NONCE = hostNonce;
    const r = await ops.up({ slug: 'revoke', host: HOST, briefText: '# revoke\n' });
    await ops.join({ room: r.room, member: HOST, harness: 'dsh', role: 'host', pid: 3500 });
    const kit = path.join(root, 'kits', r.room, 'codex-3');
    let inv = await createInvite({ room: r.room, host: HOST, member: 'codex-3', harness: 'codex', out: kit });
    const env1 = fs.readFileSync(path.join(kit, 'env.ps1'), 'utf8');
    const n1 = (env1.match(/HROOM_NONCE = '([0-9a-f]{32})'/) || [])[1];
    assert.ok(n1);
    process.env.HROOM_NONCE = n1;
    await ops.join({ room: r.room, member: 'codex-3', harness: 'codex', role: 'worker', pid: 3501 });
    await ops.leave({ room: r.room, member: 'codex-3' });
    const presence = JSON.parse(fs.readFileSync(path.join(root, 'rooms', r.room, 'presence', 'codex-3.json'), 'utf8'));
    assert.equal(presence.nonce_sha256, undefined);
    assert.equal((presence.revoked_nonce_sha256 || []).includes(sha256(n1)), true);
    process.env.HROOM_NONCE = n1;
    await expectCode('E_NONCE_REVOKED', () => ops.join({ room: r.room, member: 'codex-3', harness: 'codex', role: 'worker', pid: 3501 }));
    process.env.HROOM_NONCE = 'b'.repeat(32);
    await expectCode('E_INVITE_REQUIRED', () => ops.join({ room: r.room, member: 'codex-3', harness: 'codex', role: 'worker', pid: 3501 }));
    process.env.HROOM_NONCE = hostNonce;
    inv = await createInvite({ room: r.room, host: HOST, member: 'codex-3', harness: 'codex', out: kit, force: true });
    const env2 = fs.readFileSync(path.join(kit, 'env.ps1'), 'utf8');
    const n2 = (env2.match(/HROOM_NONCE = '([0-9a-f]{32})'/) || [])[1];
    assert.ok(n2);
    assert.notEqual(n2, n1);
    process.env.HROOM_NONCE = n2;
    const j = await ops.join({ room: r.room, member: 'codex-3', harness: 'codex', role: 'worker', pid: 3501 });
    assert.equal(j.resumed, false);
  } finally {
    if (prev === undefined) delete process.env.HROOM_NONCE;
    else process.env.HROOM_NONCE = prev;
  }
});

await check('join recovers when the old PID is gone', async () => {
  const prev = process.env.HROOM_NONCE;
  try {
    process.env.HROOM_NONCE = 'f'.repeat(32);
    const r = await ops.up({ slug: 'rejoin', host: HOST, briefText: '# rejoin\n' });
    await ops.join({ room: r.room, member: HOST, harness: 'dsh', role: 'host', pid: process.pid });
    await ops.join({ room: r.room, member: 'codex-r', harness: 'codex', role: 'worker', pid: 999999 });
    const j = await ops.join({ room: r.room, member: 'codex-r', harness: 'codex', role: 'worker', pid: process.pid });
    assert.equal(j.resumed, false);
    const ev = readEvents(r.room).filter((e) => e.kind === 'member.rejoined' && e.from === 'codex-r');
    assert.equal(ev.length, 1);
  } finally {
    if (prev === undefined) delete process.env.HROOM_NONCE;
    else process.env.HROOM_NONCE = prev;
  }
});

await check('source path prechecks reject UNC, ADS, reserved names and trailing dots', async () => {
  for (const bad of ['\\\\server\\share\\x', 'C:relative', 'foo:bar', 'CON', 'dir\\trail.']) {
    await expectCode('E_PATH_ESCAPE', () => ops.readSourceText({ file: bad, room: room2, label: 'test' }));
  }
  const ok = ops.readSourceText({ file: 'brief.v1.md', room: room2, label: 'test' });
  assert.equal(ok, '# sec\n');
});

await check('finalize on an open room requires close first unless forced', async () => {
  const r = await ops.up({ slug: 'twostep', host: HOST, briefText: '# two\n' });
  await ops.join({ room: r.room, member: HOST, harness: 'dsh', role: 'host', pid: 3100 });
  await expectCode('E_CLOSE_STEP', () => ops.finalizeClose({ room: r.room, host: HOST }));
  assert.equal(ops.status({ room: r.room }).state, 'open');
});

await check('MCP answers ping while a wait call is pending', async () => {
  const srv = path.join(import.meta.dirname, '..', 'bin', 'hroom-mcp.mjs');
  await ops.join({ room: room2, member: 'codex-mcp-ping', harness: 'codex', role: 'worker', pid: 4000 });
  const last = readEvents(room2).at(-1).seq;
  const child = spawn(process.execPath, [srv], {
    env: { ...process.env, HROOM_MEMBER: 'codex-mcp-ping', HROOM_HARNESS: 'codex', HROOM_ROLE: 'worker', HROOM_ROOM: room2 },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let out = '';
  let err = '';
  const got = new Map();
  let resolvePing;
  let rejectPing;
  const pingDone = new Promise((resolve, reject) => { resolvePing = resolve; rejectPing = reject; });
  const timer = setTimeout(() => rejectPing(new Error('ping timeout; stderr=' + err)), 3000);
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (d) => {
    out += d;
    while (out.includes('\n')) {
      const i = out.indexOf('\n');
      const line = out.slice(0, i).trim();
      out = out.slice(i + 1);
      if (!line) continue;
      try {
        const msg = JSON.parse(line);
        got.set(msg.id, msg);
        if (msg.id === 3) resolvePing();
      } catch (_) {}
    }
  });
  child.stderr.on('data', (d) => { err += d; });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) + '\n');
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'wait', arguments: { room: room2, after: last, timeout: 5 } } }) + '\n');
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'ping' }) + '\n');
  await pingDone;
  clearTimeout(timer);
  assert.equal(got.has(3), true);
  assert.equal(got.has(2), false);
  child.stdin.end();
  await new Promise((resolve) => { const t = setTimeout(() => { child.kill(); resolve(); }, 3000); child.on('close', () => { clearTimeout(t); resolve(); }); });
});

await check('MCP pins room, ignores spoofed role, rejects foreign files', async () => {
  const srv = path.join(import.meta.dirname, '..', 'bin', 'hroom-mcp.mjs');
  const lines = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'join', arguments: { room: room2, role: 'host' } } },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'status', arguments: { room: room2 } } },
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'task_get', arguments: { room: room2, task: 't1' } } },
    { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'report', arguments: { room: room2, file_path: FOREIGN_FILE } } },
    { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'status', arguments: { room: 'other-room' } } },
    { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'up', arguments: { slug: 'x' } } },
    { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'report', arguments: { room: room2, content: 'mcp report\n' } } },
  ];
  const child = spawnSync(process.execPath, [srv], {
    input: lines.map((x) => JSON.stringify(x)).join('\n') + '\n',
    encoding: 'utf8',
    env: { ...process.env, HROOM_MEMBER: 'codex-mcp', HROOM_HARNESS: 'codex', HROOM_ROLE: 'worker', HROOM_ROOM: room2 },
  });
  assert.equal(child.status, 0, child.stderr);
  const out = child.stdout.trim().split('\n').filter(Boolean).map((x) => JSON.parse(x));
  const byId = (id) => out.find((x) => x.id === id);
  assert.equal(byId(2).result.isError, false);
  const status = JSON.parse(byId(3).result.content[0].text);
  const me = status.members.find((m) => m.id === 'codex-mcp');
  assert.equal(me.role, 'worker');
  const task = JSON.parse(byId(4).result.content[0].text);
  assert.equal(task.task.id, 'T1');
  assert.equal(Array.isArray(task.task.required_artifacts), true);
  for (const id of [5, 6, 7]) assert.equal(byId(id).result.isError, true, 'call ' + id);
  assert.equal(byId(5).result.content[0].text.includes('E_PATH_ESCAPE'), true);
  assert.equal(byId(6).result.content[0].text.includes('E_ROOM_MISMATCH'), true);
  assert.equal(byId(7).result.content[0].text.includes('E_ROOM_MISMATCH'), true);
  assert.equal(byId(8).result.isError, false);
});

await check('finalize can start from an open room with force', async () => {
  const r = await ops.up({ slug: 'oneday', host: HOST, briefText: '# one-step close\n' });
  await ops.join({ room: r.room, member: HOST, harness: 'dsh', role: 'host', pid: 2001 });
  await ops.join({ room: r.room, member: WORKER, harness: 'codex', role: 'worker', pid: 2002 });
  await ops.addTask({ room: r.room, host: HOST, id: 'T1', title: 'one-step' });
  await ops.claimTask({ room: r.room, member: WORKER, task: 'T1' });
  const p1 = await ops.putArtifact({ room: r.room, member: WORKER, task: 'T1', content: 'done\n', name: 'done.md' });
  await ops.submitTask({ room: r.room, member: WORKER, task: 'T1', artifacts: [p1.artifact_id] });
  await ops.acceptTask({ room: r.room, host: HOST, task: 'T1' });
  const f = await ops.finalizeClose({ room: r.room, host: HOST, force: true });
  assert.equal(f.status, 'closed');
  assert.equal(fs.existsSync(path.join(root, 'rooms', r.room, 'REPORT.md')), true);
});

await check('closed REPORT rebuilds to the logged hash', async () => {
  const closed = readEvents(room).filter((e) => e.kind === 'room.closed').pop();
  const want = closed.body.report_sha256;
  const rp = path.join(root, 'rooms', room, 'REPORT.md');
  fs.rmSync(rp, { force: true });
  const f = await ops.finalizeClose({ room, host: HOST, force: true });
  assert.equal(f.status, 'closed');
  assert.equal(f.repaired, true);
  assert.equal(f.report_sha256, want);
  assert.equal(sha256(fs.readFileSync(rp)), want);
});


// v0.8：自动导出、监视页、transcript与落点配置。以下检查只在selftest根目录内写文件。
await check('auto-export writes per-member records and deliverable copies after every append', async () => {
  const exp = await import('../lib/export.mjs');
  const recRoot = path.join(root, 'records-out');
  const delRoot = path.join(root, 'deliverables-out');
  const prevRec = process.env.HROOM_RECORDS_DIR;
  const prevDel = process.env.HROOM_DELIVERABLES_DIR;
  process.env.HROOM_RECORDS_DIR = recRoot;
  process.env.HROOM_DELIVERABLES_DIR = delRoot;
  try {
    const r = await ops.up({ slug: 'export', host: HOST, briefText: '# export brief\n' });
    await ops.join({ room: r.room, member: HOST, harness: 'dsh', role: 'host', pid: 2004 });
    await ops.join({ room: r.room, member: WORKER, harness: 'codex', role: 'worker', pid: 2003 });
    const t = (await ops.addTask({ room: r.room, host: HOST, id: 'T1', title: 'exported task', requiredArtifacts: 'out.md' })).task;
    await ops.claimTask({ room: r.room, member: WORKER, task: t });
    const a = await ops.putArtifact({ room: r.room, member: WORKER, task: t, content: '# out\n', name: 'out.md' });
    await ops.submitTask({ room: r.room, member: WORKER, task: t, artifacts: [a.artifact_id] });
    await ops.acceptTask({ room: r.room, host: HOST, task: t });
    const last = readEvents(r.room).at(-1).seq;
    const st = exp.exportStatus(r.room);
    assert.equal(st.last_seq, last);
    assert.deepEqual(st.records.map((x) => x.member).sort(), [HOST, WORKER].sort());
    for (const m of [HOST, WORKER]) {
      for (const f of ['transcript.md', 'log.jsonl']) assert.equal(fs.existsSync(path.join(recRoot, m, r.room, f)), true, m + '/' + f);
    }
    assert.ok(fs.readFileSync(path.join(recRoot, WORKER, r.room, 'transcript.md'), 'utf8').includes(r.room));
    const stageDir = path.join(delRoot, r.room, '_loose', 'T1');
    const files = fs.readdirSync(stageDir).filter((f) => f !== '_manifest.json');
    assert.equal(files.length, 1);
    assert.equal(sha256(fs.readFileSync(path.join(stageDir, files[0]))), sha256(Buffer.from('# out\n')));
    await ops.closeRoom({ room: r.room, host: HOST });
    await ops.finalizeClose({ room: r.room, host: HOST, force: true });
    assert.equal(fs.existsSync(path.join(recRoot, HOST, r.room, 'REPORT.md')), true);
  } finally {
    if (prevRec === undefined) delete process.env.HROOM_RECORDS_DIR; else process.env.HROOM_RECORDS_DIR = prevRec;
    if (prevDel === undefined) delete process.env.HROOM_DELIVERABLES_DIR; else process.env.HROOM_DELIVERABLES_DIR = prevDel;
  }
});

await check('monitor page serves health, rooms, room view and pages without leaking room files', async () => {
  const web = await import('../lib/web.mjs');
  const s = await web.startServer({ port: 0, host: '127.0.0.1' });
  const get = async (p) => { const res = await fetch(s.url.replace(/\/$/, '') + p); return { status: res.status, text: await res.text() }; };
  let stopped;
  try {
    const health = JSON.parse((await get('/api/health')).text);
    assert.equal(health.ok, true);
    assert.equal(health.version, VERSION);
    const rooms = JSON.parse((await get('/api/rooms')).text);
    assert.equal(rooms.rooms.some((x) => x.room === room), true);
    const mine = rooms.rooms.find((x) => x.room === room);
    assert.equal(mine.tasks_done >= 1, true, 'tasks_done=' + mine.tasks_done);
    assert.equal(mine.tasks_total >= 1, true);
    const since = readEvents(room).at(-1).seq;
    const view = JSON.parse((await get('/api/room/' + room + '/view?since=' + since + '&timeout=200')).text);
    assert.equal(view.last_seq, since);
    assert.deepEqual(view.events, []);
    assert.equal(Array.isArray(view.members), true);
    const page = await get('/room/' + room);
    assert.equal(page.status, 200);
    assert.ok(/doctype html/i.test(page.text));
    assert.ok(page.text.includes('fetch("/api/room/'));
    assert.ok((await get('/')).text.includes('fetch("/api/rooms")'));
    assert.equal((await get('/')).status, 200);
    assert.equal((await get('/rooms/' + room + '/log.jsonl')).status, 404);
    assert.equal((await get('/api/room/00000000-000000-nope/view?since=0&timeout=50')).status, 404);
  } finally {
    stopped = await web.stopRunning();
    web.stopServer(s);
    await Promise.race([s.closed, new Promise((ok) => setTimeout(() => ok('TIMEOUT'), 4000))]).then((v) => { if (v === 'TIMEOUT') throw new Error('monitor server did not close'); });
  }
  // 同进程测试：监视页已接受shutdown并关闭，但selftest进程本身还活着，所以stopRunning按pid判定running=true（独立进程时为false）。
  assert.equal(stopped.http_status, 200);
  assert.equal(fs.existsSync(web.monitorFile()), false);
});

await check('transcript and config resolve records and deliverable directories', async () => {
  const exp = await import('../lib/export.mjs');
  const text = exp.transcriptOf(room, { member: HOST });
  assert.ok(text.includes(room));
  const prevRec = process.env.HROOM_RECORDS_DIR;
  const prevDel = process.env.HROOM_DELIVERABLES_DIR;
  delete process.env.HROOM_RECORDS_DIR;
  delete process.env.HROOM_DELIVERABLES_DIR;
  try {
    const dir = path.join(root, 'rec-new');
    exp.setConfig({ recordsMember: 'new-harness', recordsDir: dir });
    assert.equal(path.resolve(exp.loadConfig().records['new-harness']), path.resolve(dir));
    assert.equal(path.resolve(exp.resolveRecordsDir('', 'new-harness')), path.resolve(dir));
    exp.setConfig({ recordsMember: 'new-harness', recordsDir: null });
    assert.equal(exp.loadConfig().records['new-harness'], undefined);
    exp.setConfig({ deliverablesDir: path.join(root, 'del-new') });
    assert.equal(path.resolve(exp.resolveDeliverablesRoot()), path.resolve(root, 'del-new'));
    exp.setConfig({ deliverablesDir: null });
    assert.throws(() => exp.assertDirValue('relative/dir', 'records'), (e) => isHroomError(e) && e.code === 'E_CONFIG');
    await expectCode('E_CONFIG', () => exp.setConfig({ deliverablesDir: 'relative' }));
    // NB-03：环境变量指定的落点与配置走同一套校验（相对路径一律 E_CONFIG）
    process.env.HROOM_DELIVERABLES_DIR = 'relative/env';
    assert.throws(() => exp.resolveDeliverablesRoot(), (e) => isHroomError(e) && e.code === 'E_CONFIG');
    process.env.HROOM_RECORDS_DIR = 'relative/env';
    assert.throws(() => exp.resolveRecordsDir('m1', null), (e) => isHroomError(e) && e.code === 'E_CONFIG');
    delete process.env.HROOM_DELIVERABLES_DIR;
    delete process.env.HROOM_RECORDS_DIR;
    await expectCode('E_CONFIG', () => exp.setConfig({ recordsMember: 'Bad Key!', recordsDir: dir }));
  } finally {
    if (prevRec === undefined) delete process.env.HROOM_RECORDS_DIR; else process.env.HROOM_RECORDS_DIR = prevRec;
    if (prevDel === undefined) delete process.env.HROOM_DELIVERABLES_DIR; else process.env.HROOM_DELIVERABLES_DIR = prevDel;
  }
});

await check('portable defaults: data root follows the host OS and engine modules join paths portably', async () => {
  assert.equal(DEFAULT_HOME, process.platform === 'win32' ? 'I:\\Harnessroom' : path.join(os.homedir(), '.harnessroom'));
  const libDir = path.join(import.meta.dirname, '..', 'lib');
  const dirs = /^(input|work|final|quarantine|cursors|presence|spawns|reports|locks|files|invites|history|rooms|seats)$/;
  const suspicious = [];
  for (const f of fs.readdirSync(libDir).sort()) {
    if (!f.endsWith('.mjs') || f === 'invite.mjs') continue;   // invite.mjs 内嵌Windows套件脚本文本，下面单独断言
    fs.readFileSync(path.join(libDir, f), 'utf8').split('\n').forEach((line, i) => {
      for (const m of line.matchAll(/'[^'\r\n]*?\\\\([A-Za-z][A-Za-z0-9_.-]*)/g)) {
        if (dirs.test(m[1])) suspicious.push(f + ':' + (i + 1) + ' → ' + m[1]);
      }
    });
  }
  assert.deepEqual(suspicious, []);
  assert.equal(fs.readFileSync(path.join(libDir, 'invite.mjs'), 'utf8').includes("'invites\\\\'"), false);
});

let seatRoom = '';
await check('seat: launcher injects identity, replaces its own stale session, honours expiry', async () => {
  const r = await ops.up({ slug: 'seat', host: HOST, briefText: '# seat\n' });
  const sroom = r.room;
  seatRoom = sroom;
  await ops.join({ room: sroom, member: HOST, harness: 'dsh', role: 'host', pid: 9001 });
  const a = await seat.addSeat({ room: sroom, host: HOST, member: 'nuomi-dsh', harness: 'dsh', role: 'worker', hub: 'yuntun' });
  assert.equal(a.kind, 'ssh');
  assert.equal(a.nonce, undefined);
  const privateSeat = JSON.parse(fs.readFileSync(seat.seatPath(sroom, 'nuomi-dsh'), 'utf8'));
  assert.equal(privateSeat.nonce.length, 32);
  assert.equal(a.nonce_sha256, sha256(privateSeat.nonce));
  await expectCode('E_SEAT_EXISTS', () => seat.addSeat({ room: sroom, host: HOST, member: 'nuomi-dsh', harness: 'dsh' }));
  await expectCode('E_NOT_HOST', () => seat.addSeat({ room: sroom, host: 'nuomi-dsh', member: 'zeta', harness: 'dsh' }));
  await expectCode('E_HUB', () => seat.addSeat({ room: sroom, host: HOST, member: 'zeta', harness: 'dsh', hub: 'yuntun; rm -rf /' }));

  const launcher = path.join(import.meta.dirname, '..', 'bin', 'hroom-seat.mjs');
  const env = { ...process.env, HROOM_HOME: root };
  const chk = spawnSync(process.execPath, [launcher, sroom, 'nuomi-dsh', '--check'], { env, encoding: 'utf8' });
  assert.equal(chk.status, 0, chk.stderr);
  const pub = JSON.parse(chk.stdout);
  assert.equal(pub.member, 'nuomi-dsh');
  assert.equal(pub.nonce, undefined);
  assert.equal(chk.stdout.includes(privateSeat.nonce), false);

  let seq = 0;
  const pending = new Map();
  function openSeat() {
    const child = spawn(process.execPath, [launcher, sroom, 'nuomi-dsh'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let buf = '';
    let err = '';
    const exited = new Promise((res) => child.on('exit', (code) => res(code)));
    child.stderr.on('data', (d) => { err += d; });
    child.stdout.on('data', (d) => {
      buf += d;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); } catch (_) { continue; }
        if (msg.id !== undefined && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
      }
    });
    const call = (method, params) => new Promise((res, rej) => {
      const id = 'r' + (++seq);
      const t = setTimeout(() => { pending.delete(id); rej(new Error('timeout: ' + method + ' ' + err)); }, 8000);
      pending.set(id, (m) => { clearTimeout(t); res(m); });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
    const tool = async (name, args) => {
      const m = await call('tools/call', { name, arguments: args || {} });
      assert.equal(m.error, undefined, JSON.stringify(m));
      return JSON.parse(m.result.content[0].text);
    };
    const hello = async () => {
      await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'selftest-seat', version: '0' } });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    };
    return { child, call, tool, hello, exited };
  }
  const A = openSeat();
  await A.hello();
  const j1 = await A.tool('join', { room: sroom });
  assert.equal(j1.ok, true);
  assert.equal(j1.resumed, false);
  // 旧连接没断就重连：同一席位的新连接替换自己的旧进程，别人（非席位）仍会被拒绝
  const B = openSeat();
  await B.hello();
  const j2 = await B.tool('join', { room: sroom });
  assert.equal(j2.ok, true);
  assert.equal(j2.resumed, false);
  assert.notEqual(await Promise.race([A.exited, new Promise((res) => setTimeout(() => res('still-alive'), 8000))]), 'still-alive');
  const presence = JSON.parse(fs.readFileSync(path.join(root, 'rooms', sroom, 'presence', 'nuomi-dsh.json'), 'utf8'));
  assert.equal(presence.seat, true);
  // 记录的是MCP子进程的pid（启动器的子进程），不是启动器本身
  assert.ok(Number.isInteger(presence.pid) && presence.pid > 0 && presence.pid !== B.child.pid);
  const kinds = readEvents(sroom).filter((e) => (e.body.member || e.from) === 'nuomi-dsh').map((e) => e.kind);
  assert.deepEqual(kinds, ['member.joined', 'member.rejoined']);
  assert.equal(JSON.stringify(readEvents(sroom)).includes(privateSeat.nonce), false);

  // 一次性CLI走同一个启动器
  const cli = spawnSync(process.execPath, [launcher, sroom, 'nuomi-dsh', '--', 'status', '--room', sroom, '--json'], { env, encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(cli.stdout.includes(privateSeat.nonce), false);
  B.child.stdin.end();
  assert.equal(await B.exited, 0);

  // 续期换nonce；过期与删除都被启动器拒绝
  const rn = await seat.renewSeat({ room: sroom, host: HOST, member: 'nuomi-dsh' });
  assert.equal(rn.renewed, true);
  assert.notEqual(rn.nonce_sha256, a.nonce_sha256);
  const chk2 = spawnSync(process.execPath, [launcher, sroom, 'nuomi-dsh', '--check'], { env, encoding: 'utf8' });
  assert.equal(chk2.status, 0, chk2.stderr);
  const sp = seat.seatPath(sroom, 'nuomi-dsh');
  fs.writeFileSync(sp, JSON.stringify({ ...JSON.parse(fs.readFileSync(sp, 'utf8')), expires_at: '2000-01-01T00:00:00.000Z' }, null, 2));
  const chk3 = spawnSync(process.execPath, [launcher, sroom, 'nuomi-dsh', '--check'], { env, encoding: 'utf8' });
  assert.equal(chk3.status, 4);
  assert.equal(JSON.parse(chk3.stderr.trim().split('\n').pop()).code, 'E_SEAT_EXPIRED');
  const rm = await seat.removeSeat({ room: sroom, host: HOST, member: 'nuomi-dsh' });
  assert.equal(rm.removed, true);
  assert.equal(rm.invite_removed, true);
  assert.equal(fs.existsSync(rm.seat), false);
  const chk4 = spawnSync(process.execPath, [launcher, sroom, 'nuomi-dsh', '--check'], { env, encoding: 'utf8' });
  assert.equal(chk4.status, 3);
  assert.equal(JSON.parse(chk4.stderr.trim().split('\n').pop()).code, 'E_SEAT_NOT_FOUND');
  assert.equal(seat.listSeats({ room: sroom }).seats.length, 0);
});

await check('seat: an offline seat member is not online, does not block closing, and can be re-invited', async () => {
  // 上一个用例结束后 nuomi-dsh 仍在日志里（未 leave），但它的 MCP 进程已退出
  const sroom = seatRoom;
  const st = ops.status({ room: sroom });
  const me = st.members.find((m) => m.id === 'nuomi-dsh');
  assert.equal(me.active, true);
  assert.equal(me.online, false);
  const again = await createInvite({ room: sroom, host: HOST, member: 'nuomi-dsh', harness: 'dsh', role: 'worker', kind: 'ssh', hub: 'yuntun', hubHome: '/home/dsh/harnessroom-home', out: path.join(root, 'kits', 'nuomi-again'), force: true });
  assert.equal(again.kind, 'ssh');
  const cl = await ops.closeRoom({ room: sroom, host: HOST });
  assert.equal(cl.members.includes('nuomi-dsh'), false);
  await ops.ack({ room: sroom, member: HOST, closing: cl.closing_seq });
  const fin = await ops.finalizeClose({ room: sroom, host: HOST });
  assert.equal(fin.status, 'closed');
  assert.deepEqual(fin.unacked, []);
});

await check('ssh invite kit carries no secret and points the member at the hub launcher', async () => {
  const r = await ops.up({ slug: 'xdev', host: HOST, briefText: '# xdev\n' });
  const xr = r.room;
  await ops.join({ room: xr, member: HOST, harness: 'dsh', role: 'host', pid: 9101 });
  const kit = path.join(root, 'kits', 'nuomi');
  const res = await createInvite({ room: xr, host: HOST, member: 'nuomi-dsh', harness: 'dsh', role: 'worker', kind: 'ssh', hub: 'yuntun', hubHome: '/home/dsh/harnessroom-home', out: kit, force: true });
  assert.equal(res.kind, 'ssh');
  assert.equal(res.adapter, 'dsh');
  assert.equal(res.nonce, undefined);
  const nonce = JSON.parse(fs.readFileSync(res.seat, 'utf8')).nonce;
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  const files = walk(kit);
  assert.equal(files.length, res.kit_files.length);
  for (const f of files) {
    assert.equal(fs.readFileSync(f, 'utf8').includes(nonce), false, 'nonce leaked into ' + f);
    assert.equal(path.basename(f).endsWith('.ps1') && /^env\./.test(path.basename(f)), false, 'no env file in a seat kit');
  }
  const cfg = JSON.parse(fs.readFileSync(path.join(kit, 'mcp-config.generic.json'), 'utf8'));
  assert.equal(cfg.mcpServers.hroom.command, 'ssh');
  assert.ok(cfg.mcpServers.hroom.args.includes('yuntun'));
  assert.equal(cfg.mcpServers.hroom.args.at(-1), 'HROOM_HOME=/home/dsh/harnessroom-home hroom-seat ' + xr + ' nuomi-dsh');
  const patch = fs.readFileSync(path.join(kit, 'dsh-mcp-bundle', 'cordis.patch.yml'), 'utf8');
  assert.match(patch, /'@deepseek-ai\/dsh-mcp-client'/);
  assert.match(patch, /transport: stdio/);
  assert.match(patch, /command: ssh/);
  const pkg = JSON.parse(fs.readFileSync(path.join(kit, 'dsh-mcp-bundle', 'package.json'), 'utf8'));
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml');
  const join = fs.readFileSync(res.join_doc, 'utf8');
  assert.ok(join.includes('hroom-seat ' + xr + ' nuomi-dsh'));
  assert.ok(join.includes('--check'));
  assert.ok(fs.readFileSync(path.join(kit, 'hroom-remote.sh'), 'utf8').includes('exec ssh -T -o BatchMode=yes'));
  assert.ok(fs.readFileSync(path.join(kit, 'hroom-remote.ps1'), 'utf8').includes('exit $LASTEXITCODE'));
  for (const f of res.kit_files) assert.equal(fs.existsSync(path.join(kit, f)), true, f);
});
export async function run() {
  return { ok: failed === 0, passed, failed, root };
}

console.log('');
console.log('selftest: ' + passed + ' passed, ' + failed + ' failed');
if (!failed && !process.env.HROOM_KEEP_SELFTEST) {
  try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) {}
}
if (failed) {
  for (const f of failures) console.error(f.name + '\n' + (f.error.stack || f.error));
  process.exit(1);
}
