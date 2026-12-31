import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_HOME, fail, homeDir, roomDir, roomFile, nowIso, rand, sha256File,
  ensureDir, readJson, writeJsonAtomic, readEventsTolerant, reduce, acquireLock, releaseLock, listRooms, assertRoomId,
} from './core.mjs';

// 落点解析顺序：环境变量（测试与单工作区机器） > <home>/config.json > 本机默认值（只对默认数据根生效）。
// 本机默认值来自tlf 2026-12-25口径“默认就好”：交付物集中放chatroom-gemini，沟通记录各自工作区保留。
const MACHINE_DEFAULTS = {
  deliverables_dir: 'D:/deepseek_workspaces/chatroom-gemini/harnessroom/deliverables',
  records: {
    'gemini-antigravity': 'D:/deepseek_workspaces/chatroom-gemini/harnessroom/records',
    'dsh-lead': 'D:/deepseek_workspaces/ds11/HarnessRoom_records',
  },
};

const BS = String.fromCharCode(92);
const KEY_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;

function configPath() {
  return path.join(homeDir(), 'config.json');
}

export function assertDirValue(dir, label) {
  const v = String(dir === undefined || dir === null ? '' : dir).trim();
  const name = label || '目录';
  if (!v) fail('E_CONFIG', name + '为空');
  if (v.includes(String.fromCharCode(0))) fail('E_CONFIG', name + '含控制字符');
  if (v.startsWith(BS + BS) || v.startsWith('//')) fail('E_CONFIG', name + '不接受UNC路径: ' + v, '先映射为本地盘符');
  if (!path.isAbsolute(v)) fail('E_CONFIG', name + '必须是绝对路径: ' + v);
  if (/^[A-Za-z]:[^\\/]/.test(v)) fail('E_CONFIG', name + '不能是盘符相对路径: ' + v);
  if (v.replace(/^[A-Za-z]:/, '').includes(':')) fail('E_CONFIG', name + '不接受NTFS数据流路径: ' + v);
  return path.resolve(v);
}

function normalizeConfig(raw) {
  const c = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const out = { deliverables_dir: null, records: {} };
  if (c.deliverables_dir) out.deliverables_dir = assertDirValue(c.deliverables_dir, 'deliverables_dir');
  if (c.records && typeof c.records === 'object' && !Array.isArray(c.records)) {
    for (const [k, v] of Object.entries(c.records)) {
      if (!KEY_RE.test(k)) fail('E_CONFIG', 'records的键必须是成员ID或harness名: ' + k);
      out.records[k] = assertDirValue(v, 'records.' + k);
    }
  }
  return out;
}

export function loadConfig() {
  return normalizeConfig(readJson(configPath(), {}));
}

export function saveConfig(cfg) {
  writeJsonAtomic(configPath(), cfg);
  return cfg;
}

// setConfig({ deliverablesDir }) 改交付物根目录；setConfig({ recordsMember, recordsDir }) 改某成员/某harness的记录目录，recordsDir为空表示删除。
export function setConfig(patch) {
  const cfg = loadConfig();
  if (patch.deliverablesDir !== undefined) cfg.deliverables_dir = patch.deliverablesDir ? assertDirValue(patch.deliverablesDir, 'deliverables_dir') : null;
  if (patch.recordsMember !== undefined) {
    const m = String(patch.recordsMember);
    if (!KEY_RE.test(m)) fail('E_CONFIG', 'records的键必须是成员ID或harness名: ' + m);
    if (patch.recordsDir) cfg.records[m] = assertDirValue(patch.recordsDir, 'records.' + m);
    else delete cfg.records[m];
  }
  return saveConfig(normalizeConfig(cfg));
}

function defaultsActive() {
  return path.resolve(homeDir()).toLowerCase() === path.resolve(DEFAULT_HOME).toLowerCase();
}

export function resolveDeliverablesRoot() {
  const env = process.env.HROOM_DELIVERABLES_DIR;
  if (env && env.trim()) return assertDirValue(env, 'HROOM_DELIVERABLES_DIR'); // 环境变量与配置走同一套校验：相对路径、UNC、ADS 一律 E_CONFIG
  const cfg = loadConfig();
  if (cfg.deliverables_dir) return cfg.deliverables_dir;
  if (defaultsActive()) return path.resolve(MACHINE_DEFAULTS.deliverables_dir);
  return null;
}

export function resolveRecordsDir(member, harness) {
  const env = process.env.HROOM_RECORDS_DIR;
  if (env && env.trim()) return path.join(assertDirValue(env, 'HROOM_RECORDS_DIR'), member || harness || '_'); // 环境变量覆盖：每个成员一个子目录，避免两方记录互相覆盖
  const cfg = loadConfig();
  if (member && cfg.records[member]) return cfg.records[member];
  if (harness && cfg.records[harness]) return cfg.records[harness];
  if (defaultsActive() && MACHINE_DEFAULTS.records[member]) return path.resolve(MACHINE_DEFAULTS.records[member]);
  return null;
}

export function exportTargetsConfigured() {
  if ((process.env.HROOM_RECORDS_DIR || '').trim() || (process.env.HROOM_DELIVERABLES_DIR || '').trim()) return true;
  if (defaultsActive()) return true;
  const cfg = loadConfig();
  return !!(cfg.deliverables_dir || Object.keys(cfg.records).length);
}

function clock(ts) {
  return String(ts || '').replace('T', ' ').slice(0, 19);
}

function taskLabel(state, b) {
  const id = b.id || b.task || '';
  const t = state.tasks[id];
  return t ? t.id + '「' + t.title + '」' : String(id || '');
}

// 把一条非消息事件写成一句人话；监视页、对话记录共用。
export function describeEvent(ev, state) {
  const b = ev.body || {};
  const who = ev.from === 'system' ? '系统' : ev.from;
  const tid = () => taskLabel(state, b);
  switch (ev.kind) {
    case 'room.created': return '房间创建（slug=' + (b.slug || '') + '，host=' + (b.host || '') + '）';
    case 'brief.posted': return who + ' 发布简报 ' + (b.path || '');
    case 'brief.revised': return who + ' 修订简报 ' + (b.path || '');
    case 'member.joined': return who + ' 加入房间（harness=' + (b.harness || '?') + '，角色=' + (b.role || 'worker') + '）';
    case 'member.rejoined': return who + ' 重新上线';
    case 'member.left': return who + ' 离开房间（' + (b.reason || 'left') + '）';
    case 'task.created': return who + ' 建任务 ' + (b.id || '') + '「' + (b.title || '') + '」，指派 ' + (b.assignee || '*') + (b.user_gate ? '，需用户审核' : '');
    case 'workflow.created': return who + ' 建流水线 ' + (b.id || '') + '：' + (b.goal || '') + '（' + ((b.stages || []).join(' → ') || '无阶段') + '），等用户批准';
    case 'user.decision': return '用户决定 ' + (b.decision || '') + ' ' + (b.task || b.workflow || '') + (b.quote ? '「' + b.quote + '」' : (b.note ? '（' + b.note + '）' : ''));
    case 'task.claimed': return who + ' 领取 ' + tid();
    case 'task.updated': return who + ' 更新进度 ' + tid() + '：' + (b.progress || b.note || '');
    case 'task.submitted': return who + ' 提交 ' + tid() + '：' + (b.summary || '') + '（产物 ' + (b.artifacts || []).join(', ') + '）';
    case 'task.accepted': return who + ' 验收通过 ' + tid() + (b.note ? '：' + b.note : '');
    case 'task.rejected': return who + ' 退回返工 ' + tid() + '：' + (b.reasons || []).join('；');
    case 'task.blocked': return who + ' 报告阻塞 ' + tid() + '：' + (b.reason || '');
    case 'task.unblocked': return who + ' 解除阻塞 ' + tid();
    case 'task.released': return who + ' 释放 ' + tid() + '：' + (b.reason || '');
    case 'task.cancelled': return who + ' 取消 ' + tid();
    case 'artifact.registered': return who + ' 登记产物 ' + (b.id || '') + '（' + (b.role || 'deliverable') + '，' + (b.path || '') + '，' + (b.bytes || 0) + 'B）';
    case 'artifact.verified': return who + ' 校验产物 ' + (b.id || '');
    case 'artifact.accepted': return who + ' 验收产物 ' + (b.id || '') + ' → ' + (b.final_path || '');
    case 'artifact.rejected': return who + ' 拒收产物 ' + (b.id || '');
    case 'artifact.quarantined': return who + ' 隔离产物 ' + (b.id || '');
    case 'input.ready': return taskLabel(state, { task: b.task }) + ' 输入齐备：' + (b.inputs || []).map((x) => x.name).join('、');
    case 'review.requested': return who + ' 请求评审 ' + (b.task || '') + ' ' + (b.artifact || '');
    case 'review.receipt': return who + ' 评审意见 ' + (b.task || '') + '：' + (b.verdict || '') + (b.comments ? ' ' + b.comments : '');
    case 'decision.recorded': return who + ' 记录决策 ' + (b.topic || '') + '：' + (b.decision || '');
    case 'room.closing': return who + ' 发起关房确认（成员 ' + (b.members || []).join(', ') + '，确认截止 ' + clock(b.ack_deadline) + '）';
    case 'member.ack': return who + ' 确认收到' + (b.closing_seq ? '并同意关房（closing=' + b.closing_seq + '）' : '（upto #' + (b.ack_upto === undefined ? '?' : b.ack_upto) + '）');
    case 'room.closed': return who + ' 关闭房间；REPORT.md sha256=' + (b.report_sha256 || '') + (b.forced ? '（强制）' : '');
    case 'room.reopened': return who + ' 重新打开房间';
    case 'spawn.requested': return who + ' 请求拉起 ' + (b.member || '') + '（' + (b.harness || '') + '）';
    case 'spawn.started': return '已拉起 ' + (b.member || '') + ' pid=' + (b.pid === undefined ? '?' : b.pid);
    case 'spawn.failed': return '拉起失败 ' + (b.member || '') + '：' + (b.reason || '');
    case 'worker.exit': return (b.member || '') + ' 工作进程退出 code=' + (b.exit_code === undefined ? '?' : b.exit_code);
    default: return ev.kind + ' ' + JSON.stringify(b).slice(0, 200);
  }
}

const PHASE_LABEL = { plan_hold: '等计划批准', paused: '已暂停', waiting_upstream: '等上游', ready: '可领取', running: '进行中', rework: '返工', awaiting_user: '等用户审核', awaiting_accept: '待host验收', done: '已验收' };

export function stagePhase(state, task) {
  const wf = task.workflow ? state.workflows[task.workflow] : null;
  if (task.status === 'accepted') return 'done';
  if (task.status === 'submitted') return task.user_gate && !(task.user_approval && task.user_approval.submit_seq === task.submit_seq) ? 'awaiting_user' : 'awaiting_accept';
  if (task.status === 'rework') return 'rework';
  if (task.status === 'claimed' || task.status === 'blocked') return 'running';
  if (wf && !wf.approved_seq) return 'plan_hold';
  if (wf && wf.paused) return 'paused';
  const depsOk = (task.depends_on || []).every((d) => state.tasks[d] && state.tasks[d].status === 'accepted');
  return depsOk && task.inputs_ready ? 'ready' : 'waiting_upstream';
}

// 对话记录：消息全文 + 流程事件一句话，按日志顺序；每个成员的副本以该成员为视角，内容是整间房的记录。
export function renderTranscript(events, opts) {
  const o = opts || {};
  const state = reduce(events);
  const room = state.room.id || '';
  const viewer = o.member || state.room.host || '';
  const vm = state.members[viewer] || {};
  const L = [];
  L.push('# 对话记录 · ' + room);
  L.push('');
  L.push('- 视角成员: ' + viewer + (Object.keys(vm).length ? '（' + vm.harness + ' / ' + vm.role + '）' : ''));
  L.push('- 房间状态: ' + state.room.state + ' · host: ' + (state.room.host || '') + ' · 最后序号: ' + state.last_seq);
  L.push('- 导出时间: ' + nowIso());
  if (o.log_sha256) L.push('- 日志末哈希: ' + o.log_sha256);
  L.push('');
  L.push('## 成员');
  L.push('');
  L.push('| 成员 | harness | 角色 | 在线 |');
  L.push('|---|---|---|---|');
  for (const m of Object.values(state.members)) L.push('| ' + m.id + ' | ' + m.harness + ' | ' + m.role + ' | ' + (m.active ? '是' : '否') + ' |');
  L.push('');
  L.push('## 对话与流程（按时间顺序）');
  let prevBullet = false;
  for (const ev of events) {
    const b = ev.body || {};
    if (ev.kind === 'message.posted') {
      L.push('');
      L.push('### #' + ev.seq + ' ' + clock(ev.ts) + ' ' + ev.from + ' → ' + (ev.to || []).join(', ') + (b.intent && b.intent !== 'note' ? '〔' + b.intent + '〕' : ''));
      L.push('');
      L.push(String(b.text || ''));
      if (b.artifact_id) L.push('');
      if (b.artifact_id) L.push('产物: ' + b.artifact_id);
      if (b.report_path) L.push('报告: ' + b.report_path);
      prevBullet = false;
    } else {
      if (!prevBullet) L.push('');
      L.push('- #' + ev.seq + ' ' + clock(ev.ts) + ' ' + describeEvent(ev, state));
      prevBullet = true;
    }
  }
  L.push('');
  L.push('## 阶段状态');
  L.push('');
  const wfs = Object.values(state.workflows);
  if (!wfs.length) L.push('（本房间没有流水线）');
  for (const wf of wfs) {
    L.push('');
    L.push('### ' + wf.id + ' · ' + (wf.approved_seq ? (wf.paused ? '已暂停' : '进行中') : '计划待用户批准') + ' · ' + wf.goal);
    L.push('');
    L.push('| 阶段 | 标题 | 指派 | 状态 |');
    L.push('|---|---|---|---|');
    for (const sid of wf.stages) {
      const t = state.tasks[sid];
      if (!t) continue;
      L.push('| ' + t.id + ' | ' + String(t.title).split('|').join('/') + ' | ' + t.assignee + ' | ' + (PHASE_LABEL[stagePhase(state, t)] || t.status) + (t.attempts ? ' 返工' + t.attempts : '') + ' |');
    }
  }
  L.push('');
  L.push('## 已验收交付物');
  L.push('');
  const accepted = Object.values(state.artifacts).filter((a) => a.status === 'accepted' && a.role === 'deliverable');
  if (!accepted.length) L.push('（无）');
  else {
    L.push('| 产物 | 任务 | 文件 | sha256 | 终稿 |');
    L.push('|---|---|---|---|---|');
    for (const a of accepted) L.push('| ' + a.id + ' | ' + a.task + ' | ' + path.basename(a.path) + ' | ' + a.sha256 + ' | ' + (a.final_path || '') + ' |');
  }
  L.push('');
  if (state.user_decisions.length) {
    L.push('## 用户决定');
    L.push('');
    for (const d of state.user_decisions) L.push('- #' + d.seq + ' ' + clock(d.ts) + ' ' + d.decision + ' ' + (d.task || d.workflow || '') + ' ' + (d.quote ? '「' + d.quote + '」' : d.note));
    L.push('');
  }
  return L.join('\n') + '\n';
}

export function transcriptOf(room, opts) {
  assertRoomId(room);
  if (!fs.existsSync(roomDir(room))) fail('E_ROOM_NOT_FOUND', '房间不存在: ' + room, '先运行hroom list');
  const events = readEventsTolerant(room);
  return renderTranscript(events, opts);
}

function writeFileIfChanged(dest, buf) {
  ensureDir(path.dirname(dest));
  if (fs.existsSync(dest)) {
    try { if (Buffer.compare(fs.readFileSync(dest), buf) === 0) return false; } catch (_) {}
  }
  const tmp = dest + '.tmp-' + process.pid + '-' + rand(4);
  fs.writeFileSync(tmp, buf);
  try {
    fs.renameSync(tmp, dest);
  } catch (e) {
    try { fs.rmSync(dest, { force: true }); } catch (_) {}
    fs.renameSync(tmp, dest);
  }
  return true;
}

function sanitizeSeg(s, fallback) {
  let n = String(s || fallback || '_').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/-+/g, '-').replace(/^[.-]+/, '');
  if (!n) n = '_';
  if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\..*)?$/i.test(n)) n = '_' + n;
  return n;
}

// 同名同内容视为已交付；同名不同内容保留两份，后到的记为 <名>.r<N>.<扩展名>，不覆盖用户已看过的版本。
function placeDeliverable(stageDir, base, sha, src) {
  ensureDir(stageDir);
  const ext = path.extname(base);
  const stem = base.slice(0, base.length - ext.length);
  let candidate = path.join(stageDir, base);
  for (let i = 1; i < 1000; i++) {
    if (!fs.existsSync(candidate)) {
      writeFileIfChanged(candidate, fs.readFileSync(src));
      return candidate;
    }
    try { if (sha256File(candidate) === sha) return candidate; } catch (_) {}
    candidate = path.join(stageDir, stem + '.r' + (i + 1) + ext);
  }
  fail('E_NAME_EXHAUSTED', '同名交付文件过多: ' + base);
}

function exportRoomUnlocked(room) {
  const dir = roomDir(room);
  const events = readEventsTolerant(room);
  const state = reduce(events);
  if (!state.room.id) fail('E_ROOM_NOT_FOUND', '房间没有room.created事件: ' + room, '检查log.jsonl');
  const logAbs = roomFile(room, 'log.jsonl');
  const logBuf = fs.existsSync(logAbs) ? fs.readFileSync(logAbs) : Buffer.alloc(0);
  const logSha = events.length ? events[events.length - 1].hash : null;
  const at = nowIso();
  const out = { ok: true, room, at, last_seq: state.last_seq, records: [], deliverables: { root: null, files: [], skipped: [] } };
  const seen = new Set();
  for (const m of Object.values(state.members)) {
    const rdir = resolveRecordsDir(m.id, m.harness);
    if (!rdir) continue;
    const key = path.resolve(rdir).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const dest = path.join(rdir, room);
    const files = ['transcript.md', 'log.jsonl'];
    writeFileIfChanged(path.join(dest, 'transcript.md'), Buffer.from(renderTranscript(events, { member: m.id, log_sha256: logSha }), 'utf8'));
    writeFileIfChanged(path.join(dest, 'log.jsonl'), logBuf);
    if (state.room.state === 'closed') {
      const rp = roomFile(room, 'REPORT.md');
      if (fs.existsSync(rp)) {
        writeFileIfChanged(path.join(dest, 'REPORT.md'), fs.readFileSync(rp));
        files.push('REPORT.md');
      }
    }
    out.records.push({ member: m.id, harness: m.harness, dir: dest, files });
  }
  const root = resolveDeliverablesRoot();
  if (root) {
    const droot = path.join(root, room);
    const files = [];
    const arts = Object.values(state.artifacts).filter((a) => a.status === 'accepted' && a.role === 'deliverable' && a.final_path).sort((a, b) => a.seq - b.seq);
    for (const a of arts) {
      const src = roomFile(room, a.final_path);
      if (!fs.existsSync(src)) { out.deliverables.skipped.push({ artifact: a.id, reason: 'E_FILE_NOT_FOUND' }); continue; }
      let sha;
      try { sha = sha256File(src); } catch (e) { out.deliverables.skipped.push({ artifact: a.id, reason: e.code || e.message }); continue; }
      if (sha !== a.sha256) { out.deliverables.skipped.push({ artifact: a.id, reason: 'E_HASH_MISMATCH' }); continue; }
      const t = state.tasks[a.task] || {};
      const stageDir = path.join(droot, sanitizeSeg(t.workflow || '_loose'), sanitizeSeg(a.task));
      const relStage = path.relative(droot, stageDir);
      if (!relStage || relStage.startsWith('..') || path.isAbsolute(relStage)) fail('E_CONFIG', '交付物落点越出交付目录: ' + stageDir);
      const dst = placeDeliverable(stageDir, path.basename(a.path), sha, src);
      files.push({ path: path.relative(root, dst).split(path.sep).join('/'), sha256: sha, bytes: fs.statSync(dst).size, workflow: t.workflow || null, task: a.task, title: t.title || '', artifact: a.id, accepted_seq: a.seq });
    }
    if (state.room.state === 'closed' && state.room.report && state.room.report.path) {
      const rp = roomFile(room, state.room.report.path);
      if (fs.existsSync(rp)) {
        const dst = path.join(droot, 'REPORT.md');
        writeFileIfChanged(dst, fs.readFileSync(rp));
        files.push({ path: path.relative(root, dst).split(path.sep).join('/'), sha256: state.room.report.sha256, bytes: fs.statSync(dst).size, workflow: null, task: null, title: '关房总结报告', artifact: null, accepted_seq: null });
      }
    }
    ensureDir(droot);
    writeJsonAtomic(path.join(droot, '_manifest.json'), { room, generated_at: at, last_seq: state.last_seq, files, skipped: out.deliverables.skipped });
    out.deliverables = { root: droot, files, skipped: out.deliverables.skipped };
  }
  if (out.records.length || out.deliverables.root) {
    writeJsonAtomic(roomFile(room, 'exports.json'), { room, last_export_at: at, last_seq: state.last_seq, records: out.records.map((r) => ({ member: r.member, harness: r.harness, dir: r.dir })), deliverables: out.deliverables.root, deliverable_files: out.deliverables.files.length, skipped: out.deliverables.skipped, error: null });
  } else {
    out.skipped = true;
  }
  return out;
}

export function exportStatus(room) {
  assertRoomId(room);
  return readJson(roomFile(room, 'exports.json'), null);
}

// 导出互斥：多个进程（两个MCP服务、CLI、监视页）可能同时导出，内容相同则不重写。
export async function exportRoom(room) {
  assertRoomId(room);
  if (!fs.existsSync(roomDir(room))) fail('E_ROOM_NOT_FOUND', '房间不存在: ' + room, '先运行hroom list');
  const lock = path.join(roomDir(room), 'locks', 'export.lock');
  await acquireLock(lock, 3000, 30000);
  try {
    return exportRoomUnlocked(room);
  } finally {
    releaseLock(lock);
  }
}

export async function exportAll() {
  const results = [];
  for (const r of listRooms()) {
    try { results.push(await exportRoom(r.room)); } catch (e) { results.push({ ok: false, room: r.room, code: e.code || 'E_INTERNAL', message: e.message }); }
  }
  return { ok: results.every((r) => r.ok), home: homeDir(), results };
}

function logExportError(room, e) {
  try {
    const p = path.join(homeDir(), 'export-errors.log');
    let text = '';
    try { text = fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : ''; } catch (_) {}
    const lines = text.split('\n').filter(Boolean).slice(-199);
    lines.push(nowIso() + ' ' + room + ' [' + (e && e.code ? e.code : 'E_INTERNAL') + '] ' + String(e && e.message ? e.message : e));
    ensureDir(homeDir());
    fs.writeFileSync(p, lines.join('\n') + '\n', 'utf8');
  } catch (_) {}
}

// 写日志后的钩子：日志已落盘，这里只做派生副本；失败只记到<home>/export-errors.log，绝不回滚或打断主操作。
export async function autoExport(room) {
  try {
    if (!exportTargetsConfigured()) return null;
    return await exportRoom(room);
  } catch (e) {
    logExportError(room, e);
    return { ok: false, room, code: (e && e.code) || 'E_INTERNAL', message: String(e && e.message ? e.message : e) };
  }
}

// 监视页进程的巡检：按room.json缓存的序号发现变化就导出；首轮把已有房间补齐。
export async function exportSweep(seen) {
  if (!exportTargetsConfigured()) return;
  const known = seen || new Map();
  for (const r of listRooms()) {
    const mark = String(r.last_seq) + ':' + String(r.updated_at || '');
    if (known.get(r.room) === mark) continue;
    known.set(r.room, mark);
    await autoExport(r.room);
  }
}
