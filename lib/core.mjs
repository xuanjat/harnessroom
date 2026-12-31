import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';

export const VERSION = '1.6.0-dev.9';
// 事件日志是唯一真相：workflow/user.decision 只追加，不改写旧事件。
export const PROTOCOL = 1;
// 数据根默认值按宿主OS：Windows沿用 I:\Harnessroom，其他系统用 <home>/.harnessroom；HROOM_HOME 永远优先。
export const DEFAULT_HOME = process.platform === 'win32' ? 'I:\\Harnessroom' : path.join(os.homedir(), '.harnessroom');

export class HroomError extends Error {
  constructor(code, message, hint, detail) {
    super(message);
    this.name = 'HroomError';
    this.code = code;
    this.hint = hint || '';
    this.detail = detail || null;
  }
  toJSON() {
    return { ok: false, code: this.code, message: this.message, hint: this.hint, detail: this.detail };
  }
}

export function fail(code, message, hint, detail) {
  throw new HroomError(code, message, hint, detail);
}

export function isHroomError(e) {
  return e && e.name === 'HroomError';
}

export function homeDir() {
  const v = process.env.HROOM_HOME;
  return v && v.trim() ? path.resolve(v) : DEFAULT_HOME;
}

export function roomsDir() {
  return path.join(homeDir(), 'rooms');
}

export function roomDir(room) {
  assertRoomId(room);
  return path.join(roomsDir(), room);
}

export function roomFile(room, name) {
  const p = path.resolve(roomDir(room), name);
  if (!within(roomDir(room), p)) fail('E_PATH_ESCAPE', '路径越出房间目录', '只允许房间内相对路径');
  return p;
}

export function nowIso(d) {
  const x = d || new Date();
  const pad = (n, w) => String(n).padStart(w || 2, '0');
  const off = -x.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const oh = pad(Math.floor(Math.abs(off) / 60));
  const om = pad(Math.abs(off) % 60);
  return x.getFullYear() + '-' + pad(x.getMonth() + 1) + '-' + pad(x.getDate()) + 'T' + pad(x.getHours()) + ':' + pad(x.getMinutes()) + ':' + pad(x.getSeconds()) + '.' + pad(x.getMilliseconds(), 3) + sign + oh + ':' + om;
}

export function stamp(d) {
  const x = d || new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return String(x.getFullYear()) + pad(x.getMonth() + 1) + pad(x.getDate()) + '-' + pad(x.getHours()) + pad(x.getMinutes()) + pad(x.getSeconds());
}

export function rand(n) {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  const bytes = crypto.randomBytes(n || 4);
  for (let i = 0; i < bytes.length; i++) out += chars[bytes[i] % chars.length];
  return out;
}

export function sha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

export function sha256Tag(data) {
  return 'sha256:' + sha256(data);
}

export function sha256File(p) {
  const st = fs.statSync(p);
  if (st.size > 64 * 1024 * 1024) fail('E_FILE_TOO_LARGE', '文件超过64MB', '大文件请拆分或走外部存储');
  return sha256(fs.readFileSync(p));
}

export function canonical(v) {
  if (v === null) return 'null';
  const t = typeof v;
  if (t === 'number' || t === 'boolean' || t === 'string') return JSON.stringify(v);
  if (t === 'undefined') return 'null';
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  const keys = Object.keys(v).filter((k) => v[k] !== undefined).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
}

export function eventHash(ev) {
  const copy = Object.assign({}, ev);
  delete copy.hash;
  return 'sha256:' + sha256(Buffer.from(canonical(copy), 'utf8'));
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function writeJsonAtomic(p, obj) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = p + '.tmp-' + process.pid + '-' + rand(4);
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  try {
    fs.renameSync(tmp, p);
  } catch (e) {
    try { fs.rmSync(p, { force: true }); } catch (_) {}
    fs.renameSync(tmp, p);
  }
}

export function readJson(p, def) {
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return def === undefined ? null : def;
    if (e instanceof SyntaxError) fail('E_JSON_PARSE', 'JSON解析失败: ' + p, '检查文件是否被手工改坏');
    throw e;
  }
}

export async function acquireLock(lockPath, timeoutMs, staleMs) {
  const timeout = timeoutMs || 5000;
  const stale = staleMs || 30000;
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const start = Date.now();
  while (true) {
    try {
      const fd = fs.openSync(lockPath, 'wx');
      fs.writeSync(fd, String(process.pid) + '\n');
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      return;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try {
        const st = fs.statSync(lockPath);
        if (Date.now() - st.mtimeMs > stale) {
          fs.unlinkSync(lockPath);
          continue;
        }
      } catch (_) {}
      if (Date.now() - start > timeout) {
        fail('E_LOCK_TIMEOUT', '等待房间日志锁超时', '稍后重试；若确认无进程写入，可删除locks/log.lock');
      }
      await sleep(15);
    }
  }
}

export function releaseLock(lockPath) {
  try { fs.unlinkSync(lockPath); } catch (_) {}
}

export function assertRoomId(v) {
  if (!/^[0-9]{8}-[0-9]{6}-[a-z0-9][a-z0-9-]{0,39}$/.test(String(v || ''))) {
    fail('E_ROOM_ID', '房间ID格式不合法: ' + v, '示例: 20261212-113000-demo');
  }
  return v;
}

export function assertMember(v) {
  if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(String(v || ''))) {
    fail('E_MEMBER', '成员ID格式不合法: ' + v, '只允许小写字母、数字、短横线，1到32位');
  }
  return v;
}

export function assertTaskId(v) {
  if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,31}$/.test(String(v || ''))) {
    fail('E_TASK_ID', '任务ID格式不合法: ' + v, '只允许字母、数字、短横线，1到32位');
  }
  return v;
}

export function assertSlug(v) {
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(String(v || ''))) {
    fail('E_SLUG', 'slug格式不合法: ' + v, '只允许小写字母、数字、短横线，1到40位');
  }
  return v;
}

export function assertSafeRel(rel, label) {
  const name = label || '路径';
  if (typeof rel !== 'string' || !rel.trim()) fail('E_PATH', name + '为空');
  if (rel.includes('\u0000')) fail('E_PATH', name + '含控制字符');
  if (path.isAbsolute(rel)) fail('E_PATH_ABSOLUTE', name + '不能是绝对路径: ' + rel);
  if (/^[A-Za-z]:/.test(rel)) fail('E_PATH_DRIVE', name + '不能带盘符: ' + rel);
  if (rel.startsWith('\\\\') || rel.startsWith('//')) fail('E_PATH_UNC', name + '不能是UNC路径: ' + rel);
  const parts = rel.split(/[\\/]+/);
  if (parts.some((p) => p === '..')) fail('E_PATH_TRAVERSAL', name + '含..: ' + rel);
  if (parts.some((p) => p === '')) fail('E_PATH', name + '含空段: ' + rel);
  const last = parts[parts.length - 1];
  if (/[. ]$/.test(last)) fail('E_PATH_TRAILING', name + '结尾不能是点或空格: ' + rel);
  if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\..*)?$/i.test(last)) fail('E_PATH_RESERVED', name + '是Windows保留名: ' + rel);
  return rel;
}

export function within(root, p) {
  const a = path.resolve(root);
  const b = path.resolve(p);
  const rel = path.relative(a, b);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function ensureDir(p) {
  fs.mkdirSync(p, { recursive: true });
  return p;
}

export function unlinkQuiet(p) {
  try { fs.unlinkSync(p); } catch (_) {}
}

export function readEvents(room) {
  const p = roomFile(room, 'log.jsonl');
  if (!fs.existsSync(p)) return [];
  const text = fs.readFileSync(p, 'utf8');
  const lines = text.split(/\r?\n/).filter((x) => x.trim().length > 0);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    try {
      out.push(JSON.parse(lines[i]));
    } catch (e) {
      fail('E_LOG_PARSE', 'log.jsonl第' + (i + 1) + '行不是合法JSON', '运行hroom repair或从备份恢复', { line: i + 1 });
    }
  }
  return out;
}

export function verifyChain(events) {
  const errors = [];
  let prev = null;
  let last = 0;
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    if (ev.seq !== i + 1) errors.push({ seq: ev.seq, code: 'SEQ_GAP', expect: i + 1 });
    if (ev.prev !== prev) errors.push({ seq: ev.seq, code: 'PREV_MISMATCH', expect: prev, got: ev.prev });
    const h = eventHash(ev);
    if (h !== ev.hash) errors.push({ seq: ev.seq, code: 'HASH_MISMATCH', expect: h, got: ev.hash });
    prev = ev.hash;
    last = ev.seq;
  }
  return { ok: errors.length === 0, count: events.length, last_seq: last, last_hash: prev, errors };
}

// 只读派生路径用（导出副本、监视页）：末行可能是别的进程正在追加的半行，只读到最后一个换行为止；其余行仍须合法。
export function readEventsTolerant(room) {
  const p = roomFile(room, 'log.jsonl');
  if (!fs.existsSync(p)) return [];
  const text = fs.readFileSync(p, 'utf8');
  const complete = text.endsWith('\n') ? text : text.slice(0, text.lastIndexOf('\n') + 1);
  const lines = complete.split(/\r?\n/).filter((x) => x.trim().length > 0);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    try {
      out.push(JSON.parse(lines[i]));
    } catch (e) {
      fail('E_LOG_PARSE', 'log.jsonl第' + (i + 1) + '行不是合法JSON', '运行hroom repair或从备份恢复', { line: i + 1 });
    }
  }
  return out;
}

// 写日志后的派生钩子：导出记录副本等只读派生工作挂在这里。日志锁释放后才执行，钩子异常不影响已落盘的日志。
let postAppendHook = null;

export function setPostAppend(fn) {
  postAppendHook = typeof fn === 'function' ? fn : null;
  return postAppendHook;
}

export async function appendEvents(room, drafts, opts) {
  assertRoomId(room);
  const dir = roomDir(room);
  ensureDir(path.join(dir, 'locks'));
  const lock = path.join(dir, 'locks', 'log.lock');
  let out;
  await acquireLock(lock);
  try {
    const events = readEvents(room);
    const state = reduce(events);
    if (opts && typeof opts.guard === 'function') await opts.guard(state, events);
    const list = typeof drafts === 'function' ? await drafts(state, events) : drafts;
    let last = events.length ? events[events.length - 1] : null;
    out = [];
    for (const d of list) {
      const seq = (last ? last.seq : 0) + 1;
      const ev = {
        v: PROTOCOL,
        seq,
        mid: stamp().replace('-', 'T') + '-' + (d.from || 'system') + '-' + seq,
        ts: nowIso(),
        room,
        from: d.from || 'system',
        to: d.to || ['*'],
        kind: d.kind,
        body: d.body || {},
        prev: last ? last.hash : null,
      };
      ev.hash = eventHash(ev);
      out.push(ev);
      last = ev;
    }
    const log = path.join(dir, 'log.jsonl');
    const fd = fs.openSync(log, 'a');
    try {
      fs.writeSync(fd, out.map((e) => JSON.stringify(e)).join('\n') + '\n');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    refreshRoomCache(room, events.concat(out));
  } finally {
    releaseLock(lock);
  }
  if (postAppendHook && out && out.length) {
    try { await postAppendHook(room, out); } catch (_) {}
  }
  return out;
}

export function refreshRoomCache(room, events) {
  const st = reduce(events || readEvents(room));
  const cache = {
    v: PROTOCOL,
    room,
    state: st.room.state,
    host: st.room.host,
    slug: st.room.slug,
    last_seq: st.last_seq,
    updated_at: nowIso(),
    members: Object.keys(st.members),
    tasks: Object.keys(st.tasks),
  };
  writeJsonAtomic(path.join(roomDir(room), 'room.json'), cache);
}

export function readState(room) {
  const events = readEvents(room);
  return { events, state: reduce(events) };
}

export function listRooms() {
  const root = roomsDir();
  if (!fs.existsSync(root)) return [];
  const out = [];
  for (const name of fs.readdirSync(root)) {
    const d = path.join(root, name);
    if (!fs.statSync(d).isDirectory()) continue;
    try {
      const cache = readJson(path.join(d, 'room.json'), null);
      if (cache) {
        out.push(cache);
      } else {
        const events = readEvents(name);
        const st = reduce(events);
        out.push({ room: name, state: st.room.state, host: st.room.host, slug: st.room.slug, last_seq: st.last_seq, updated_at: st.room.created_at });
      }
    } catch (_) {}
  }
  out.sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')));
  return out;
}

export function reduce(events) {
  const st = {
    last_seq: 0,
    room: { id: null, state: 'open', host: null, slug: null, created_at: null, brief: null, closing_seq: null, closing: null, closed_at: null, report: null },
    members: {},
    tasks: {},
    artifacts: {},
    reviews: {},
    decisions: [],
    messages: [],
    spawns: {},
    acks: {},
    ack_upto: {},
    workflows: {},
    user_decisions: [],
  };
  for (const ev of events) {
    st.last_seq = ev.seq;
    const b = ev.body || {};
    switch (ev.kind) {
      case 'room.created':
        st.room.id = ev.room;
        st.room.host = b.host || null;
        st.room.slug = b.slug || null;
        st.room.created_at = ev.ts;
        st.room.state = 'open';
        break;
      case 'brief.posted':
      case 'brief.revised':
        st.room.brief = { path: b.path, sha256: b.sha256, bytes: b.bytes, seq: ev.seq };
        break;
      case 'member.joined':
        st.members[ev.from] = {
          id: ev.from,
          harness: b.harness || 'unknown',
          role: b.role || 'worker',
          session_id: b.session_id || null,
          cwd: b.cwd || null,
          pid: b.pid || null,
          spawn_id: b.spawn_id || null,
          task: b.task || null,
          active: true,
          joined_seq: ev.seq,
          left_reason: null,
          last_seen_seq: ev.seq,
        };
        break;
      case 'member.rejoined':
        if (st.members[ev.from]) {
          st.members[ev.from].active = true;
          st.members[ev.from].pid = b.pid || st.members[ev.from].pid;
          st.members[ev.from].left_reason = null;
          st.members[ev.from].last_seen_seq = ev.seq;
        }
        break;
      case 'member.left':
        if (st.members[ev.from]) {
          st.members[ev.from].active = false;
          st.members[ev.from].left_reason = b.reason || 'left';
        }
        break;
      case 'task.created':
        st.tasks[b.id] = {
          id: b.id,
          title: b.title || b.id,
          desc: b.desc || '',
          owner: null,
          status: 'proposed',
          depends_on: [...(b.depends_on || [])],
          acceptance: b.acceptance || '',
          required_artifacts: [...(b.required_artifacts || [])],
          required_inputs: [...(b.required_inputs || [])],
          inputs_ready: (b.required_inputs || []).length === 0,
          inputs: [],
          artifacts: [],
          attempts: 0,
          created_seq: ev.seq,
          lease_until: null,
          submit_seq: null,
          accepted_seq: null,
          accepted_artifacts: [],
          reasons: [],
          assignee: b.assignee || '*',
          user_gate: b.user_gate === undefined ? false : !!b.user_gate,
          workflow: b.workflow || null,
          user_approval: null,
        };
        break;
      case 'workflow.created':
        st.workflows[b.id] = {
          id: b.id,
          goal: b.goal || '',
          stages: [...(b.stages || [])],
          created_seq: ev.seq,
          created_by: ev.from,
          approved_seq: null,
          paused: false,
        };
        break;
      case 'user.decision':
        st.user_decisions.push({ seq: ev.seq, ts: ev.ts, user: b.user || 'user', decision: b.decision, task: b.task || null, workflow: b.workflow || null, note: b.note || '', quote: b.quote || '', submit_seq: b.submit_seq === undefined ? null : b.submit_seq });
        if (b.workflow && st.workflows[b.workflow]) {
          const wf = st.workflows[b.workflow];
          if (b.decision === 'approve') wf.approved_seq = ev.seq;
          if (b.decision === 'pause') { wf.paused = true; wf.paused_seq = ev.seq; }
          if (b.decision === 'resume') { wf.paused = false; wf.resumed_seq = ev.seq; }
        }
        if (b.task && st.tasks[b.task]) {
          const t = st.tasks[b.task];
          t.last_decision = { seq: ev.seq, decision: b.decision, submit_seq: b.submit_seq === undefined ? null : b.submit_seq };
          if (b.decision === 'approve') t.user_approval = { seq: ev.seq, submit_seq: b.submit_seq === undefined ? null : b.submit_seq, note: b.note || '' };
          if (b.decision === 'reject' || b.decision === 'revise') {
            t.status = 'rework';
            t.attempts += 1;
            t.reasons = [b.note || b.decision];
            t.owner = null;
            t.user_approval = null;
          }
        }
        break;
      case 'task.claimed':
        if (st.tasks[b.id]) {
          st.tasks[b.id].status = 'claimed';
          st.tasks[b.id].owner = ev.from;
          st.tasks[b.id].lease_until = b.lease_until || null;
          st.tasks[b.id].claim_seq = ev.seq;
        }
        break;
      case 'task.updated':
        if (st.tasks[b.id]) {
          st.tasks[b.id].progress = b.progress || b.note || '';
          st.tasks[b.id].lease_until = b.lease_until || st.tasks[b.id].lease_until;
        }
        break;
      case 'task.submitted':
        if (st.tasks[b.id]) {
          st.tasks[b.id].status = 'submitted';
          st.tasks[b.id].submit_seq = b.submit_seq || ev.seq;
          st.tasks[b.id].artifacts = [...(b.artifacts || [])];
          st.tasks[b.id].summary = b.summary || '';
          st.tasks[b.id].user_approval = null;
        }
        break;
      case 'task.accepted':
        if (st.tasks[b.id]) {
          st.tasks[b.id].status = 'accepted';
          st.tasks[b.id].accepted_seq = ev.seq;
          st.tasks[b.id].accepted_by = ev.from;
          st.tasks[b.id].submit_seq = b.submit_seq || st.tasks[b.id].submit_seq;
          st.tasks[b.id].accepted_artifacts = [...(b.artifacts || [])];
        }
        break;
      case 'task.rejected':
        if (st.tasks[b.id]) {
          st.tasks[b.id].status = 'rework';
          st.tasks[b.id].attempts += 1;
          st.tasks[b.id].reasons = [...(b.reasons || [])];
          st.tasks[b.id].owner = null;
          st.tasks[b.id].user_approval = null;
        }
        break;
      case 'task.blocked':
        if (st.tasks[b.id]) {
          st.tasks[b.id].status = 'blocked';
          st.tasks[b.id].blocked_reason = b.reason || '';
        }
        break;
      case 'task.unblocked':
        if (st.tasks[b.id]) {
          st.tasks[b.id].status = 'claimed';
          st.tasks[b.id].blocked_reason = null;
        }
        break;
      case 'task.released':
        if (st.tasks[b.id]) {
          st.tasks[b.id].status = 'proposed';
          st.tasks[b.id].owner = null;
          st.tasks[b.id].release_reason = b.reason || 'released';
        }
        break;
      case 'task.cancelled':
        if (st.tasks[b.id]) st.tasks[b.id].status = 'cancelled';
        break;
      case 'artifact.registered':
        st.artifacts[b.id] = {
          id: b.id,
          task: b.task,
          path: b.path,
          sha256: b.sha256,
          bytes: b.bytes,
          role: b.role || 'deliverable',
          input_name: b.input_name || null,
          original_name: b.original_name || null,
          member: ev.from,
          status: 'registered',
          seq: ev.seq,
          supersedes: b.supersedes || null,
          final_path: null,
        };
        if (st.tasks[b.task]) st.tasks[b.task].artifacts.push(b.id);
        break;
      case 'artifact.verified':
        if (st.artifacts[b.id]) st.artifacts[b.id].status = 'verified';
        break;
      case 'artifact.accepted':
        if (st.artifacts[b.id]) {
          st.artifacts[b.id].status = 'accepted';
          st.artifacts[b.id].final_path = b.final_path || null;
        }
        break;
      case 'artifact.rejected':
        if (st.artifacts[b.id]) st.artifacts[b.id].status = 'rejected';
        break;
      case 'artifact.quarantined':
        if (st.artifacts[b.id]) st.artifacts[b.id].status = 'quarantined';
        break;
      case 'input.ready':
        if (st.tasks[b.task]) {
          st.tasks[b.task].inputs_ready = true;
          st.tasks[b.task].inputs = (b.inputs || []).map((x) => ({ ...x }));
        }
        break;
      case 'review.requested':
        st.reviews[b.id || (b.task + ':' + b.artifact)] = { task: b.task, artifact: b.artifact, reviewer: b.reviewer, status: 'requested', seq: ev.seq };
        break;
      case 'review.receipt':
        st.reviews[b.id || (b.task + ':' + b.artifact)] = { task: b.task, artifact: b.artifact, reviewer: ev.from, verdict: b.verdict, comments: b.comments || '', status: 'done', seq: ev.seq };
        break;
      case 'message.posted':
        st.messages.push({ seq: ev.seq, from: ev.from, to: ev.to, text: b.text || '', intent: b.intent || 'note', artifact_id: b.artifact_id || null, reply_to: b.reply_to || null, report_path: b.report_path || null, ts: ev.ts });
        break;
      case 'decision.recorded':
        st.decisions.push({ seq: ev.seq, topic: b.topic, decision: b.decision, rationale: b.rationale || '', refs: [...(b.refs || [])] });
        break;
      case 'room.closing':
        st.room.state = 'closing';
        st.room.closing_seq = ev.seq;
        st.room.closing = { members: [...(b.members || [])], frozen_at: b.frozen_at, ack_deadline: b.ack_deadline };
        break;
      case 'member.ack':
        if (b.ack_upto) st.ack_upto[ev.from] = Math.max(st.ack_upto[ev.from] || 0, Number(b.ack_upto) || 0);
        if (b.closing_seq) {
          st.acks[ev.from] = { closing_seq: b.closing_seq, seq: ev.seq, ack_upto: b.ack_upto || null };
        }
        break;
      case 'room.closed':
        st.room.state = 'closed';
        st.room.closed_at = ev.ts;
        st.room.report = { path: b.report_path, sha256: b.report_sha256, forced: !!b.forced, unacked: [...(b.unacked || [])], closed_at: b.closed_at || ev.ts };
        break;
      case 'room.reopened':
        st.room.state = 'open';
        st.room.closing_seq = null;
        st.room.closing = null;
        break;
      case 'spawn.requested':
        st.spawns[b.spawn_id] = { spawn_id: b.spawn_id, member: b.member, harness: b.harness, task: b.task, status: 'requested', seq: ev.seq };
        break;
      case 'spawn.started':
        if (st.spawns[b.spawn_id]) {
          st.spawns[b.spawn_id].status = 'started';
          st.spawns[b.spawn_id].pid = b.pid || null;
        }
        break;
      case 'spawn.failed':
        if (st.spawns[b.spawn_id]) {
          st.spawns[b.spawn_id].status = 'failed';
          st.spawns[b.spawn_id].reason = b.reason || '';
        }
        break;
      case 'worker.exit':
        if (st.spawns[b.spawn_id]) {
          st.spawns[b.spawn_id].status = 'exited';
          st.spawns[b.spawn_id].exit_code = b.exit_code;
        }
        if (st.members[b.member]) {
          st.members[b.member].active = false;
          st.members[b.member].left_reason = b.reason || 'worker_exit';
        }
        break;
      default:
        break;
    }
  }
  return st;
}
