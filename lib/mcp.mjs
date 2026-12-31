import fs from 'node:fs';
import path from 'node:path';
import { HroomError, isHroomError, VERSION, fail } from './core.mjs';
import * as ops from './ops.mjs';

const TOOLS = [
  { name: 'up', description: '创建房间，写入任务简报，成为host；brief_path仅在HROOM_SOURCE_ROOT内可读', inputSchema: { type: 'object', properties: { slug: { type: 'string' }, brief: { type: 'string' }, brief_path: { type: 'string' } }, required: ['slug'] } },
  { name: 'join', description: '以当前harness成员身份加入房间；身份只取环境变量', inputSchema: { type: 'object', properties: { room: { type: 'string' } }, required: ['room'] } },
  { name: 'status', description: '读取房间状态、成员、任务与产物汇总', inputSchema: { type: 'object', properties: { room: { type: 'string' } }, required: ['room'] } },
  { name: 'board', description: '读取房间看板Markdown', inputSchema: { type: 'object', properties: { room: { type: 'string' } }, required: ['room'] } },
  { name: 'send', description: '发送一条房间消息（≤2KB，正文更大用artifact）', inputSchema: { type: 'object', properties: { room: { type: 'string' }, to: { type: 'string' }, text: { type: 'string' }, artifact_id: { type: 'string' }, refs: { type: 'array', items: { type: 'string' } }, reply_to: { type: 'string' }, intent: { type: 'string' } }, required: ['room'] } },
  { name: 'wait', description: '有界长轮询等待新事件，返回ack_token；不推进游标', inputSchema: { type: 'object', properties: { room: { type: 'string' }, after: { type: 'integer' }, timeout: { type: 'number' }, kinds: { type: 'array', items: { type: 'string' } }, to: { type: 'string' }, poll_seq: { type: 'integer' } }, required: ['room'] } },
  { name: 'ack', description: '确认已处理到ack_token，推进游标；或确认关房', inputSchema: { type: 'object', properties: { room: { type: 'string' }, token: { type: 'string' }, closing: { type: 'integer' }, closing_seq: { type: 'integer' } }, required: ['room'] } },
  { name: 'task_add', description: 'host添加任务及其依赖、验收、必需产物/输入', inputSchema: { type: 'object', properties: { room: { type: 'string' }, id: { type: 'string' }, title: { type: 'string' }, desc: { type: 'string' }, depends_on: { type: 'array', items: { type: 'string' } }, acceptance: { type: 'string' }, required_artifacts: { type: 'array', items: { type: 'string' } }, required_inputs: { type: 'array', items: { type: 'string' } } }, required: ['room', 'id', 'title'] } },
  { name: 'task_claim', description: '领取一个proposed任务（CAS，输入未齐会拒绝）', inputSchema: { type: 'object', properties: { room: { type: 'string' }, task: { type: 'string' } }, required: ['room', 'task'] } },
  { name: 'task_get', description: '读取指定任务的完整字段，任务ID大小写不敏感', inputSchema: { type: 'object', properties: { room: { type: 'string' }, task: { type: 'string' } }, required: ['room', 'task'] } },
  { name: 'task_submit', description: '提交任务产物清单与摘要', inputSchema: { type: 'object', properties: { room: { type: 'string' }, task: { type: 'string' }, artifacts: { type: 'array', items: { type: 'string' } }, artifact: { type: 'string' }, summary: { type: 'string' } }, required: ['room', 'task'] } },
  { name: 'task_accept', description: 'host验收任务，产物复制到files/final', inputSchema: { type: 'object', properties: { room: { type: 'string' }, task: { type: 'string' }, note: { type: 'string' } }, required: ['room', 'task'] } },
  { name: 'task_reject', description: 'host驳回任务，填写驳回原因', inputSchema: { type: 'object', properties: { room: { type: 'string' }, task: { type: 'string' }, reasons: { anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] } }, required: ['room', 'task', 'reasons'] } },
  { name: 'put', description: '登记产物并把字节写入files/work/<member>或files/input；源文件只读HROOM_SOURCE_ROOT或房间', inputSchema: { type: 'object', properties: { room: { type: 'string' }, task: { type: 'string' }, content: { type: 'string' }, file_path: { type: 'string' }, name: { type: 'string' }, role: { type: 'string' }, input_name: { type: 'string' } }, required: ['room', 'task'] } },
  { name: 'get', description: '按artifact id读取产物元数据与受控内容', inputSchema: { type: 'object', properties: { room: { type: 'string' }, artifact: { type: 'string' } }, required: ['room', 'artifact'] } },
  { name: 'report', description: '写本成员报告到reports/<member>.md并追加报告事件', inputSchema: { type: 'object', properties: { room: { type: 'string' }, content: { type: 'string' }, text: { type: 'string' }, file_path: { type: 'string' } }, required: ['room'] } },
  { name: 'leave', description: '成员退出房间并记member.left', inputSchema: { type: 'object', properties: { room: { type: 'string' }, reason: { type: 'string' } }, required: ['room'] } },
  { name: 'close', description: 'host发起关房；finalize=true时在ack或force后关闭并生成REPORT.md', inputSchema: { type: 'object', properties: { room: { type: 'string' }, summary: { type: 'string' }, finalize: { type: 'boolean' }, force: { type: 'boolean' } }, required: ['room'] } },
  { name: 'spawn', description: '预留：按需拉起短命worker（当前staging未启用）', inputSchema: { type: 'object', properties: { room: { type: 'string' }, harness: { type: 'string' } }, required: ['room', 'harness'] } },
  { name: 'doctor', description: '体检：node版本、房间可写、日志哈希链', inputSchema: { type: 'object', properties: { room: { type: 'string' } } } },
  { name: 'monitor', description: '只读监视卡：各workflow阶段状态、哪些在等用户、最近决定', inputSchema: { type: 'object', properties: { room: { type: 'string' } }, required: ['room'] } },
  { name: 'workflow_next', description: '只读：下一步该谁做什么（可领取阶段、等用户/等host的阶段）', inputSchema: { type: 'object', properties: { room: { type: 'string' } }, required: ['room'] } },
  { name: 'handoff', description: '只读：生成某阶段的交接卡Markdown（任务做什么、怎么交、交完停）', inputSchema: { type: 'object', properties: { room: { type: 'string' }, task: { type: 'string' } }, required: ['room', 'task'] } },
];

const ENV_MEMBER = () => process.env.HROOM_MEMBER || null;
const ENV_HARNESS = () => process.env.HROOM_HARNESS || 'unknown';
const ENV_ROLE = () => process.env.HROOM_ROLE || 'worker';
const ENV_TASK = () => process.env.HROOM_TASK || null;
const ENV_SPAWN = () => process.env.HROOM_SPAWN_ID || null;
const ENV_ROOM = () => process.env.HROOM_ROOM || null;
const ENV_SOURCE_ROOT = () => process.env.HROOM_SOURCE_ROOT || null;

function textResult(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  return { content: [{ type: 'text', text }], isError: false };
}
function errorResult(e) {
  const obj = isHroomError(e) ? e.toJSON() : { ok: false, code: 'E_INTERNAL', message: e.message };
  return { content: [{ type: 'text', text: JSON.stringify(obj) }], isError: true };
}
function requireMemberArg() {
  if (!ENV_MEMBER()) fail('E_NO_FROM', '缺少HROOM_MEMBER环境变量', 'supervisor启动时必须注入成员身份');
  return ENV_MEMBER();
}

function isText(buf) {
  if (!buf.length) return true;
  if (buf.includes(0)) return false;
  const s = buf.toString('utf8');
  return !s.includes('\uFFFD');
}

function pinRoom(name, args) {
  const pinned = ENV_ROOM();
  if (!pinned) return;
  if (name === 'up') fail('E_ROOM_MISMATCH', 'HROOM_ROOM已锁定，不能再创建房间', '在当前房间内工作，或清空HROOM_ROOM后重试');
  if (args.room !== undefined && String(args.room) !== pinned) {
    fail('E_ROOM_MISMATCH', '工具参数room与HROOM_ROOM不一致', '不要跨房间调用；使用HROOM_ROOM指定的房间');
  }
  args.room = pinned;
}

async function callTool(name, args, signal) {
  args = args || {};
  pinRoom(name, args);
  if (name === 'up') {
    let briefText = args.brief;
    if (!briefText && args.brief_path) {
      briefText = ops.readSourceText({ file: args.brief_path, sourceRoot: ENV_SOURCE_ROOT(), room: null, label: '简报源文件' });
    }
    return ops.up({ slug: args.slug, host: requireMemberArg(), harness: ENV_HARNESS(), briefText });
  }
  if (name === 'join') {
    return ops.join({ room: args.room, member: requireMemberArg(), harness: ENV_HARNESS(), role: ENV_ROLE(), task: ENV_TASK(), spawnId: ENV_SPAWN(), pid: process.pid, cwd: process.cwd() });
  }
  if (name === 'status') return ops.status({ room: args.room });
  if (name === 'board') return ops.board({ room: args.room });
  if (name === 'send') return ops.send({ room: args.room, from: requireMemberArg(), to: args.to, text: args.text, artifactId: args.artifact_id, refs: args.refs, replyTo: args.reply_to, intent: args.intent });
  if (name === 'wait') return ops.waitFor({ room: args.room, member: requireMemberArg(), after: args.after, timeout: args.timeout, kinds: args.kinds, toMe: args.to === 'me', pollSeq: args.poll_seq, signal });
  if (name === 'ack') return ops.ack({ room: args.room, member: requireMemberArg(), token: args.token, closing: args.closing !== undefined ? args.closing : args.closing_seq });
  if (name === 'task_add') return ops.addTask({ room: args.room, host: requireMemberArg(), id: args.id, title: args.title, desc: args.desc, dependsOn: args.depends_on, acceptance: args.acceptance, requiredArtifacts: args.required_artifacts, requiredInputs: args.required_inputs });
  if (name === 'task_claim') return ops.claimTask({ room: args.room, member: requireMemberArg(), task: args.task });
  if (name === 'task_get') return ops.getTask({ room: args.room, task: args.task });
  if (name === 'task_submit') return ops.submitTask({ room: args.room, member: requireMemberArg(), task: args.task, artifacts: args.artifacts || (args.artifact ? [args.artifact] : []), summary: args.summary });
  if (name === 'task_accept') return ops.acceptTask({ room: args.room, host: requireMemberArg(), task: args.task, note: args.note });
  if (name === 'task_reject') return ops.rejectTask({ room: args.room, host: requireMemberArg(), task: args.task, reasons: args.reasons });
  if (name === 'put') return ops.putArtifact({ room: args.room, member: requireMemberArg(), task: args.task, file: args.file_path, content: args.content, name: args.name, role: args.role, inputName: args.input_name, sourceRoot: ENV_SOURCE_ROOT() });
  if (name === 'get') {
    const a = ops.getArtifact({ room: args.room, artifact: args.artifact });
    const out = { ok: true, room: args.room, artifact: a.artifact, bytes: a.bytes, sha256: a.sha256 };
    if (isText(a.buffer) && a.buffer.length <= 262144) out.text = a.buffer.toString('utf8');
    else if (a.buffer.length <= 2097152) out.base64 = a.buffer.toString('base64');
    else out.too_large = true;
    return out;
  }
  if (name === 'report') return ops.report({ room: args.room, member: requireMemberArg(), text: args.content !== undefined ? args.content : args.text, file: args.file_path, sourceRoot: ENV_SOURCE_ROOT() });
  if (name === 'leave') return ops.leave({ room: args.room, member: requireMemberArg(), reason: args.reason });
  if (name === 'close') {
    if (args.finalize) return ops.finalizeClose({ room: args.room, host: requireMemberArg(), force: !!args.force });
    return ops.closeRoom({ room: args.room, host: requireMemberArg(), summary: args.summary });
  }
  if (name === 'spawn') fail('E_UNSUPPORTED', 'spawn在staging原型中未启用', '见方案v1.5 §9.2；P2适配器完成后再开');
  if (name === 'monitor') return ops.monitor({ room: args.room });
  if (name === 'workflow_next') return ops.nextUp({ room: args.room });
  if (name === 'handoff') return ops.handoff({ room: args.room, task: args.task });
  if (name === 'doctor') return ops.doctor({ room: args.room });
  fail('E_USAGE', '未知工具: ' + name);
}

function send(msg) {
  try { process.stdout.write(JSON.stringify(msg) + '\n'); } catch (e) { try { process.stderr.write('hroom-mcp write: ' + (e.code || e.message) + '\n'); } catch (_) {} }
}

async function handle(msg, signal) {
  if (!msg || typeof msg !== 'object') return;
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'hroom', version: VERSION } } });
    return;
  }
  if (msg.method === 'notifications/initialized') return;
  if (msg.method === 'ping') { send({ jsonrpc: '2.0', id: msg.id, result: {} }); return; }
  if (msg.method === 'tools/list') { send({ jsonrpc: '2.0', id: msg.id, result: { tools: TOOLS } }); return; }
  if (msg.method === 'tools/call') {
    const name = msg.params && msg.params.name;
    try {
      const result = await callTool(name, (msg.params && msg.params.arguments) || {}, signal);
      send({ jsonrpc: '2.0', id: msg.id, result: textResult(result) });
    } catch (e) {
      send({ jsonrpc: '2.0', id: msg.id, result: errorResult(e) });
    }
    return;
  }
  if (msg.id !== undefined) send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found: ' + msg.method } });
}

export async function serve() {
  let buf = '';
  let queue = Promise.resolve();
  const active = new Set();
  const abort = new AbortController();
  const safeHandle = (msg) => handle(msg, abort.signal).catch((e) => {
    try { process.stderr.write('hroom-mcp handler: ' + (e.stack || e.message) + '\n'); } catch (_) {}
  });
  const dispatch = (msg) => {
    if (!msg || typeof msg !== 'object') return;
    if (msg.method === 'initialize' || msg.method === 'notifications/initialized' || msg.method === 'ping' || msg.method === 'tools/list') {
      void safeHandle(msg);
      return;
    }
    if (msg.method === 'tools/call' && msg.params && msg.params.name === 'wait') {
      const p = safeHandle(msg);
      active.add(p);
      p.finally(() => active.delete(p));
      return;
    }
    queue = queue.then(() => safeHandle(msg));
  };
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buf += chunk;
    while (true) {
      const nl = buf.indexOf('\n');
      if (nl < 0) break;
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch (e) { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); continue; }
      dispatch(msg);
    }
  });
  const shutdown = async () => {
    abort.abort();
    try { await queue; } catch (_) {}
    await Promise.allSettled(Array.from(active));
    process.exit(0);
  };
  process.stdin.on('end', shutdown);
  // v0.9：MCP可经ssh stdio承载（hroom-seat）；连接断开先到SIGHUP，走同一条收尾路径——中止wait、跑完队列、释放锁再退出。
  for (const sig of ['SIGHUP', 'SIGTERM']) { try { process.on(sig, shutdown); } catch (_) {} }
  process.stdin.resume();
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))) serve();
