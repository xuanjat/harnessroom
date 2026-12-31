import fs from 'node:fs';
import path from 'node:path';
import {
  VERSION, PROTOCOL, HroomError, fail, homeDir, roomsDir, roomDir, roomFile,
  nowIso, stamp, rand, sha256, sha256Tag, sha256File, ensureDir, readState,
  appendEvents, readEvents, listRooms, within, assertRoomId, assertMember, assertTaskId,
 assertSlug, assertSafeRel, readJson, writeJsonAtomic, verifyChain, sleep,
  acquireLock, releaseLock, reduce, unlinkQuiet, setPostAppend,
} from './core.mjs';
import { autoExport } from './export.mjs';

// v0.8：每次写日志后自动导出记录与交付物副本；失败只记 home 目录下 export-errors.log，不影响主操作。
setPostAppend(autoExport);

const EXT = new Set(['md','txt','json','jsonl','csv','pdf','png','jpg','jpeg','svg','zip','py','js','ts','ps1','docx','xlsx','pptx']);

function bytesOf(s) { return Buffer.byteLength(String(s || ''), 'utf8'); }

function load(room) {
  assertRoomId(room);
  if (!fs.existsSync(roomDir(room))) fail('E_ROOM_NOT_FOUND', '房间不存在: ' + room, '先运行hroom list');
  const { events, state } = readState(room);
  if (!state.room.id) fail('E_ROOM_NOT_FOUND', '房间没有room.created事件: ' + room, '检查log.jsonl');
  return { events, state };
}

function requireOpen(st) {
  if (st.room.state === 'closed') fail('E_ROOM_CLOSED', '房间已关闭', 'host可运行hroom reopen');
  if (st.room.state === 'closing') fail('E_ROOM_CLOSING', '房间正在关房确认', '只允许report、ack和supervisor终态');
}

function requireHost(st, from) {
  if (!from) fail('E_NO_FROM', '缺少成员身份', '设置HROOM_MEMBER或传--from');
  if (st.room.host !== from) fail('E_NOT_HOST', '只有host可以执行该操作', 'host是' + st.room.host);
}

function requireMember(st, from) {
  if (!from) fail('E_NO_FROM', '缺少成员身份', '设置HROOM_MEMBER或传--from');
  const m = st.members[from];
  if (!m) fail('E_NOT_MEMBER', '成员未加入房间: ' + from, '先运行hroom join');
  if (!m.active) fail('E_MEMBER_INACTIVE', '成员已离线: ' + from, '重新join或换成员ID');
  return m;
}

function findTask(st, taskId) {
  const want = String(taskId || '').toLowerCase();
  if (!want) fail('E_TASK_ID', '缺少任务ID');
  const keys = Object.keys(st.tasks);
  const hit = keys.find((k) => k.toLowerCase() === want);
  if (!hit) fail('E_TASK_NOT_FOUND', '任务不存在: ' + taskId, '运行hroom board查看任务');
  return st.tasks[hit];
}

function taskStatus(st, taskId) { return findTask(st, taskId).status; }

function listOf(v) {
  if (v === undefined || v === null || v === '') return [];
  if (Array.isArray(v)) return v.map(String);
  return String(v).split(',').map((x) => x.trim()).filter(Boolean);
}

function sanitizeName(name, fallback) {
  let n = String(name || fallback || 'artifact.md').trim();
  n = n.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/-+/g, '-').replace(/^[.-]+|[.-]+$/g, '');
  if (!n) n = fallback || 'artifact.md';
  if (!n.includes('.')) n += '.md';
  const ext = n.split('.').pop().toLowerCase();
  if (!EXT.has(ext)) fail('E_EXT', '文件扩展名不在白名单: .' + ext, '允许: ' + Array.from(EXT).join(','));
  if (n.length > 100) n = n.slice(0, 92) + '.' + ext;
  return n;
}

function relOf(room, abs) {
  return path.relative(roomDir(room), abs).split(path.sep).join('/');
}

function uniqueDest(dir, name) {
  ensureDir(dir);
  let candidate = path.join(dir, name);
  if (!fs.existsSync(candidate)) return candidate;
  const ext = path.extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let i = 1; i < 1000; i++) {
    candidate = path.join(dir, stem + '-r' + i + ext);
    if (!fs.existsSync(candidate)) return candidate;
  }
  fail('E_NAME_EXHAUSTED', '同名文件过多: ' + name);
}

function presencePath(room, member) {
  return path.join(roomDir(room), 'presence', member + '.json');
}

function cursorPath(room, member) {
  return path.join(roomDir(room), 'cursors', member + '.json');
}

function loadCursor(room, member, state) {
  const c = readJson(cursorPath(room, member), { last_seq: 0, pending: null, recent: {} });
  const ack = state && state.ack_upto ? Number(state.ack_upto[member] || 0) : 0;
  c.last_seq = Math.max(Number(c.last_seq) || 0, ack);
  if (!c.recent || typeof c.recent !== 'object') c.recent = {};
  if (c.pending && Number(c.pending.ack_upto) > 0 && Number(c.pending.ack_upto) <= c.last_seq) c.pending = null;
  return c;
}

async function withCursorLock(room, member, fn) {
  const lock = path.join(roomDir(room), 'locks', 'cursor-' + member + '.lock');
  await acquireLock(lock, 5000, 30000);
  try { return await fn(); } finally { releaseLock(lock); }
}

function sameWaitFilters(a, b) {
  const sa = (a.kinds || []).slice().sort().join(',');
  const sb = (b.kinds || []).slice().sort().join(',');
  return sa === sb && !!a.toMe === !!b.toMe;
}

function nonceValue(opts) {
  const v = (opts && opts.nonce) || process.env.HROOM_NONCE;
  return v && String(v).trim() ? String(v).trim() : null;
}

function assertNonceFormat(v) {
  if (!/^[0-9a-fA-F]{32}$/.test(String(v || ''))) {
    fail('E_NONCE_FORMAT', 'HROOM_NONCE必须是128-bit十六进制（32位）', '由supervisor或会话代表生成，不要写进日志');
  }
  return String(v);
}

export function requireBoundNonce(room, member) {
  const p = readJson(presencePath(room, member), null);
  if (!p || !p.nonce_sha256) return;
  const nonce = nonceValue(null);
  if (!nonce) fail('E_NONCE_MISSING', '该成员已绑定nonce，缺少HROOM_NONCE', '从启动该代表的supervisor环境注入，勿在会话文本中传递');
  if (sha256(nonce) !== p.nonce_sha256) fail('E_NONCE_MISMATCH', 'HROOM_NONCE与成员绑定不符', '拒绝冒充；重新由同一supervisor启动');
}

function invitePath(room, member) {
  return roomFile(room, path.join('invites', member + '.json'));
}

function sourceRootFor(room, sourceRoot) {
  if (sourceRoot && String(sourceRoot).trim()) return path.resolve(String(sourceRoot));
  if (room) return roomDir(room);
  return null;
}

function assertSafeSourcePath(raw, label) {
  const v = String(raw || '');
  if (!v.trim()) fail('E_PATH', label + '为空');
  if (v.includes('\u0000')) fail('E_PATH_ESCAPE', label + '含空字节');
  if (/^[A-Za-z]:[^\\/]/.test(v)) fail('E_PATH_ESCAPE', label + '不能是盘符相对路径: ' + v);
  if (v.startsWith('\\\\') || v.startsWith('//')) fail('E_PATH_ESCAPE', label + '不接受UNC/设备路径: ' + v);
  const noDrive = v.replace(/^[A-Za-z]:/, '');
  if (noDrive.includes(':')) fail('E_PATH_ESCAPE', label + '不接受NTFS ADS路径: ' + v);
  if (/[<>"|?*]/.test(noDrive)) fail('E_PATH_ESCAPE', label + '含Windows非法字符: ' + v);
  for (const seg of v.split(/[\\/]+/)) {
    if (!seg || seg === '.' || seg === '..') continue;
    if (/[. ]$/.test(seg)) fail('E_PATH_ESCAPE', label + '路径段结尾不能是点或空格: ' + seg);
    if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\..*)?$/i.test(seg)) fail('E_PATH_ESCAPE', label + '含Windows保留名: ' + seg);
  }
  return v;
}

function assertSourceFile(file, root, label) {
  if (!root) fail('E_PATH_ESCAPE', label + '需要HROOM_SOURCE_ROOT或房间内路径', 'MCP不接受模型传入的source_root');
  const raw = assertSafeSourcePath(file, label);
  const rootAbs = path.resolve(String(root));
  if (/^\\\\/.test(rootAbs) || rootAbs.startsWith('//')) fail('E_PATH_ESCAPE', '源根不能是UNC路径: ' + rootAbs, '先映射为本地盘符');
  const abs = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(rootAbs, raw);
  if (!within(rootAbs, abs)) fail('E_PATH_ESCAPE', label + '越出允许的源根: ' + abs, '..、盘符跳转和UNC均被拒绝');
  if (!fs.existsSync(abs)) fail('E_FILE_NOT_FOUND', '文件不存在: ' + abs);
  let realRoot;
  try { realRoot = fs.realpathSync(rootAbs); } catch (_) { fail('E_PATH_ESCAPE', '源根不存在或不可解析: ' + rootAbs); }
  let real;
  try { real = fs.realpathSync(abs); } catch (_) { fail('E_PATH_ESCAPE', '无法解析真实路径: ' + abs); }
  if (!within(realRoot, real)) fail('E_PATH_ESCAPE', label + '越出允许的源根: ' + abs, 'symlink/junction或..均被拒绝');
  if (fs.lstatSync(abs).isSymbolicLink()) fail('E_PATH_ESCAPE', label + '不能是symlink/junction: ' + abs);
  if (!fs.statSync(real).isFile()) fail('E_NOT_FILE', '不是普通文件: ' + real);
  return real;
}

function readInputBuffer({ file, content, sourceRoot, room }) {
  if (content !== undefined && content !== null) {
    return { buf: Buffer.from(String(content), 'utf8'), originalName: null };
  }
  if (!file) fail('E_INPUT', '必须提供--file或--content');
  const root = sourceRootFor(room, sourceRoot);
  const real = assertSourceFile(file, root, '源文件');
  return { buf: fs.readFileSync(real), originalName: path.basename(real) };
}

export function readSourceText({ file, sourceRoot, room, label }) {
  const root = sourceRootFor(room, sourceRoot);
  const real = assertSourceFile(file, root, label || '源文件');
  return fs.readFileSync(real, 'utf8');
}

export async function up(opts) {
  const slug = assertSlug(opts.slug || 'room');
  const host = assertMember(opts.host || 'dsh-lead');
  const harness = String(opts.harness || 'unknown');
  const nonce = nonceValue(null);
  const nonceSha = nonce ? sha256(assertNonceFormat(nonce)) : null;
  const room = stamp() + '-' + slug;
  if (fs.existsSync(roomDir(room))) fail('E_ROOM_EXISTS', '房间已存在: ' + room);
  const dir = roomDir(room);
  for (const d of ['files/input','files/work','files/final','files/quarantine','cursors','presence','spawns','reports/.history','locks']) ensureDir(path.join(dir, d));
  const briefText = opts.briefText !== undefined ? String(opts.briefText) : '# 任务简报\n\n（待补充）\n';
  const briefBuf = Buffer.from(briefText, 'utf8');
  const briefRel = 'brief.v1.md';
  fs.writeFileSync(path.join(dir, briefRel), briefBuf);
  const events = await appendEvents(room, [
    { from: host, to: ['*'], kind: 'room.created', body: { slug, host, protocol: PROTOCOL, root: dir } },
    { from: host, to: ['*'], kind: 'brief.posted', body: { path: briefRel, sha256: sha256Tag(briefBuf), bytes: briefBuf.length } },
  ]);
  if (nonceSha) {
    writeJsonAtomic(presencePath(room, host), { member: host, harness, role: opts.role || 'host', pid: process.pid, active: true, joined_seq: events[0].seq, at: nowIso(), nonce_sha256: nonceSha });
  }
  return { ok: true, room, dir, host, brief: briefRel, brief_sha256: sha256Tag(briefBuf), events: events.length };
}

function joinLockPath(room, member) { return roomFile(room, 'locks/join-' + member + '.lock'); }

function pidAlive(pid) {
  if (!pid) return false;
  try { process.kill(Number(pid), 0); return true; }
  catch (e) { return e && e.code === 'EPERM'; }
}

// 在线 = 日志里未离开 且 最近登记的进程还活着。席位成员断线后 MCP 进程随之退出，
// 其 presence 记录落在 hub 本机，所以 hub 上能直接判定，不需要成员设备配合。
export function memberOnline(state, room, member) {
  const m = state.members[member];
  if (!m || !m.active) return false;
  let pid = m.pid;
  const p = readJson(presencePath(room, member), null);
  if (p && p.pid) pid = p.pid;
  return pidAlive(pid);
}

export async function join(opts) {
  const room = assertRoomId(opts.room);
  const member = assertMember(opts.member);
  const harness = String(opts.harness || 'unknown');
  const role = String(opts.role || 'worker');
  const nonce = nonceValue({ nonce: opts.nonce });
  const nonceSha = nonce ? sha256(assertNonceFormat(nonce)) : null;
  const lock = joinLockPath(room, member);
  await acquireLock(lock, 5000, 30000);
  try {
    const { state } = load(room);
    requireOpen(state);
    const existing = state.members[member];
    const priorPresence = readJson(presencePath(room, member), null);
    const invite = readJson(invitePath(room, member), null);
    const inviteValid = !!(invite && (!invite.expires_at || Date.parse(invite.expires_at) >= Date.now()));
    if (invite) {
      if (!inviteValid) fail('E_INVITE_EXPIRED', '加入邀请已过期: ' + invite.expires_at, '让host重新生成invite');
      if (!nonceSha) fail('E_NONCE_MISSING', '该成员有加入邀请，必须带HROOM_NONCE', '从邀请套件的env.ps1注入；不要手输nonce');
      if (nonceSha !== invite.nonce_sha256) fail('E_NONCE_MISMATCH', 'HROOM_NONCE与加入邀请不符', '让host重新生成invite；不要改套件里的nonce');
    }
    if (!invite && nonceSha && priorPresence && Array.isArray(priorPresence.revoked_nonce_sha256) && priorPresence.revoked_nonce_sha256.includes(nonceSha)) {
      fail('E_NONCE_REVOKED', '该nonce已随leave作废: ' + member, '让host重新invite，或使用新nonce');
    }
    if (!invite && priorPresence && Array.isArray(priorPresence.revoked_nonce_sha256) && priorPresence.revoked_nonce_sha256.length) {
      const current = priorPresence.nonce_sha256 && nonceSha && priorPresence.nonce_sha256 === nonceSha;
      if (!current) fail('E_INVITE_REQUIRED', '该成员已leave且旧nonce已吊销，重进需要host新invite: ' + member, '让host重新生成invite；不要自造nonce');
    }
    if (!invite && priorPresence && priorPresence.nonce_sha256) {
      if (!nonceSha) fail('E_NONCE_MISSING', '该成员已绑定nonce，缺少HROOM_NONCE', '从启动该代表的supervisor环境注入');
      if (nonceSha !== priorPresence.nonce_sha256) fail('E_NONCE_MISMATCH', 'HROOM_NONCE与成员绑定不符', '拒绝冒充；重新由同一supervisor启动');
    }
    const newPid = (opts.pid === undefined || opts.pid === null || opts.pid === '') ? process.pid : Number(opts.pid);
    if (!Number.isInteger(newPid) || newPid <= 0) fail('E_PID_INVALID', 'pid必须是正整数: ' + opts.pid, '由MCP/CLI自动传进程PID');
    if (existing && existing.active) {
      const samePid = existing.pid && Number(existing.pid) === newPid;
      if (samePid) {
        return { ok: true, room, member, resumed: true, state: state.room.state, host: state.room.host };
      }
      if (existing.pid && pidAlive(existing.pid)) {
        // v0.9 席位自替换：跨设备ssh断线后旧连接可能还挂在host上；同一席位（同nonce、由启动器拉起）重连时结束自己的旧进程，其他人仍被拒绝。
        const ownSeat = process.env.HROOM_SEAT === '1' && !invite && !!nonceSha && !!priorPresence
          && priorPresence.seat === true && priorPresence.nonce_sha256 === nonceSha && Number(priorPresence.pid) === Number(existing.pid);
        if (!ownSeat) fail('E_MEMBER_ACTIVE', '成员已在房间且旧PID仍存活: ' + member, '先结束旧进程或让它leave；不要并发开同一成员');
        try { process.kill(Number(existing.pid), 'SIGTERM'); } catch (_) {}
        for (let i = 0; i < 60 && pidAlive(existing.pid); i++) await sleep(50);
        if (pidAlive(existing.pid)) fail('E_MEMBER_ACTIVE', '席位旧连接没有按时退出: ' + member, '稍后重连；仍不行就让host在数据根所在机器结束旧进程');
      }
      if (nonceSha && !invite && !(priorPresence && priorPresence.nonce_sha256)) {
        fail('E_MEMBER_ACTIVE', '成员在线快照未绑定nonce，不能补绑: ' + member, '让host重新invite，或先leave');
      }
    }
    const body = {
      harness,
      role,
      session_id: opts.sessionId || null,
      cwd: opts.cwd || process.cwd(),
      pid: newPid,
      task: opts.task || null,
    };
    if (opts.spawnId) body.spawn_id = opts.spawnId;
    if (opts.seat || process.env.HROOM_SEAT === '1') body.seat = true;
    const kind = existing ? 'member.rejoined' : 'member.joined';
    const ev = (await appendEvents(room, [{ from: member, to: ['*'], kind, body }], {
      guard: (cur) => {
        if (cur.room.state !== 'open') fail('E_ROOM_STATE', '房间状态已变化: ' + cur.room.state, '刷新后重试');
      },
    }))[0];
    const revoked = new Set((priorPresence && priorPresence.revoked_nonce_sha256) || []);
    if (priorPresence && priorPresence.nonce_sha256 && priorPresence.nonce_sha256 !== nonceSha) revoked.add(priorPresence.nonce_sha256);
    const presence = { member, harness, role, pid: body.pid, active: true, joined_seq: ev.seq, at: nowIso() };
    if (nonceSha) presence.nonce_sha256 = nonceSha;
    if (body.seat) presence.seat = true;
    if (revoked.size) presence.revoked_nonce_sha256 = Array.from(revoked).slice(-20);
    writeJsonAtomic(presencePath(room, member), presence);
    if (invite) unlinkQuiet(invitePath(room, member));
    return { ok: true, room, member, harness, role, joined_seq: ev.seq, resumed: false, state: state.room.state, host: state.room.host };
  } finally {
    releaseLock(lock);
  }
}

export async function send(opts) {
  const room = assertRoomId(opts.room);
  const from = assertMember(opts.from);
  const { state } = load(room);
  requireOpen(state);
  requireMember(state, from);
  requireBoundNonce(room, from);
  const text = String(opts.text || '');
  if (bytesOf(text) > 2048) fail('E_TEXT_TOO_LONG', '消息超过2KB', '把长内容用hroom put落成artifact，消息里只放artifact_id');
  const to = opts.to && opts.to !== '*' ? listOf(opts.to).map(assertMember) : ['*'];
  const artifactId = opts.artifactId || null;
  if (!text && !artifactId) fail('E_EMPTY', '消息为空');
  const body = { text, refs: listOf(opts.refs), reply_to: opts.replyTo || null, intent: opts.intent || 'note' };
  if (artifactId) body.artifact_id = artifactId;
  const ev = (await appendEvents(room, [{ from, to, kind: 'message.posted', body }]))[0];
  return { ok: true, room, seq: ev.seq, from, to, text };
}

export async function addTask(opts) {
  const room = assertRoomId(opts.room);
  const host = assertMember(opts.host);
  const id = assertTaskId(opts.id);
  const { state } = load(room);
  requireOpen(state);
  requireHost(state, host);
  requireBoundNonce(room, host);
  const lower = id.toLowerCase();
  if (Object.keys(state.tasks).some((k) => k.toLowerCase() === lower)) fail('E_TASK_DUP', '任务ID大小写折叠后已存在: ' + id);
  const depends = listOf(opts.dependsOn).map(assertTaskId);
  const requiredInputs = listOf(opts.requiredInputs);
  const body = {
    id,
    title: String(opts.title || id),
    desc: String(opts.desc || ''),
    owner: null,
    depends_on: depends,
    acceptance: String(opts.acceptance || ''),
    required_artifacts: listOf(opts.requiredArtifacts),
    required_inputs: requiredInputs,
    assignee: String(opts.assignee || '*'),
    user_gate: opts.userGate === undefined ? false : !!opts.userGate,
    workflow: opts.workflow ? String(opts.workflow) : null,
  };
  const ev = (await appendEvents(room, [{ from: host, to: ['*'], kind: 'task.created', body }]))[0];
  return { ok: true, room, task: id, seq: ev.seq, status: 'proposed' };
}

function workflowOf(state, task) {
  if (!task.workflow) return null;
  const wf = state.workflows[task.workflow];
  if (!wf) fail('E_WORKFLOW_NOT_FOUND', '任务引用的workflow不存在: ' + task.workflow, '检查workflow.created事件');
  return wf;
}

function assertWorkflowOpenForClaim(state, task) {
  const wf = workflowOf(state, task);
  if (!wf) return;
  if (!wf.approved_seq) fail('E_USER_GATE', 'workflow计划尚未经用户批准: ' + wf.id, 'host执行 hroom decide --workflow <id> --decision approve --quote <用户原话>');
  if (wf.paused) fail('E_USER_GATE', 'workflow已被用户暂停: ' + wf.id, '等用户 resume');
}

function assertAssignable(state, member, task) {
  if (!task.assignee || task.assignee === '*') return;
  const m = state.members[member] || {};
  if (task.assignee === member || task.assignee === m.harness || task.assignee === m.role) return;
  fail('E_NOT_ASSIGNEE', '任务 ' + task.id + ' 指派给 ' + task.assignee + '，' + member + ' 不能领取', '由被指派成员claim；host可在下一条流水线里改assignee');
}

function userApprovedForSubmit(task) {
  return !!(task.user_approval && task.user_approval.submit_seq === task.submit_seq);
}

// 阶段验收通过后的自动交接：把依赖本阶段的下游任务所需输入，按名字匹配上游已验收产物，写input.ready。
export async function claimTask(opts) {
  const room = assertRoomId(opts.room);
  const member = assertMember(opts.member);
  const { state } = load(room);
  requireOpen(state);
  requireMember(state, member);
  requireBoundNonce(room, member);
  const task = findTask(state, opts.task);
  if (task.status === 'claimed' && task.owner === member) return { ok: true, room, task: task.id, status: task.status, owner: member, idempotent: true };
  if (task.status !== 'proposed' && task.status !== 'rework') fail('E_TASK_STATE', '任务当前不可领取: ' + task.status, '只有proposed或rework可以claim');
  if (task.owner && task.owner !== member) fail('E_TASK_OWNED', '任务已有owner: ' + task.owner);
  assertWorkflowOpenForClaim(state, task);
  assertAssignable(state, member, task);
  for (const dep of task.depends_on) {
    const d = findTask(state, dep);
    if (d.status !== 'accepted') fail('E_DEP_NOT_READY', '依赖任务未accepted: ' + dep, '先完成依赖任务');
  }
  if (task.required_inputs.length && !task.inputs_ready) fail('E_INPUT_NOT_READY', '任务输入未齐备: ' + task.id, '等host把required_inputs全部put --role input');
  const lease = new Date(Date.now() + 15 * 60 * 1000).toISOString();
  const ev = (await appendEvents(room, [{ from: member, to: ['*'], kind: 'task.claimed', body: { id: task.id, lease_until: lease } }]))[0];
  return { ok: true, room, task: task.id, status: 'claimed', owner: member, lease_until: lease, seq: ev.seq };
}

export async function submitTask(opts) {
  const room = assertRoomId(opts.room);
  const member = assertMember(opts.member);
  const { state } = load(room);
  requireOpen(state);
  requireMember(state, member);
  requireBoundNonce(room, member);
  const task = findTask(state, opts.task);
  if (task.owner !== member) fail('E_NOT_OWNER', '只有owner可以提交: ' + task.id, 'owner是' + task.owner);
  if (task.status !== 'claimed') fail('E_TASK_STATE', '任务当前不可提交: ' + task.status, '只有claimed可以submit');
  const artifacts = listOf(opts.artifacts);
  if (!artifacts.length) fail('E_NO_ARTIFACT', 'submit至少需要一个artifact');
  for (const id of artifacts) {
    const a = state.artifacts[id];
    if (!a) fail('E_ARTIFACT_NOT_FOUND', 'artifact不存在: ' + id);
    if (a.task !== task.id) fail('E_ARTIFACT_TASK', 'artifact不属于该任务: ' + id);
    if (a.member !== member) fail('E_ARTIFACT_OWNER', 'artifact不是该成员登记: ' + id);
    if (a.status === 'rejected' || a.status === 'quarantined') fail('E_ARTIFACT_BAD', 'artifact状态不可提交: ' + id + ' ' + a.status);
  }
  const ev = (await appendEvents(room, [{ from: member, to: ['*'], kind: 'task.submitted', body: { id: task.id, artifacts, summary: String(opts.summary || '') } }]))[0];
  return { ok: true, room, task: task.id, status: 'submitted', submit_seq: ev.seq, artifacts };
}

export async function acceptTask(opts) {
  const room = assertRoomId(opts.room);
  const host = assertMember(opts.host);
  const { state } = load(room);
  requireOpen(state);
  requireHost(state, host);
  requireBoundNonce(room, host);
  const task = findTask(state, opts.task);
  if (task.status === 'accepted') {
    return { ok: true, room, task: task.id, status: 'accepted', idempotent: true, submit_seq: task.submit_seq };
  }
  if (task.status !== 'submitted') fail('E_TASK_STATE', '任务当前不可验收: ' + task.status, '只有submitted可以accept');
  if (task.user_gate && !userApprovedForSubmit(task)) fail('E_USER_GATE', '任务 ' + task.id + ' 设有user门禁，本次提交尚未获用户批准', '先把产物给用户看，再 hroom decide --task ' + task.id + ' --decision approve --quote <用户原话>');
  const arts = task.artifacts.map((id) => state.artifacts[id]).filter((a) => a && a.role === 'deliverable');
  if (!arts.length) fail('E_NO_ARTIFACT', '任务没有deliverable可验收');
  const names = new Set();
  for (const a of arts) {
    names.add(a.id);
    names.add(path.basename(a.path));
    if (a.original_name) names.add(a.original_name);
  }
  const missing = task.required_artifacts.filter((x) => !names.has(x));
  if (missing.length) fail('E_REQUIRED_ARTIFACT', '缺少必需产物: ' + missing.join(', '), '按required_artifacts补齐后重新submit');
  const finalDir = path.join(roomDir(room), 'files', 'final', task.id);
  ensureDir(finalDir);
  const finalPaths = {};
  for (const a of arts) {
    if (a.task !== task.id) fail('E_ARTIFACT_TASK', 'artifact不属于该任务: ' + a.id);
    const src = roomFile(room, a.path);
    if (!fs.existsSync(src)) fail('E_FILE_NOT_FOUND', 'artifact文件不存在: ' + a.path);
    const h = sha256File(src);
    if (h !== a.sha256) fail('E_HASH_MISMATCH', 'artifact哈希不符: ' + a.id, '文件可能被改动；重新put');
    const base = path.basename(a.path);
    const dst = path.join(finalDir, a.id + '_' + base);
    if (fs.existsSync(dst)) {
      if (sha256File(dst) !== a.sha256) fail('E_FINAL_CONFLICT', '终稿路径已有不同内容的文件: ' + relOf(room, dst), '不要手改files/final；从work重新accept');
    } else {
      const tmp = dst + '.tmp-' + process.pid + '-' + rand(4);
      fs.copyFileSync(src, tmp);
      try {
        fs.renameSync(tmp, dst);
      } catch (e) {
        try { fs.rmSync(dst, { force: true }); } catch (_) {}
        fs.renameSync(tmp, dst);
      }
    }
    finalPaths[a.id] = relOf(room, dst);
  }
  const acceptedIds = arts.map((a) => a.id);
  const drafts = [];
  for (const a of arts) drafts.push({ from: host, to: ['*'], kind: 'artifact.verified', body: { id: a.id, sha256: a.sha256, submit_seq: task.submit_seq } });
  for (const a of arts) drafts.push({ from: host, to: ['*'], kind: 'artifact.accepted', body: { id: a.id, sha256: a.sha256, final_path: finalPaths[a.id] } });
  drafts.push({ from: host, to: ['*'], kind: 'verification.report', body: { scope: 'task:' + task.id, pass: true, fail: [] } });
  drafts.push({ from: host, to: ['*'], kind: 'task.accepted', body: { id: task.id, submit_seq: task.submit_seq, artifacts: acceptedIds, note: String(opts.note || '') } });
  const evs = await appendEvents(room, drafts);
  const handoff = await handoffDownstream(room, host, task.id);
  return { ok: true, room, task: task.id, status: 'accepted', artifacts: acceptedIds, final_paths: finalPaths, seq: evs[evs.length - 1].seq, handoff };
}
export async function rejectTask(opts) {
  const room = assertRoomId(opts.room);
  const host = assertMember(opts.host);
  const { state } = load(room);
  requireOpen(state);
  requireHost(state, host);
  requireBoundNonce(room, host);
  const task = findTask(state, opts.task);
  if (task.status !== 'submitted') fail('E_TASK_STATE', '任务当前不可reject: ' + task.status);
  const reasons = listOf(opts.reasons);
  if (!reasons.length) fail('E_REASON', 'reject必须给出至少一条reason');
  const ev = (await appendEvents(room, [{ from: host, to: ['*'], kind: 'task.rejected', body: { id: task.id, reasons, rework: true } }]))[0];
  return { ok: true, room, task: task.id, status: 'rework', reasons, seq: ev.seq };
}

export async function putArtifact(opts) {
  const room = assertRoomId(opts.room);
  const member = assertMember(opts.member);
  const role = opts.role === 'input' ? 'input' : 'deliverable';
  const { state } = load(room);
  requireOpen(state);
  requireMember(state, member);
  requireBoundNonce(room, member);
  const task = findTask(state, opts.task);
  if (role === 'input') {
    if (member !== state.room.host) fail('E_NOT_HOST', '只有host可以put --role input');
    if (task.status !== 'proposed') fail('E_INPUT_LATE', '任务已进入' + task.status + '，不能再补input', 'input必须在claim之前预置');
    if (task.required_inputs.length && !opts.inputName) fail('E_INPUT_NAME', '任务声明了required_inputs，必须提供--input-name');
    if (opts.inputName && task.required_inputs.length && !task.required_inputs.includes(opts.inputName)) fail('E_INPUT_NAME', 'input_name不在required_inputs: ' + opts.inputName);
    const dup = Object.values(state.artifacts).find((a) => a.task === task.id && a.role === 'input' && a.input_name === (opts.inputName || null) && a.status !== 'rejected');
    if (dup) fail('E_INPUT_DUP', '该input_name已登记: ' + opts.inputName, '先确认是否需要替换；v1不做自动覆盖');
  } else {
    if (task.owner !== member) fail('E_NOT_OWNER', '只有任务owner可以put deliverable: ' + task.id);
    if (task.status !== 'claimed' && task.status !== 'blocked') fail('E_TASK_STATE', '任务当前不可写产物: ' + task.status, '先claim');
  }
  const { buf, originalName } = readInputBuffer({ file: opts.file, content: opts.content, sourceRoot: opts.sourceRoot, room });
  const name = sanitizeName(opts.name || originalName, role === 'input' ? 'input.md' : 'deliverable.md');
  const destDir = role === 'input' ? path.join(roomDir(room), 'files', 'input', task.id) : path.join(roomDir(room), 'files', 'work', member);
  const dest = uniqueDest(destDir, name);
  fs.writeFileSync(dest, buf);
  const hash = sha256(buf);
  let artifactId = 'A-' + stamp().replace('-', 'T') + '-' + rand(4);
  while (state.artifacts[artifactId] || fs.existsSync(roomFile(room, 'artifacts/' + artifactId + '.json'))) artifactId = 'A-' + stamp().replace('-', 'T') + '-' + rand(4);
  const rel = relOf(room, dest);
  const body = {
    id: artifactId,
    task: task.id,
    path: rel,
    sha256: hash,
    bytes: buf.length,
    role,
    input_name: role === 'input' ? (opts.inputName || null) : null,
    original_name: originalName || opts.name || name,
    supersedes: opts.supersedes || null,
  };
  const ev = (await appendEvents(room, [{ from: member, to: ['*'], kind: 'artifact.registered', body }]))[0];
  let inputReady = null;
  if (role === 'input') {
    const after = readState(room).state;
    const t = findTask(after, task.id);
    if (t.required_inputs.length) {
      const arts = Object.values(after.artifacts).filter((a) => a.task === t.id && a.role === 'input' && a.input_name);
      const names = new Set(arts.map((a) => a.input_name));
      if (t.required_inputs.every((n) => names.has(n)) && !t.inputs_ready) {
        const inputs = t.required_inputs.map((n) => {
          const a = arts.find((x) => x.input_name === n);
          return { name: n, artifact_id: a.id, sha256: a.sha256, bytes: a.bytes };
        });
        await appendEvents(room, [{ from: member, to: ['*'], kind: 'input.ready', body: { task: t.id, inputs } }]);
        inputReady = true;
      }
    }
  }
  return { ok: true, room, artifact_id: artifactId, task: task.id, role, path: rel, sha256: hash, bytes: buf.length, seq: ev.seq, input_ready: inputReady };
}

export function getArtifact(opts) {
  const room = assertRoomId(opts.room);
  const { state } = load(room);
  const id = String(opts.artifact || '');
  const a = state.artifacts[id];
  if (!a) fail('E_ARTIFACT_NOT_FOUND', 'artifact不存在: ' + id);
  const rel = a.status === 'accepted' && a.final_path ? a.final_path : a.path;
  const p = roomFile(room, rel);
  if (!fs.existsSync(p)) fail('E_FILE_NOT_FOUND', 'artifact文件不存在: ' + rel);
  const buf = fs.readFileSync(p);
  const h = sha256(buf);
  if (h !== a.sha256) fail('E_HASH_MISMATCH', 'artifact哈希不符: ' + id, '文件被改动过');
  return { ok: true, room, artifact: a, path: p, rel, sha256: h, bytes: buf.length, buffer: buf };
}

export async function report(opts) {
  const room = assertRoomId(opts.room);
  const member = assertMember(opts.member);
  const { state } = load(room);
  if (state.room.state === 'closed') fail('E_ROOM_CLOSED', '房间已关闭');
  requireMember(state, member);
  requireBoundNonce(room, member);
  let text = opts.text !== undefined ? String(opts.text) : '';
  if (opts.file) text = readSourceText({ file: opts.file, sourceRoot: opts.sourceRoot, room, label: '报告源文件' });
  if (!text.trim()) fail('E_EMPTY', '报告为空');
  if (bytesOf(text) > 65536) fail('E_REPORT_TOO_LARGE', '报告超过64KB');
  const reportRel = 'reports/' + member + '.md';
  const reportAbs = roomFile(room, reportRel);
  let prior = null;
  if (fs.existsSync(reportAbs)) {
    const priorBuf = fs.readFileSync(reportAbs);
    const priorSha = sha256(priorBuf);
    const archiveRel = 'reports/.history/' + member + '-' + state.last_seq + '.md';
    fs.writeFileSync(roomFile(room, archiveRel), priorBuf);
    prior = { path: reportRel, sha256: priorSha, archive: archiveRel };
  }
  fs.mkdirSync(path.dirname(reportAbs), { recursive: true });
  fs.writeFileSync(reportAbs, text, 'utf8');
  const drafts = [];
  if (prior) drafts.push({ from: member, to: ['*'], kind: 'report.superseded', body: { member, prior_path: prior.path, prior_sha256: prior.sha256, seq: state.last_seq } });
  drafts.push({ from: member, to: ['*'], kind: 'message.posted', body: { text: '报告已更新: ' + reportRel, intent: 'note', report_path: reportRel } });
  const ev = (await appendEvents(room, drafts))[0];
  return { ok: true, room, member, path: reportRel, sha256: sha256(Buffer.from(text, 'utf8')), bytes: bytesOf(text), seq: ev.seq, prior };
}

export async function leave(opts) {
  const room = assertRoomId(opts.room);
  const member = assertMember(opts.member);
  const lock = joinLockPath(room, member);
  await acquireLock(lock, 5000, 30000);
  try {
    const { state } = load(room);
    if (!state.members[member]) fail('E_NOT_MEMBER', '成员未加入: ' + member);
    requireBoundNonce(room, member);
    const ev = (await appendEvents(room, [{ from: member, to: ['*'], kind: 'member.left', body: { reason: opts.reason || 'left' } }]))[0];
    const pp = path.join(roomDir(room), 'presence', member + '.json');
    if (fs.existsSync(pp)) {
      const p = readJson(pp, {});
      const revoked = new Set(p.revoked_nonce_sha256 || []);
      if (p.nonce_sha256) revoked.add(p.nonce_sha256);
      delete p.nonce_sha256;
      p.revoked_nonce_sha256 = Array.from(revoked).slice(-20);
      p.active = false;
      p.left_reason = opts.reason || 'left';
      p.at = nowIso();
      writeJsonAtomic(pp, p);
    }
    return { ok: true, room, member, seq: ev.seq };
  } finally {
    releaseLock(lock);
  }
}

export async function closeRoom(opts) {
  const room = assertRoomId(opts.room);
  const host = assertMember(opts.host);
  const { state } = load(room);
  requireHost(state, host);
  requireBoundNonce(room, host);
  if (state.room.state === 'closed') return { ok: true, room, status: 'closed', idempotent: true };
  if (state.room.state === 'closing') return { ok: true, room, status: 'closing', closing_seq: state.room.closing_seq, idempotent: true };
  const summary = String(opts.summary || '');
  const draft = { from: host, to: ['*'], kind: 'room.closing', body: { summary, members: [], offline: [], frozen_at: null, ack_deadline: null } };
  const ev = (await appendEvents(room, [draft], {
    guard: (cur) => {
      if (cur.room.state !== 'open') fail('E_ROOM_STATE', '房间状态已变化: ' + cur.room.state, '刷新后重试');
      const bad = Object.values(cur.tasks).filter((t) => t.status !== 'accepted' && t.status !== 'cancelled');
      if (bad.length) fail('E_CLOSE_TASKS', '还有任务未accepted/cancelled: ' + bad.map((t) => t.id + '=' + t.status).join(', '), '先验收或取消');
      for (const t of Object.values(cur.tasks)) {
        if (t.status !== 'accepted') continue;
        const ids = (t.accepted_artifacts && t.accepted_artifacts.length)
          ? t.accepted_artifacts
          : t.artifacts.filter((id) => cur.artifacts[id] && cur.artifacts[id].role === 'deliverable');
        if (!ids.length) fail('E_NO_ARTIFACT', '已验收任务没有终稿产物: ' + t.id, '重新验收并确保至少一个deliverable');
        for (const id of ids) {
          const a = cur.artifacts[id];
          if (!a) fail('E_ARTIFACT_NOT_FOUND', '终稿产物不存在: ' + id);
          if (a.status !== 'accepted' || !a.final_path) fail('E_ARTIFACT_NOT_ACCEPTED', '产物未完成验收: ' + id, '重新accept该任务');
          const fp = roomFile(room, a.final_path);
          if (!fs.existsSync(fp)) fail('E_FILE_NOT_FOUND', '终稿文件缺失: ' + a.final_path, '从work重新accept或恢复文件');
          if (sha256File(fp) !== a.sha256) fail('E_HASH_MISMATCH', '终稿文件哈希不符: ' + a.final_path, '文件被改动；重新accept');
        }
      }
      const joined = Object.values(cur.members).filter((m) => m.active).map((m) => m.id);
      // 只有在线成员需要 ack；进程已退出的成员（如间歇接入的席位成员）记入 offline，不阻塞关房
      draft.body.members = joined.filter((id) => memberOnline(cur, room, id));
      draft.body.offline = joined.filter((id) => !draft.body.members.includes(id));
      draft.body.frozen_at = nowIso();
      draft.body.ack_deadline = new Date(Date.now() + 120000).toISOString();
    },
  }))[0];
  return { ok: true, room, status: 'closing', closing_seq: ev.seq, members: draft.body.members, ack_deadline: draft.body.ack_deadline };
}

function writeDurable(p, text) {
  ensureDir(path.dirname(p));
  const fd = fs.openSync(p, 'w');
  try { fs.writeFileSync(fd, text, 'utf8'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

function replaceReport(room, tmp, dest) {
  try {
    fs.renameSync(tmp, dest);
  } catch (e) {
    try { fs.rmSync(dest, { force: true }); } catch (_) {}
    fs.renameSync(tmp, dest);
  }
}

function writeReportAtomic(room, text) {
  const dest = roomFile(room, 'REPORT.md');
  const tmp = dest + '.tmp-' + process.pid + '-' + rand(4);
  writeDurable(tmp, text);
  try {
    replaceReport(room, tmp, dest);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch (_) {}
    fail('E_REPORT_WRITE', 'REPORT.md原子替换失败: ' + e.message);
  }
}

function rebuildClosedReport(room, state) {
  const r = state.room.report;
  if (!r || !r.sha256) fail('E_REPORT_MISSING', 'room.closed缺少report_sha256');
  const events = readEvents(room);
  let idx = -1;
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i].kind === 'room.closed') { idx = i; break; }
  }
  if (idx < 0) fail('E_ROOM_STATE', '找不到room.closed事件');
  const pre = reduce(events.slice(0, idx));
  const text = renderReport(pre, { forced: r.forced, unacked: r.unacked, closedAt: r.closed_at });
  const sha = sha256(Buffer.from(text, 'utf8'));
  if (sha !== r.sha256) fail('E_REPORT_MISMATCH', 'REPORT.md无法重建到日志记录的哈希', '不要手改REPORT.md；从日志核对', { expected: r.sha256, got: sha });
  return text;
}

function repairClosedReport(room, state) {
  const r = state.room.report;
  if (!r || !r.path) fail('E_REPORT_MISSING', 'room.closed缺少report_path');
  const dest = roomFile(room, r.path);
  if (fs.existsSync(dest) && sha256(fs.readFileSync(dest)) === r.sha256) {
    return { report: r.path, report_sha256: r.sha256, repaired: false };
  }
  const text = rebuildClosedReport(room, state);
  writeReportAtomic(room, text);
  return { report: r.path, report_sha256: r.sha256, repaired: true };
}

export async function finalizeClose(opts) {
  const room = assertRoomId(opts.room);
  const host = assertMember(opts.host);
  const pre = load(room).state;
  if (pre.room.state === 'open') {
    if (!opts.force) fail('E_CLOSE_STEP', '房间仍open；先运行hroom close，等成员ack后再finalize', '默认两步关房；只有--force允许一步强制关闭');
    await closeRoom({ room, host, summary: opts.summary || '' });
  }
  const lock = path.join(roomDir(room), 'locks', 'finalize.lock');
  await acquireLock(lock, 5000, 30000);
  let reportText = null;
  let reportSha = null;
  let tmp = null;
  let finalUnacked = [];
  try {
    const { state } = load(room);
    requireHost(state, host);
    requireBoundNonce(room, host);
   if (state.room.state === 'closed') {
     const rep = repairClosedReport(room, state);
      try { await autoExport(room); } catch (_) {}
     return { ok: true, room, status: 'closed', idempotent: true, report: rep.report, report_sha256: rep.report_sha256, repaired: rep.repaired };
   }
    if (state.room.state !== 'closing') fail('E_NOT_CLOSING', '房间不在closing状态', '先运行hroom close');
    let ev;
    try {
      ev = (await appendEvents(room, (cur) => {
        if (cur.room.state !== 'closing') fail('E_ROOM_STATE', '房间状态已变化: ' + cur.room.state, '刷新后重试');
        const frozen = (cur.room.closing && cur.room.closing.members) || [];
        const unacked = frozen.filter((m) => !cur.acks[m] || cur.acks[m].closing_seq !== cur.room.closing_seq);
        if (unacked.length && !opts.force) fail('E_UNACKED', '还有成员未确认关房: ' + unacked.join(', '), '等ack，或--force强制关房');
        finalUnacked = unacked.slice();
        const closedAt = nowIso();
        reportText = renderReport(cur, { forced: !!opts.force, unacked, closedAt });
        reportSha = sha256(Buffer.from(reportText, 'utf8'));
        tmp = roomFile(room, 'REPORT.md.tmp-' + process.pid + '-' + rand(4));
        writeDurable(tmp, reportText);
        return [{ from: host, to: ['*'], kind: 'room.closed', body: { report_path: 'REPORT.md', report_sha256: reportSha, forced: !!opts.force, unacked, closed_at: closedAt } }];
      }))[0];
    } catch (e) {
      if (tmp) { try { fs.rmSync(tmp, { force: true }); } catch (_) {} }
      throw e;
    }
    try {
      replaceReport(room, tmp, roomFile(room, 'REPORT.md'));
    } catch (e) {
      try { fs.rmSync(tmp, { force: true }); } catch (_) {}
     fail('E_REPORT_WRITE', 'room.closed已落日志但REPORT.md替换失败；重试finalize可修复: ' + e.message);
   }
    try { await autoExport(room); } catch (_) {}
   return { ok: true, room, status: 'closed', closing_seq: state.room.closing_seq, report: 'REPORT.md', report_sha256: reportSha, unacked: finalUnacked, seq: ev.seq };
  } finally {
    releaseLock(lock);
  }
}

export async function ack(opts) {
  const room = assertRoomId(opts.room);
  const member = assertMember(opts.member);
  return await withCursorLock(room, member, async () => {
    const { state } = load(room);
    requireMember(state, member);
    requireBoundNonce(room, member);
    if (opts.closing) {
      if (state.room.state !== 'closing') fail('E_NOT_CLOSING', '房间不在closing状态');
      const seq = Number(opts.closing);
      if (seq !== state.room.closing_seq) fail('E_CLOSING_SEQ', 'closing_seq不匹配: ' + seq + ' != ' + state.room.closing_seq);
      const ev = (await appendEvents(room, [{ from: member, to: ['*'], kind: 'member.ack', body: { closing_seq: seq, ack_upto: state.last_seq } }]))[0];
      return { ok: true, room, member, closing_seq: seq, seq: ev.seq };
    }
    if (!opts.token) fail('E_TOKEN', '必须提供--token或--closing');
    const cursor = loadCursor(room, member, state);
    const pending = cursor.pending;
    if (!pending || pending.token !== opts.token) {
      if (cursor.recent && cursor.recent[opts.token]) fail('E_TOKEN_EXPIRED', 'ack token已过期或已使用', '重新wait拿新token；不要猜游标');
      fail('E_TOKEN_UNKNOWN', 'ack token不存在', '重新wait拿新token');
    }
    const seqs = (pending.seqs || []).map(Number).filter((x) => Number.isInteger(x) && x > 0);
    const maxSeq = Math.max(Number(pending.after) || 0, Number(pending.ack_upto) || 0, ...seqs);
    if (cursor.last_seq >= maxSeq) {
      cursor.pending = null;
      cursor.updated_at = nowIso();
      writeJsonAtomic(cursorPath(room, member), cursor);
      return { ok: true, room, member, ack_upto: cursor.last_seq, idempotent: true };
    }
    const ev = (await appendEvents(room, [{ from: member, to: ['*'], kind: 'member.ack', body: { ack_upto: maxSeq } }]))[0];
    cursor.last_seq = Math.max(cursor.last_seq, maxSeq);
    cursor.pending = null;
    cursor.recent[opts.token] = { ack_upto: maxSeq, used_at: nowIso() };
    const keys = Object.keys(cursor.recent);
    if (keys.length > 50) for (const k of keys.slice(0, keys.length - 50)) delete cursor.recent[k];
    cursor.updated_at = nowIso();
    writeJsonAtomic(cursorPath(room, member), cursor);
    return { ok: true, room, member, ack_upto: cursor.last_seq, seq: ev.seq };
  });
}

export async function waitFor(opts) {
  const room = assertRoomId(opts.room);
  const member = assertMember(opts.member);
  const signal = opts.signal || null;
  if (signal && signal.aborted) fail('E_ABORTED', 'wait已取消');
  const { state } = load(room);
  requireMember(state, member);
  requireBoundNonce(room, member);
  const kinds = listOf(opts.kinds);
  const toMe = opts.toMe === true || opts.to === 'me';
  const cursor = loadCursor(room, member, state);
  let requestedAfter;
  if (opts.after !== undefined && opts.after !== null && opts.after !== '') {
    requestedAfter = Number(opts.after);
    if (!Number.isInteger(requestedAfter) || requestedAfter < 0) fail('E_AFTER', '--after必须是非负整数');
  } else {
    requestedAfter = cursor.last_seq || 0;
  }
  const preview = requestedAfter > cursor.last_seq;
  const pending = cursor.pending;
  if (pending && pending.token && !preview) {
    if (Number(pending.after) !== requestedAfter || !sameWaitFilters(pending, { kinds, toMe })) {
      fail('E_WAIT_CONFLICT', '该成员已有未确认的wait批次，且本次after/filters不同', '先ack旧token，或原样重试同一参数');
    }
    const wanted = new Set(pending.seqs || []);
    const events = readEvents(room).filter((e) => wanted.has(e.seq));
    return { ok: true, room, member, after: pending.after, cursor: cursor.last_seq, preview: false, token: pending.token, ack_token: pending.token, ack_upto: events.length ? events[events.length - 1].seq : null, count: events.length, events, poll_seq: opts.pollSeq === undefined ? null : Number(opts.pollSeq), elapsed_ms: 0, resumed_pending: true };
  }
  const startAt = preview ? requestedAfter : Math.max(requestedAfter, cursor.last_seq);
  const timeout = Math.max(0, Math.min(Number(opts.timeout === undefined ? 25 : opts.timeout) * 1000, 115000));
  const started = Date.now();
  let scan = { events: [], blocked: null };
  while (true) {
    if (signal && signal.aborted) break;
    scan = visibleEvents(readEvents(room), startAt, member, kinds, toMe);
    if (scan.events.length || scan.blocked) break;
    if (Date.now() - started >= timeout) break;
    await waitForChange(room, Math.min(750, timeout - (Date.now() - started)), signal);
  }
  let events = scan.events;
  const aborted = !!(signal && signal.aborted);
  const timedOut = !aborted && events.length === 0 && !scan.blocked && Date.now() - started >= timeout;
  let token = null;
  let resumedPending = false;
  if (events.length && !preview) {
    const wr = await withCursorLock(room, member, async () => {
      const fresh = load(room);
      const c = loadCursor(room, member, fresh.state);
      if (c.pending && c.pending.token) {
        if (Number(c.pending.after) !== startAt || !sameWaitFilters(c.pending, { kinds, toMe })) {
          fail('E_WAIT_CONFLICT', '并发wait与已有未确认批次冲突', '先ack旧token，或原样重试同一参数');
        }
        return { token: c.pending.token, seqs: c.pending.seqs || [], resumed: true };
      }
      const t = rand(18);
      const seqs = events.map((e) => e.seq);
      c.pending = { token: t, after: startAt, ack_upto: seqs[seqs.length - 1], seqs, kinds, toMe, poll_seq: opts.pollSeq === undefined ? null : Number(opts.pollSeq), created_at: nowIso() };
      c.updated_at = nowIso();
      writeJsonAtomic(cursorPath(room, member), c);
      return { token: t, seqs, resumed: false };
    });
    token = wr.token;
    resumedPending = !!wr.resumed;
    if (resumedPending) {
      const wanted = new Set(wr.seqs);
      events = readEvents(room).filter((e) => wanted.has(e.seq));
    }
  }
  const ackUpto = events.length ? events[events.length - 1].seq : null;
  if (aborted && !events.length && !scan.blocked) return { ok: false, code: 'E_ABORTED', message: 'wait已取消', aborted: true };
  return { ok: true, room, member, after: startAt, requested_after: requestedAfter, cursor: cursor.last_seq, preview, token, ack_token: token, ack_upto: ackUpto, next_seq: scan.blocked ? scan.blocked.seq : (ackUpto ? ackUpto + 1 : startAt + 1), count: events.length, events, timed_out: timedOut, aborted, blocked_by: scan.blocked, resumed_pending: resumedPending, poll_seq: opts.pollSeq === undefined ? null : Number(opts.pollSeq), elapsed_ms: Date.now() - started };
}

function visibleEvents(events, after, member, kinds, toMe) {
  const kindSet = new Set(kinds || []);
  const out = [];
  let blocked = null;
  for (const e of events) {
    if (e.seq <= after) continue;
    if (e.kind === 'member.ack' && e.body && e.body.ack_upto && !e.body.closing_seq) continue;
    if (e.kind === 'member.joined' && e.from === member) continue;
    const to = Array.isArray(e.to) ? e.to : (e.to ? [e.to] : ['*']);
    const addressed = to.includes(member);
    const broadcast = to.includes('*');
    const own = e.from === member;
    const applicable = toMe ? addressed : (addressed || broadcast || own);
    if (!applicable) {
      if (toMe && broadcast) { blocked = { seq: e.seq, kind: e.kind, reason: 'to-me-broadcast' }; break; }
      continue;
    }
    if (kindSet.size && !kindSet.has(e.kind)) { blocked = { seq: e.seq, kind: e.kind, reason: 'kinds' }; break; }
    out.push(e);
    if (out.length >= 100) { blocked = { seq: e.seq, kind: e.kind, reason: 'limit' }; break; }
  }
  return { events: out, blocked };
}

async function waitForChange(room, ms, signal) {
  const log = roomFile(room, 'log.jsonl');
  const start = fs.existsSync(log) ? fs.statSync(log).size : 0;
  await new Promise((resolve) => {
    let done = false;
    let watcher = null;
    let timer = null;
    let interval = null;
    const onAbort = () => finish();
    const finish = () => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      if (interval) clearInterval(interval);
      if (watcher) { try { watcher.close(); } catch (_) {} }
      if (signal) { try { signal.removeEventListener('abort', onAbort); } catch (_) {} }
      resolve();
    };
    if (signal) {
      if (signal.aborted) { finish(); return; }
      signal.addEventListener('abort', onAbort, { once: true });
    }
    timer = setTimeout(finish, Math.max(50, ms));
    interval = setInterval(() => {
      try {
        const size = fs.existsSync(log) ? fs.statSync(log).size : 0;
        if (size !== start) finish();
      } catch (_) {}
    }, 500);
    try {
      watcher = fs.watch(log, { persistent: false }, finish);
      watcher.on('error', finish);
    } catch (_) {}
  });
}

export function getTask(opts) {
  const room = assertRoomId(opts.room);
  const { state } = load(room);
  return { ok: true, room, task: findTask(state, opts.task) };
}

export function status(opts) {
  const room = assertRoomId(opts.room);
  const { state } = load(room);
  const members = Object.values(state.members).map((m) => ({ id: m.id, harness: m.harness, role: m.role, active: m.active, online: memberOnline(state, room, m.id), task: m.task }));
  const tasks = Object.values(state.tasks).map((t) => ({ id: t.id, status: t.status, owner: t.owner, artifacts: t.artifacts.length }));
  return { ok: true, room, state: state.room.state, host: state.room.host, last_seq: state.last_seq, members, tasks, artifacts: Object.keys(state.artifacts).length, spawns: Object.keys(state.spawns).length };
}

async function handoffDownstream(room, host, taskId) {
  const done = [];
  const pending = [];
  const { state } = load(room);
  if (!state.tasks[taskId]) return { done, pending };
  const drafts = [];
  for (const t of Object.values(state.tasks)) {
    if (t.id === taskId || t.status === 'accepted' || t.status === 'cancelled') continue;
    if (!t.depends_on.includes(taskId)) continue;
    const pool = [];
    for (const dep of t.depends_on) {
      const d = state.tasks[dep];
      if (!d || d.status !== 'accepted') continue;
      for (const id of d.accepted_artifacts) { const a = state.artifacts[id]; if (a) pool.push(a); }
    }
    if (!pool.some((a) => a.task === taskId)) continue;
    const match = (name) => pool.find((a) => a.id === name || a.original_name === name || path.basename(a.path) === name || path.basename(a.path) === path.basename(String(name)));
    let inputs;
    if (t.required_inputs.length) {
      if (t.inputs_ready) continue;
      const missing = t.required_inputs.filter((n) => !match(n));
      if (missing.length) { pending.push({ task: t.id, missing, from: taskId }); continue; }
      inputs = t.required_inputs.map((n) => { const a = match(n); return { name: n, artifact_id: a.id, sha256: a.sha256, bytes: a.bytes, final_path: a.final_path || null, from_task: a.task }; });
    } else {
      inputs = pool.map((a) => ({ name: a.original_name || path.basename(a.path), artifact_id: a.id, sha256: a.sha256, bytes: a.bytes, final_path: a.final_path || null, from_task: a.task }));
    }
    drafts.push({ from: host, to: ['*'], kind: 'input.ready', body: { task: t.id, inputs, handoff_from: taskId } });
    done.push(t.id);
  }
  if (drafts.length) await appendEvents(room, drafts);
  return { done, pending };
}

const DECISIONS = new Set(['approve', 'reject', 'revise', 'pause', 'resume']);

// 阶段定义：{id,title,desc,assignee,depends_on,acceptance,required_artifacts,required_inputs,user_gate}
export async function createWorkflow(opts) {
  const room = assertRoomId(opts.room);
  const host = assertMember(opts.host);
  const { state } = load(room);
  requireOpen(state);
  requireHost(state, host);
  requireBoundNonce(room, host);
  const id = assertTaskId(opts.id);
  const stagesIn = Array.isArray(opts.stages) ? opts.stages : [];
  if (!stagesIn.length) fail('E_USAGE', 'workflow至少需要一个stage');
  const lower = id.toLowerCase();
  if (Object.keys(state.workflows).some((k) => k.toLowerCase() === lower)) fail('E_WORKFLOW_DUP', 'workflow ID已存在: ' + id);
  const ids = new Set();
  for (const s of stagesIn) {
    const sid = assertTaskId(s.id);
    const low = sid.toLowerCase();
    if (ids.has(low) || Object.keys(state.tasks).some((k) => k.toLowerCase() === low)) fail('E_TASK_DUP', '阶段任务ID重复: ' + sid);
    ids.add(low);
  }
  const stages = stagesIn.map((s) => ({
    id: assertTaskId(s.id),
    title: String(s.title || s.id),
    desc: String(s.desc || ''),
    assignee: String(s.assignee || '*'),
    depends_on: listOf(s.depends_on).map(assertTaskId),
    acceptance: String(s.acceptance || ''),
    required_artifacts: listOf(s.required_artifacts),
    required_inputs: listOf(s.required_inputs),
    user_gate: s.user_gate === undefined ? true : !!s.user_gate,
  }));
  const byId = new Map(stages.map((s) => [s.id, s]));
  for (const s of stages) {
    for (const d of s.depends_on) {
      if (!byId.has(d) && !state.tasks[d]) fail('E_DEP_NOT_FOUND', s.id + ' 依赖的阶段不存在: ' + d);
      if (d === s.id) fail('E_CYCLE', '阶段不能依赖自己: ' + s.id);
    }
  }
  const stateLeft = new Map(stages.map((s) => [s.id, s.depends_on.filter((d) => byId.has(d)).length]));
  for (let i = 0; i < stages.length; i += 1) {
    const free = stages.filter((s) => stateLeft.get(s.id) === 0);
    if (!free.length) fail('E_CYCLE', 'workflow阶段依赖成环');
    for (const s of free) {
      stateLeft.set(s.id, -1);
      for (const t of stages) if (t.depends_on.includes(s.id) && stateLeft.get(t.id) > 0) stateLeft.set(t.id, stateLeft.get(t.id) - 1);
    }
  }
  const drafts = [{ from: host, to: ['*'], kind: 'workflow.created', body: { id, goal: String(opts.goal || ''), stages: stages.map((s) => s.id) } }];
  for (const s of stages) {
    drafts.push({ from: host, to: ['*'], kind: 'task.created', body: { id: s.id, title: s.title, desc: s.desc, owner: null, depends_on: s.depends_on, acceptance: s.acceptance, required_artifacts: s.required_artifacts, required_inputs: s.required_inputs, assignee: s.assignee, user_gate: s.user_gate, workflow: id } });
  }
  const evs = await appendEvents(room, drafts);
  return { ok: true, room, workflow: id, goal: String(opts.goal || ''), stages, seq: evs[evs.length - 1].seq, status: 'draft', awaiting_user: 'plan_approval' };
}

// 用户决定由host代录：quote=用户原话，note=host归纳；只追加user.decision。
export async function decide(opts) {
  const room = assertRoomId(opts.room);
  const host = assertMember(opts.host);
  const { state } = load(room);
  requireOpen(state);
  requireHost(state, host);
  requireBoundNonce(room, host);
  const decision = String(opts.decision || '');
  if (!DECISIONS.has(decision)) fail('E_USAGE', 'decision必须是 approve|reject|revise|pause|resume');
  const note = String(opts.note || '');
  const quote = String(opts.quote || '');
  if ((decision === 'reject' || decision === 'revise') && !note && !quote) fail('E_REASON', decision + ' 必须带 --note 或 --quote');
  const body = { user: String(opts.user || 'user'), decision, note, quote, task: null, workflow: null, submit_seq: null };
  if (opts.task) {
    const task = findTask(state, opts.task);
    body.task = task.id;
    body.workflow = task.workflow;
    body.submit_seq = task.submit_seq;
    if (decision === 'approve' && task.status !== 'submitted') fail('E_TASK_STATE', '只有submitted的阶段可以被用户批准，当前: ' + task.status);
  } else if (opts.workflow) {
    const wf = state.workflows[opts.workflow] || Object.values(state.workflows).find((w) => w.id.toLowerCase() === String(opts.workflow).toLowerCase());
    if (!wf) fail('E_WORKFLOW_NOT_FOUND', 'workflow不存在: ' + opts.workflow);
    body.workflow = wf.id;
  } else {
    fail('E_USAGE', 'decide 需要 --task 或 --workflow');
  }
  const ev = (await appendEvents(room, [{ from: host, to: ['*'], kind: 'user.decision', body }]))[0];
  const after = readState(room).state;
  const out = { ok: true, room, decision, task: body.task, workflow: body.workflow, seq: ev.seq };
  if (body.task) out.task_status = findTask(after, body.task).status;
  if (body.workflow) { out.workflow_approved = !!after.workflows[body.workflow].approved_seq; out.workflow_paused = !!after.workflows[body.workflow].paused; }
  return out;
}

export function workflowView(opts) {
  const room = assertRoomId(opts.room);
  const { state } = load(room);
  const views = Object.values(state.workflows).map((wf) => ({
    id: wf.id,
    goal: wf.goal,
    approved: !!wf.approved_seq,
    paused: !!wf.paused,
    stages: wf.stages.map((sid) => {
      const t = state.tasks[sid];
      const depsOk = t.depends_on.every((d) => { const x = state.tasks[d]; return x && x.status === 'accepted'; });
      let phase;
      if (t.status === 'accepted') phase = 'done';
      else if (t.status === 'submitted') phase = t.user_gate && !userApprovedForSubmit(t) ? 'awaiting_user' : 'awaiting_accept';
      else if (t.status === 'rework') phase = 'rework';
      else if (t.status === 'claimed' || t.status === 'blocked') phase = 'running';
      else if (!wf.approved_seq) phase = 'plan_hold';
      else if (wf.paused) phase = 'paused';
      else phase = depsOk && t.inputs_ready ? 'ready' : 'waiting_upstream';
      return { id: t.id, title: t.title, status: t.status, phase, assignee: t.assignee, owner: t.owner, user_gate: t.user_gate, depends_on: t.depends_on, required_artifacts: t.required_artifacts, required_inputs: t.required_inputs, attempts: t.attempts, artifacts: t.artifacts, inputs: t.inputs, summary: t.summary || '', reasons: t.reasons };
    }),
  }));
  const awaitingUser = [];
  for (const v of views) {
    if (!v.approved) awaitingUser.push({ kind: 'plan', workflow: v.id });
    if (v.paused) awaitingUser.push({ kind: 'paused', workflow: v.id });
    for (const s of v.stages) if (s.phase === 'awaiting_user') awaitingUser.push({ kind: 'stage', workflow: v.id, task: s.id });
  }
  const loose = Object.values(state.tasks).filter((t) => !t.workflow).map((t) => ({ id: t.id, status: t.status, owner: t.owner, assignee: t.assignee }));
  return { ok: true, room, state: state.room.state, host: state.room.host, last_seq: state.last_seq, workflows: views, loose_tasks: loose, awaiting_user: awaitingUser, decisions: state.user_decisions.slice(-20) };
}

const PHASE_LABEL = { plan_hold: '等计划批准', paused: '已暂停', waiting_upstream: '等上游', ready: '可领取', running: '进行中', rework: '返工', awaiting_user: '等用户审核', awaiting_accept: '待host验收', done: '已验收' };

export function monitor(opts) {
  const v = workflowView({ room: opts.room });
  const L = [];
  L.push('# 监视卡 · ' + v.room + '（' + v.state + '，seq ' + v.last_seq + '）');
  L.push('');
  for (const wf of v.workflows) {
    L.push('## ' + wf.id + ' · ' + (wf.approved ? (wf.paused ? '已暂停' : '进行中') : '计划待用户批准') + ' · ' + wf.goal);
    L.push('');
    L.push('| 阶段 | 标题 | 指派 | 状态 |');
    L.push('|---|---|---|---|');
    for (const s of wf.stages) L.push('| ' + s.id + ' | ' + String(s.title).replace(/\|/g, '/') + ' | ' + s.assignee + (s.owner ? '（' + s.owner + '）' : '') + ' | ' + (PHASE_LABEL[s.phase] || s.phase) + (s.attempts ? ' 返工' + s.attempts : '') + ' |');
    L.push('');
  }
  if (v.loose_tasks.length) L.push('流水线外任务: ' + v.loose_tasks.map((t) => t.id + '=' + t.status).join(', '));
  L.push('待用户处理: ' + (v.awaiting_user.length ? v.awaiting_user.map((x) => (x.kind === 'plan' ? '批准计划 ' + x.workflow : x.kind === 'paused' ? '恢复 ' + x.workflow : '审核 ' + x.task)).join('；') : '无'));
  L.push('');
  if (v.decisions.length) {
    L.push('最近决定:');
    for (const d of v.decisions.slice(-5)) L.push('- #' + d.seq + ' ' + d.decision + ' ' + (d.task || d.workflow || '') + ' ' + (d.quote ? '「' + d.quote + '」' : d.note));
  }
  return { ok: true, room: v.room, markdown: L.join('\n') + '\n', awaiting_user: v.awaiting_user, workflows: v.workflows };
}

// 交接卡：host复制给被指派harness的一段话，告诉它这一阶段做什么、怎么交、交完停。
export function handoff(opts) {
  const room = assertRoomId(opts.room);
  const v = workflowView({ room });
  let stage = null;
  for (const wf of v.workflows) for (const s of wf.stages) if (s.id.toLowerCase() === String(opts.task).toLowerCase()) stage = s;
  if (!stage) fail('E_TASK_NOT_FOUND', 'workflow里没有阶段: ' + opts.task);
  const L = [];
  L.push('# 任务交接卡 · ' + stage.id + ' ' + stage.title);
  L.push('');
  L.push('房间 room = ' + room + '（所有hroom工具的room参数都显式填这个值）');
  L.push('指派 assignee = ' + stage.assignee + '；当前阶段状态 = ' + stage.status + ' / ' + (PHASE_LABEL[stage.phase] || stage.phase));
  L.push('');
  L.push('只通过hroom MCP工具按顺序做，做完第5步立刻停止：');
  L.push('1. task_get（room, task=' + stage.id + '）读完整任务，读 desc、acceptance、required_artifacts、inputs。');
  L.push('2. task_claim（room, task=' + stage.id + '）。');
  L.push('3. 每个必需产物用put（room, task=' + stage.id + ', role=deliverable, name=<文件名>, content=<正文>）：' + (stage.required_artifacts.join('、') || '（见acceptance）'));
  if (stage.inputs && stage.inputs.length) L.push('   输入（用get按artifact读取）：' + stage.inputs.map((x) => x.name + '=' + x.artifact_id).join('、'));
  else if (stage.required_inputs.length) L.push('   输入未齐（' + stage.required_inputs.join('、') + '），claim会失败则停下报告host。');
  L.push('4. task_submit（room, task=' + stage.id + '，artifacts=第3步返回的全部artifact id，summary=一句话）。');
  L.push('5. send（room, to=dsh-lead, intent=submitted, text=提交了什么+artifact id），然后结束本轮；不要常驻wait，不要替自己验收。');
  L.push('');
  L.push('验收标准: ' + (taskText(v, stage.id, 'acceptance') || '（见任务desc）'));
  L.push('禁止: 调用task_accept/task_reject、改他人产物、绕过MCP用shell写房间、输出任何nonce/token。');
  return { ok: true, room, task: stage.id, markdown: L.join('\n') + '\n', stage };
}

function taskText(view, id, field) {
  const { state } = load(view.room);
  return state.tasks[id] ? String(state.tasks[id][field] || '') : '';
}



export function board(opts) {
  const room = assertRoomId(opts.room);
  const { state } = load(room);
  const lines = [];
  lines.push('# ' + room);
  lines.push('');
  lines.push('- 状态: ' + state.room.state);
  lines.push('- host: ' + state.room.host);
  lines.push('- 最后序号: ' + state.last_seq);
  lines.push('');
  lines.push('## 成员');
  lines.push('');
  lines.push('| 成员 | harness | 角色 | 在线 | 任务 |');
  lines.push('|---|---|---|---|---|');
  for (const m of Object.values(state.members)) lines.push('| ' + m.id + ' | ' + m.harness + ' | ' + m.role + ' | ' + (m.active ? '是' : '否') + ' | ' + (m.task || '') + ' |');
  lines.push('');
  lines.push('## 任务');
  lines.push('');
  lines.push('| 任务 | 状态 | owner | 产物 | 标题 |');
  lines.push('|---|---|---|---|---|');
  for (const t of Object.values(state.tasks)) lines.push('| ' + t.id + ' | ' + t.status + ' | ' + (t.owner || '') + ' | ' + t.artifacts.length + ' | ' + String(t.title).replace(/\|/g, '/') + ' |');
  lines.push('');
  lines.push('## 产物');
  lines.push('');
  lines.push('| ID | 任务 | 角色 | 状态 | 字节 | 路径 |');
  lines.push('|---|---|---|---|---|---|');
  for (const a of Object.values(state.artifacts)) lines.push('| ' + a.id + ' | ' + a.task + ' | ' + a.role + ' | ' + a.status + ' | ' + a.bytes + ' | ' + a.path + ' |');
  return { ok: true, room, markdown: lines.join('\n') + '\n' };
}

export function nextUp(opts) {
  const v = workflowView({ room: opts.room });
  const items = [];
  for (const wf of v.workflows) {
    if (!wf.approved) items.push({ workflow: wf.id, kind: 'plan_approval', who: 'user（host代录 hroom decide --workflow ' + wf.id + ' --decision approve --quote <原话>）' });
    if (wf.paused) items.push({ workflow: wf.id, kind: 'paused', who: 'user（resume）' });
    for (const s of wf.stages) {
      if (s.phase === 'ready') items.push({ workflow: wf.id, task: s.id, kind: 'handoff', who: s.assignee, how: 'hroom handoff --room ' + v.room + ' --task ' + s.id, card: handoff({ room: v.room, task: s.id }).markdown });
      else if (s.phase === 'awaiting_user') items.push({ workflow: wf.id, task: s.id, kind: 'user_review', who: 'user（看产物后 hroom decide --task ' + s.id + ' --decision approve|reject|revise --quote <原话>）' });
      else if (s.phase === 'awaiting_accept') items.push({ workflow: wf.id, task: s.id, kind: 'host_accept', who: v.host });
      else if (s.phase === 'running') items.push({ workflow: wf.id, task: s.id, kind: 'running', who: s.owner });
      else if (s.phase === 'rework') items.push({ workflow: wf.id, task: s.id, kind: 'rework', who: s.assignee, how: 'hroom handoff --room ' + v.room + ' --task ' + s.id });
      else if (s.phase === 'waiting_upstream') items.push({ workflow: wf.id, task: s.id, kind: 'waiting_upstream', who: null, waits: s.depends_on });
    }
  }
  const L = [];
  L.push('# 下一步 · ' + v.room);
  if (!items.length) L.push('（没有待办阶段）');
  for (const it of items) L.push('- [' + it.kind + '] ' + (it.task || it.workflow || '') + ' → ' + (it.who || '-') + (it.waits ? '（等 ' + it.waits.join(',') + '）' : '') + (it.how ? '  ' + it.how : ''));
  for (const it of items) if (it.card) L.push('\n' + it.card);
  return { ok: true, room: v.room, items, markdown: L.join('\n') + '\n' };
}

export function list(opts) {
  const rooms = listRooms();
  return { ok: true, home: homeDir(), rooms };
}

export function doctor(opts) {
  const checks = [];
  const nodeMajor = Number(process.versions.node.split('.')[0]);
  checks.push({ name: 'node', ok: nodeMajor >= 22, value: process.versions.node, need: '>=22' });
  const home = homeDir();
  let homeOk = false;
  try { ensureDir(home); const probe = path.join(home, '.write-probe-' + process.pid); fs.writeFileSync(probe, 'ok'); fs.unlinkSync(probe); homeOk = true; } catch (e) { homeOk = false; }
  checks.push({ name: 'home_writable', ok: homeOk, value: home });
  checks.push({ name: 'rooms_dir', ok: fs.existsSync(path.join(home, 'rooms')), value: path.join(home, 'rooms') });
  if (typeof fs.statfsSync === 'function') {
    try {
      const st = fs.statfsSync(home);
      const freeGb = (Number(st.bavail) * Number(st.bsize)) / 1e9;
      checks.push({ name: 'home_space', ok: freeGb >= 5, value: freeGb.toFixed(2) + ' GB', need: '>=5 GB' });
    } catch (e) {
      checks.push({ name: 'home_space', ok: false, value: home, error: e.code || e.message, need: '>=5 GB' });
    }
  }
  if (opts.room) {
    try {
      const { events, state } = load(opts.room);
      const chain = verifyChain(events);
      checks.push({ name: 'room', ok: true, value: opts.room, state: state.room.state });
      checks.push({ name: 'log_chain', ok: chain.ok, value: chain.count + ' events' });
    } catch (e) {
      checks.push({ name: 'room', ok: false, value: opts.room, error: e.code || e.message });
    }
  }
  return { ok: checks.every((c) => c.ok), checks, version: VERSION, home };
}

export function renderReport(state, opts = {}) {
  const closedAt = opts.closedAt || (state.room.report && state.room.report.closed_at) || state.room.closed_at || 'unknown';
  const forced = !!opts.forced;
  const unacked = (opts.unacked || []).slice().sort();
  const lines = [];
  lines.push('# HarnessRoom REPORT');
  lines.push('');
  lines.push('- 房间: ' + state.room.id);
  lines.push('- host: ' + state.room.host);
  lines.push('- 关闭时间: ' + closedAt);
  lines.push('- 关闭方式: ' + (forced ? 'force（存在未确认成员）' : '全员确认'));
  if (unacked.length) lines.push('- 未确认成员: ' + unacked.join(', '));
  lines.push('- 最后序号: ' + state.last_seq);
  if (state.room.brief) lines.push('- 简报: ' + state.room.brief.path + ' ' + state.room.brief.sha256);
  lines.push('');
  lines.push('## 任务');
  lines.push('');
  lines.push('| 任务 | 状态 | owner | 交付产物数 |');
  lines.push('|---|---|---|---|');
  for (const t of Object.values(state.tasks)) lines.push('| ' + t.id + ' | ' + t.status + ' | ' + (t.owner || '') + ' | ' + t.artifacts.length + ' |');
  lines.push('');
  const arts = Object.values(state.artifacts);
  const finalArts = arts.filter((a) => a.status === 'accepted' && a.role === 'deliverable');
  lines.push('## 已验收终稿');
  lines.push('');
  if (!finalArts.length) {
    lines.push('（无）');
  } else {
    lines.push('| ID | 任务 | sha256 | 字节 | 终稿路径 |');
    lines.push('|---|---|---|---|---|');
    for (const a of finalArts) lines.push('| ' + a.id + ' | ' + a.task + ' | ' + a.sha256 + ' | ' + a.bytes + ' | ' + (a.final_path || a.path) + ' |');
  }
  lines.push('');
  const others = arts.filter((a) => !(a.status === 'accepted' && a.role === 'deliverable'));
  lines.push('## 未验收/中间产物（不计入交付）');
  lines.push('');
  if (!others.length) {
    lines.push('（无）');
  } else {
    lines.push('| ID | 任务 | 角色 | 状态 | sha256 | 字节 | 路径 |');
    lines.push('|---|---|---|---|---|---|---|');
    for (const a of others) lines.push('| ' + a.id + ' | ' + a.task + ' | ' + a.role + ' | ' + a.status + ' | ' + a.sha256 + ' | ' + a.bytes + ' | ' + (a.final_path || a.path) + ' |');
  }
  lines.push('');
  const cancelled = Object.values(state.tasks).filter((t) => t.status === 'cancelled');
  lines.push('## 取消任务');
  lines.push('');
  if (!cancelled.length) {
    lines.push('（无）');
  } else {
    for (const t of cancelled) lines.push('- ' + t.id + ': ' + t.title);
  }
  lines.push('');
  lines.push('## 决策');
  lines.push('');
  if (!state.decisions.length) lines.push('（无）');
  for (const d of state.decisions) lines.push('- ' + d.topic + ': ' + d.decision + (d.rationale ? '（' + d.rationale + '）' : ''));
  return lines.join('\n') + '\n';
}
export async function spawnStub(opts) {
  fail('E_UNSUPPORTED', 'spawn在staging原型中未启用', '先完成P2适配器与真实探针，再开启自动拉起');
}
