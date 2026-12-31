import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  VERSION, PROTOCOL, fail, homeDir, roomDir, assertRoomId, assertMember,
  nowIso, sha256, ensureDir, readState, within, readJson, unlinkQuiet, writeJsonAtomic,
} from './core.mjs';
import { requireBoundNonce, memberOnline } from './ops.mjs';

// v0.9 席位（seat）：把成员身份 {room, member, harness, role, nonce} 留在room host上，
// 成员设备只凭既有ssh密钥接入：ssh <hub> hroom-seat <room> <member>。nonce不出host，不开端口，不另起通道。
export const SEAT_KIND = 'ssh';
const REPO_DIR = path.resolve(import.meta.dirname, '..');
const CROSS_DEVICE_GUIDE_PATH = path.join(REPO_DIR, 'docs', 'CROSS_DEVICE_GUIDE.md');
const KIT_FILES = [
  'invite.json', 'JOIN.md', 'prompt.md', 'mcp-config.generic.json', 'hroom-remote.ps1', 'hroom-remote.sh',
  'dsh-mcp-bundle/package.json', 'dsh-mcp-bundle/cordis.patch.yml', 'dsh-mcp-bundle/docs/DETAIL.md',
  'dsh-mcp-bundle/icon.svg', 'dsh-mcp-bundle/locale/en.json', 'dsh-mcp-bundle/locale/zh-CN.json',
];
const SSH_OPTIONS = ['-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', '-o', 'ServerAliveInterval=30', '-o', 'ServerAliveCountMax=3'];

export function seatsDir() { return path.join(homeDir(), 'seats'); }

export function seatPath(room, member) {
  return path.join(seatsDir(), assertRoomId(room), assertMember(member) + '.json');
}

// 席位在房间 invites/<member>..json 留一条公开记录（seat:true，无nonce），与一次性邀请共用台账位置。
export function seatInviteRecord(room, member) {
  const p = path.resolve(roomDir(room), 'invites', assertMember(member) + '.json');
  if (!within(roomDir(room), p)) fail('E_PATH_ESCAPE', '路径越出房间目录', '只允许房间内相对路径');
  return p;
}

export function loadSeat(room, member) { return readJson(seatPath(room, member), null); }

function daysOf(v) {
  const n = v === undefined || v === true ? 7 : Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 90) fail('E_USAGE', '--days 必须是1到90的整数: ' + v, '席位默认7天过期，到期由host续期');
  return n;
}

export function assertHub(v) {
  const s = String(v === undefined || v === true ? '' : v).trim();
  if (!/^[A-Za-z0-9_.@-]{1,80}$/.test(s)) fail('E_HUB', '--hub 必须是ssh别名或 user@host: ' + v, '端口、密钥写在 ~/.ssh/config；示例：yuntun 或 dsh@47.99.175.169');
  return s;
}

export function assertHubHome(v) {
  const s = String(v === undefined || v === true ? '' : v).trim();
  if (!/^\/[A-Za-z0-9_./-]{1,200}$/.test(s) || s.includes('..')) fail('E_HUB_HOME', '--hub-home 必须是host上的绝对路径（只含字母数字/_./-）: ' + v, '例如 /home/dsh/harnessroom-home；或把HROOM_HOME写进host上的hroom-seat包装脚本后省略本项');
  return s;
}

export function remoteCommand(room, member, hubHome) {
  return (hubHome ? 'HROOM_HOME=' + hubHome + ' ' : '') + 'hroom-seat ' + room + ' ' + member;
}

// 成员设备执行的ssh参数：ssh [选项] <hub> <远端命令>
export function sshArgs(hub, room, member, hubHome) {
  return [...SSH_OPTIONS, hub, remoteCommand(room, member, hubHome)];
}

export function shQuote(s) {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(s) ? s : "'" + String(s).replace(/'/g, "'\\''") + "'";
}

function writePrivateJson(p, obj) {
  ensureDir(path.dirname(p));
  const tmp = p + '.tmp-' + process.pid + '-' + crypto.randomBytes(3).toString('hex');
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  try { fs.chmodSync(tmp, 0o600); } catch (_) {}
  try { fs.renameSync(tmp, p); } catch (_) { fs.rmSync(p, { force: true }); fs.renameSync(tmp, p); }
}

function writeText(p, text) {
  ensureDir(path.dirname(p));
  fs.writeFileSync(p, text.endsWith('\n') ? text : text + '\n', 'utf8');
}

function hostChecks(opts) {
  const room = assertRoomId(opts.room);
  const host = assertMember(opts.host);
  const member = assertMember(opts.member);
  const { state } = readState(room);
  if (!state.room.id) fail('E_ROOM_NOT_FOUND', '房间不存在: ' + room);
  if (state.room.host !== host) fail('E_NOT_HOST', '只有host可以管理席位', 'host是' + state.room.host);
  requireBoundNonce(room, host);
  return { room, host, member, state };
}

function inviteRecordOf(seat, kitDir) {
  return {
    member: seat.member, harness: seat.harness, role: seat.role, host: seat.host, room: seat.room,
    seat: true, nonce_sha256: seat.nonce_sha256, hub: seat.hub, hub_home: seat.hub_home,
    created_at: seat.created_at, expires_at: seat.expires_at, kit_dir: kitDir || null,
  };
}

function publicSeat(seat, extra) {
  return Object.assign({
    ok: true, kind: SEAT_KIND, room: seat.room, member: seat.member, harness: seat.harness, role: seat.role, host: seat.host,
    hub: seat.hub || null, hub_home: seat.hub_home || null, created_at: seat.created_at, expires_at: seat.expires_at,
    expired: Date.parse(seat.expires_at) < Date.now(), nonce_sha256: seat.nonce_sha256, seat: seatPath(seat.room, seat.member),
  }, extra || {});
}

function mintSeat(fields, prev) {
  const nonce = crypto.randomBytes(16).toString('hex');
  const seat = {
    protocol: PROTOCOL, version: VERSION, kind: SEAT_KIND,
    room: fields.room, member: fields.member, host: fields.host,
    harness: fields.harness, role: fields.role,
    hub: fields.hub || (prev && prev.hub) || null,
    hub_home: fields.hubHome !== undefined && fields.hubHome !== null ? fields.hubHome : (prev && prev.hub_home) || null,
    created_by: fields.host, created_at: nowIso(), expires_at: new Date(Date.now() + fields.days * 86400000).toISOString(),
    nonce, nonce_sha256: sha256(nonce),
  };
  if (prev) seat.renewed_from = prev.nonce_sha256;
  return seat;
}

export async function addSeat(opts) {
  const { room, host, member, state } = hostChecks(opts);
  const harness = String(opts.harness || 'unknown');
  const role = String(opts.role || 'worker');
  const days = daysOf(opts.days);
  const hub = opts.hub !== undefined && opts.hub !== true ? assertHub(opts.hub) : null;
  const hubHome = opts.hubHome !== undefined && opts.hubHome !== true ? assertHubHome(opts.hubHome) : null;
  if (state.room.state !== 'open') fail('E_ROOM_STATE', '房间不在open状态，不能发席位', '等房间重新open或换房间');
  if (memberOnline(state, room, member)) fail('E_MEMBER_ACTIVE', '成员已在线: ' + member, '换一个成员ID，或等其leave后再发席位');
  const file = seatPath(room, member);
  const prev = loadSeat(room, member);
  if (prev && !opts.force) fail('E_SEAT_EXISTS', '席位已存在: ' + file, '续期用 hroom seat renew；重发加 --force（旧nonce在下一次join时作废）');
  const rec = seatInviteRecord(room, member);
  if (!prev && fs.existsSync(rec) && !opts.force) fail('E_INVITE_EXISTS', '该成员已有未消费的加入邀请: ' + member, '先消费或删除旧邀请，或加 --force 覆盖');
  const seat = mintSeat({ room, member, host, harness, role, days, hub, hubHome }, prev);
  writePrivateJson(file, seat);
  writeJsonAtomic(rec, inviteRecordOf(seat, null));
  return publicSeat(seat, { created: !prev, invite_record: rec });
}

export async function renewSeat(opts) {
  const { room, host, member, state } = hostChecks(opts);
  const prev = loadSeat(room, member);
  if (!prev) fail('E_SEAT_NOT_FOUND', '席位不存在: ' + member, '先执行 hroom seat add');
  if (memberOnline(state, room, member)) fail('E_MEMBER_ACTIVE', '成员在线时不能续期（换nonce会断开在线连接）: ' + member, '等其leave或断线后再续');
  const days = daysOf(opts.days);
  const seat = mintSeat({ room, member, host, harness: prev.harness, role: prev.role, days, hub: prev.hub, hubHome: prev.hub_home }, prev);
  seat.created_at = prev.created_at;
  seat.renewed_at = nowIso();
  const file = seatPath(room, member);
  writePrivateJson(file, seat);
  const rec = seatInviteRecord(room, member);
  const kitRec = readJson(rec, null);
  writeJsonAtomic(rec, inviteRecordOf(seat, kitRec && kitRec.kit_dir));
  return publicSeat(seat, { renewed: true, invite_record: rec });
}

// remove只阻止新连接；在线成员照常工作，离开后无法再连（旧nonce已随席位文件删除而失效）。
export async function removeSeat(opts) {
  const { room, host, member } = hostChecks(opts);
  const file = seatPath(room, member);
  const existed = fs.existsSync(file);
  if (existed) fs.rmSync(file, { force: true });
  const rec = seatInviteRecord(room, member);
  let inviteRemoved = false;
  try {
    const r = readJson(rec, null);
    if (r && r.seat === true) { unlinkQuiet(rec); inviteRemoved = true; }
  } catch (_) {}
  return { ok: true, room, member, host, seat: file, removed: existed, invite_removed: inviteRemoved, note: 'remove只阻止新连接；在线成员照常工作，离开后无法再连' };
}

export function listSeats(opts) {
  const o = opts || {};
  const dir = seatsDir();
  const out = [];
  if (fs.existsSync(dir)) {
    for (const room of fs.readdirSync(dir).sort()) {
      if (o.room && room !== o.room) continue;
      const rd = path.join(dir, room);
      if (!fs.statSync(rd).isDirectory()) continue;
      for (const f of fs.readdirSync(rd).sort()) {
        if (!f.endsWith('.json')) continue;
        let s;
        try { s = JSON.parse(fs.readFileSync(path.join(rd, f), 'utf8')); } catch (_) { continue; }
        if (!s || s.kind !== SEAT_KIND || !s.member) continue;
        let active = null;
        try { active = !!readState(room).members[s.member]?.active; } catch (_) {}
        out.push(publicSeat(s, { active }));
      }
    }
  }
  return { ok: true, home: homeDir(), seats: out };
}

const BUNDLE_ICON = [
  '<svg xmlns="http://www.w3.org/2000/svg" width="36" height="36" viewBox="0 0 36 36">',
  '  <rect x="3" y="8" width="14" height="20" rx="3" fill="#247bbf"/>',
  '  <rect x="19" y="8" width="14" height="20" rx="3" fill="#247bbf"/>',
  '  <path d="M12 18h12M19 13l5 5-5 5" stroke="#fff" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/>',
  '</svg>',
].join('\n');

function adapterOf(harness) {
  return harness === 'dsh' ? 'dsh' : harness === 'antigravity' ? 'antigravity' : harness === 'codex' ? 'codex' : 'generic';
}

function sshJoinMd(o) {
  const sshLine = 'ssh ' + o.args.map(shQuote).join(' ');
  const L = [
    '# 加入 HarnessRoom（跨设备席位）：' + o.room,
    '',
    '- 成员：' + o.member,
    '- harness：' + o.harness + '（适配：' + o.adapter + '）',
    '- hub（ssh目标，room host所在机器）：' + o.hub + (o.hubHome ? '，数据根 ' + o.hubHome : ''),
    '- 席位命令：' + o.remote,
    '- 有效期：' + o.expiresAt,
    '- 套件目录（成员设备）：' + o.kitDir,
    '',
    '## 这个套件是什么',
    '',
    '房间日志、文件和成员nonce都留在hub上；本套件不含任何凭据。成员设备只需要一把能登录hub的ssh密钥。每次连接，hub上的启动器 hroom-seat 读取席位文件、注入身份变量、拉起 hroom MCP（或一次性CLI），JSON-RPC 走 ssh 的 stdin/stdout。不开端口、不另起通道。',
    '',
    '## 第0步：自检（任何harness都先做）',
    '',
    '    ' + sshLine + ' --check',
    '',
    '退出码0并打印席位JSON（不含nonce）即通。首次连接若提示确认host key，先手动执行一次 ssh ' + o.hub + ' true 并核对指纹。',
    '',
  ];
  if (o.adapter === 'dsh') {
    L.push('## DSH：用配置型bundle接入',
      '',
      '1. 把 dsh-mcp-bundle/ 目录整个放到DSH进程能读到的位置（任意目录；不要放进数据根或房间目录）。',
      '2. 打开其中的 cordis.patch.yml 核对：command 是 ssh，args 末尾两项是 hub 与席位命令。',
      '3. 由DSH会话安装该bundle（plugin_manager：list_bundles → install_bundle，或设置里的插件入口）。这是profile级改动，需要宿主批准。',
      '4. 新开会话，工具列表里应出现 mcp__hroom__join 等工具；先调用 join（room 填 ' + o.room + '），再调用 status 核对身份。',
      '5. 退出：plugin_manager remove_bundle。本套件目录可随时删除（不含凭据）。',
      '',
      '注意：DSH会清洗传给MCP子进程的环境变量，ssh必须靠 ~/.ssh/config 里的 IdentityFile 或默认密钥文件登录，不能依赖ssh-agent的环境变量（⚠️待复核）。',
      '');
  } else if (o.adapter === 'antigravity') {
    L.push('## Gemini Antigravity：注册stdio MCP',
      '',
      '    agy mcp add --type stdio hroom -- ' + sshLine,
      '',
      '移除：',
      '',
      '    agy mcp remove hroom',
      '',
      'flags 必须放在名字之前；新开 Antigravity 会话后调用 hroom 的 join（room 填 ' + o.room + '）。',
      '');
  } else if (o.adapter === 'codex') {
    L.push('## Codex：注册stdio MCP',
      '',
      '    codex mcp add hroom -- ' + sshLine,
      '',
      '移除：',
      '',
      '    codex mcp remove hroom',
      '',
      '新开 Codex 会话后调用 hroom 的 join（room 填 ' + o.room + '）。',
      '');
  } else {
    L.push('## 其他harness：合并MCP配置',
      '',
      '把 mcp-config.generic.json 里的 mcpServers.hroom 合并进该harness的MCP配置（stdio，command 是 ssh）；新会话后调用 hroom 的 join（room 填 ' + o.room + '）。',
      '');
  }
  L.push('## 没有MCP能力时：一次性CLI',
    '',
    'PowerShell（Windows）：',
    '',
    '    .\\hroom-remote.ps1 status --room ' + o.room,
    '    .\\hroom-remote.ps1 join --room ' + o.room + ' --member ' + o.member + ' --json',
    '    .\\hroom-remote.ps1 send --room ' + o.room + ' --to ' + o.host + ' --text "已就位"',
    '',
    'sh（Linux / macOS）：',
    '',
    '    ./hroom-remote.sh wait --room ' + o.room + ' --timeout 5',
    '',
    '## 规则',
    '',
    '- 同一席位同一时间只保持一个连接（MCP或CLI）；重连时启动器会替换自己残留的旧进程。',
    '- 不把hub的私钥、ssh配置或席位文件内容贴进房间。',
    '- 断线即进程结束；重连后 join 会写 member.rejoined，游标不丢。',
    '- 过期或被移除后连接会被拒绝，让host续期（hroom seat renew）。',
    '',
    '## 常见问题',
    '',
    '- 退出码3 E_SEAT_NOT_FOUND：席位未建或已删 → host 执行 hroom seat add。',
    '- 退出码4 E_SEAT_EXPIRED → host 执行 hroom seat renew。',
    '- join 报 E_MEMBER_ACTIVE：旧连接没有按时退出 → 稍后重连；仍不行让host在数据根所在机器结束旧进程。',
    '- PowerShell 里中文乱码：加 --json 看结构，或先执行 chcp 65001。',
    '- 更多背景与host侧步骤见 docs/CROSS_DEVICE_GUIDE.md。',
    '');
  return L.join('\n');
}

function sshPromptMd(o) {
  return [
    '# HarnessRoom 代表任务（跨设备席位）',
    '',
    '你是 ' + o.member + '，代表 ' + o.harness + ' 经hub席位加入 HarnessRoom 房间 ' + o.room + '。',
    '',
    '## 第一步',
    '调用 hroom MCP 的 join，room 填 ' + o.room + '（HROOM_ROOM 已锁定，不能填其他房间）。没有MCP时用套件里的 hroom-remote 包装执行 join --room ' + o.room + ' --member ' + o.member + ' --json。',
    '',
    '## 工作循环',
    '1. 调用 wait，timeout 用 25，按 to=me 只取定向消息；返回 blocked_by 时，先用不带 to=me、不抬高 after 的普通 wait 消费并 ack，再回到 wait(to=me)。',
    '2. 收到任务：先 task_get 看验收口径，task_claim，put 产物，task_submit。',
    '3. send 只发短消息（≤2KB）；大内容先 put 再发 artifact_id。',
    '4. 每批处理完 ack 对应 token；不要跳过未消费的广播。',
    '5. 收到 room.closing：完成手头工作、report、ack closing。',
    '',
    '## 边界',
    '- 只经 hroom MCP（或 hroom-remote 包装）读写房间；不要另开通道。',
    '- 不把席位文件内容、ssh 配置、本机凭据写进消息或报告。',
    '- 不替其他成员做决定；有歧义先 send 问 host。',
    '- 工作结束或收到 close 后停止循环，不常驻值守。',
    '',
  ].join('\n');
}

function remotePs1(o) {
  return [
    '# HarnessRoom 跨设备席位包装（成员设备，Windows PowerShell 5.1+）。本文件不含任何凭据。',
    '# 用法：.\\hroom-remote.ps1 <hroom子命令与参数>        例：.\\hroom-remote.ps1 status --room ' + o.room,
    'param([Parameter(ValueFromRemainingArguments = $true)][string[]]$Rest)',
    '$ErrorActionPreference = \'Stop\'',
    'try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}',
    '$hub = \'' + o.hub + '\'',
    '$seatCommand = \'' + o.remote + '\'',
    '$parts = @($seatCommand, \'--\') + @(foreach ($a in $Rest) {',
    '  $s = [string]$a',
    '  if ($s -match \'[^A-Za-z0-9_./:=@%+,\\-]\') { "\'" + ($s -replace "\'", "\'\\\'\'") + "\'" } else { $s }',
    '})',
    'ssh ' + o.sshOptions.map(shQuote).join(' ') + ' $hub ($parts -join \' \')',
    'exit $LASTEXITCODE',
    '',
  ].join('\n');
}

function remoteSh(o) {
  const SED = String.fromCharCode(92).repeat(4) + "''";   // sed 替换串：关闭引号、转义引号、重开引号
  return [
    '#!/bin/sh',
    '# HarnessRoom 跨设备席位包装（成员设备，POSIX sh）。本文件不含任何凭据。',
    '# 用法：./hroom-remote.sh <hroom子命令与参数>        例：./hroom-remote.sh wait --room ' + o.room + ' --timeout 5',
    'hub=\'' + o.hub + '\'',
    'seat_command=\'' + o.remote + '\'',
    'q() { for a in "$@"; do printf "\'%s\' " "$(printf \'%s\' "$a" | sed "s/\'/' + SED + '/g")"; done; }',
    'exec ssh ' + o.sshOptions.map(shQuote).join(' ') + ' "$hub" "$seat_command -- $(q "$@")"',
    '',
  ].join('\n');
}

// 由 createInvite(kind=ssh) 调用：先建席位，再生成不含凭据的成员套件。
export async function createSshInvite(opts) {
  const room = assertRoomId(opts.room);
  const host = assertMember(opts.host);
  const member = assertMember(opts.member);
  const harness = String(opts.harness || 'unknown');
  const role = String(opts.role || 'worker');
  const hub = assertHub(opts.hub);
  const hubHome = opts.hubHome ? assertHubHome(opts.hubHome) : null;
  const home = homeDir();
  let kitDir = opts.out ? path.resolve(String(opts.out)) : path.join(home, 'invites', room, member + '-ssh');
  if (within(roomDir(room), kitDir)) fail('E_INVITE_PATH', '席位套件不能放进房间目录', '放在房间外的invites目录');
  if (kitDir === path.resolve(home) || kitDir === path.parse(kitDir).root) fail('E_INVITE_PATH', '席位套件目录不能是数据根或盘根');
  if (fs.existsSync(kitDir)) {
    if (!opts.force) fail('E_INVITE_EXISTS', '席位套件目录已存在: ' + kitDir, '换目录，或加 --force 覆盖');
    fs.rmSync(kitDir, { recursive: true, force: true });
  }
  await addSeat({ room, host, member, harness, role, days: opts.days, force: opts.force, hub, hubHome });
  const seat = loadSeat(room, member);
  const args = sshArgs(hub, room, member, hubHome);
  const adapter = adapterOf(harness);
  const remote = remoteCommand(room, member, hubHome);
  const o = { room, host, member, harness, adapter, hub, hubHome, kitDir, args, remote, expiresAt: seat.expires_at, sshOptions: SSH_OPTIONS };
  ensureDir(kitDir);
  const info = {
    protocol: PROTOCOL, version: VERSION, kind: SEAT_KIND, room, member, harness, role, host, adapter,
    hub, hub_home: hubHome, seat_command: remote, ssh_args: ['ssh', ...args],
    created_at: seat.created_at, expires_at: seat.expires_at, nonce_sha256: seat.nonce_sha256,
    seat_on_hub: seatPath(room, member), kit_dir: kitDir, kit_files: [...KIT_FILES],
  };
  const files = {
    'invite.json': JSON.stringify(info, null, 2),
    'JOIN.md': sshJoinMd(o),
    'prompt.md': sshPromptMd(o),
    'mcp-config.generic.json': JSON.stringify({ mcpServers: { hroom: { command: 'ssh', args } } }, null, 2),
    'hroom-remote.ps1': remotePs1(o),
    'hroom-remote.sh': remoteSh(o),
    'dsh-mcp-bundle/package.json': JSON.stringify({
      name: '@local/hroom-mcp', version: VERSION, private: true, type: 'module',
      exports: { './locale/*.json': './locale/*.json', './icon': './icon.svg' },
      files: ['cordis.patch.yml', 'locale/*.json', 'docs', 'icon.svg'],
      dsh: { bundle: { patch: './cordis.patch.yml' } },
    }, null, 2),
    'dsh-mcp-bundle/cordis.patch.yml': [
      '- insert:', '    - id: hroom-mcp', "      name: '@deepseek-ai/dsh-mcp-client'", '      config:',
      '        serverName: hroom', '        transport: stdio', '        command: ssh', '        args:',
      ...args.map((a) => '          - ' + JSON.stringify(a)),
      '        failOnStartupError: true', '',
    ].join('\n'),
    'dsh-mcp-bundle/docs/DETAIL.md': [
      '# HarnessRoom MCP（跨设备席位）', '',
      '经ssh连接room host上的 hroom-seat 启动器，把 hroom 的 MCP 工具（join / wait / send / task_* / put / get 等）接进本DSH。',
      '套件不含任何凭据：成员身份（nonce）留在hub的席位文件里，本机只需要能登录hub的ssh密钥。', '',
      '- 自检：ssh ' + hub + ' ' + remote + ' --check',
      '- 续期、移除席位：由host执行 hroom seat renew / remove。',
      '- 安装本bundle是profile级改动，需要宿主批准；移除用 plugin_manager remove_bundle。', '',
    ].join('\n'),
    'dsh-mcp-bundle/icon.svg': BUNDLE_ICON,
    'dsh-mcp-bundle/locale/en.json': JSON.stringify({ meta: { title: 'HarnessRoom MCP (cross-device seat)', description: 'Connects to a HarnessRoom room on a hub machine over ssh; no credential is stored on this device.', detail: 'docs/DETAIL.md' } }, null, 2),
    'dsh-mcp-bundle/locale/zh-CN.json': JSON.stringify({ meta: { title: 'HarnessRoom MCP（跨设备席位）', description: '经ssh连接hub机器上的HarnessRoom房间；本设备不保存任何凭据。', detail: 'docs/DETAIL.md' } }, null, 2),
  };
  for (const [rel, text] of Object.entries(files)) writeText(path.join(kitDir, ...rel.split('/')), text);
  const rec = seatInviteRecord(room, member);
  writeJsonAtomic(rec, inviteRecordOf(seat, kitDir));
  return {
    ok: true, kind: SEAT_KIND, room, member, harness, role, adapter, host,
    kit_dir: kitDir, kit_files: [...KIT_FILES], join_doc: path.join(kitDir, 'JOIN.md'), prompt: path.join(kitDir, 'prompt.md'),
    config: path.join(kitDir, 'mcp-config.generic.json'),
    nonce_sha256: seat.nonce_sha256, expires_at: seat.expires_at,
    mcp_server: 'hroom', mcp_command: ['ssh', ...args],
    seat: seatPath(room, member), seat_on_hub: seatPath(room, member), hub, hub_home: hubHome,
    check_command: 'ssh ' + args.map(shQuote).join(' ') + ' --check',
    invite_record: rec, guide: CROSS_DEVICE_GUIDE_PATH,
  };
}
