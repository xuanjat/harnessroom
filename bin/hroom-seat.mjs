#!/usr/bin/env node
// v0.9 席位启动器：在room host（hub）上运行，由成员设备经ssh调用：ssh <hub> hroom-seat <room> <member>
//   hroom-seat <room> <member> [--check]                   自检：打印席位（不含nonce），退出码0
//   hroom-seat <room> <member> [--task <T1>]               MCP stdio：stdin/stdout 承载 JSON-RPC
//   hroom-seat <room> <member> -- <hroom CLI 参数...>      一次性CLI（例：-- status --room <room> --json）
// 身份变量由本启动器从席位文件注入；成员设备上不保存任何凭据。
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { DEFAULT_HOME } from '../lib/core.mjs';
import { loadSeat, seatPath } from '../lib/seat.mjs';

function die(code, message, hint, exitCode) {
  process.stderr.write(JSON.stringify({ ok: false, code, message, hint: hint || '' }) + '\n');
  process.exit(exitCode);
}

function usage() {
  return [
    'usage: hroom-seat <room> <member> [--check]',
    '       hroom-seat <room> <member> [--task <id>]              # MCP over stdio',
    '       hroom-seat <room> <member> -- <hroom CLI args...>     # one-shot CLI',
    'env:    HROOM_HOME (optional)  data root on this machine; otherwise the OS default',
  ].join('\n');
}

function main() {
  const argv = process.argv.slice(2);
  const sep = argv.indexOf('--');
  const head = sep >= 0 ? argv.slice(0, sep) : argv;
  const cliArgs = sep >= 0 ? argv.slice(sep + 1) : [];
  if (head.includes('-h') || head.includes('--help')) { console.log(usage()); process.exit(0); }
  if (head.length < 2) { console.error(usage()); process.exit(2); }
  const room = String(head[0]);
  const member = String(head[1]);
  let check = false;
  let task = '';
  for (let i = 2; i < head.length; i++) {
    if (head[i] === '--check' && !check) check = true;
    else if (head[i] === '--task' && !task && i + 1 < head.length) task = String(head[++i]);
    else die('E_USAGE', '未知或重复的参数: ' + head[i], usage(), 2);
  }
  const homeEnv = String(process.env.HROOM_HOME || '').trim();
  const home = path.resolve(homeEnv || DEFAULT_HOME);
  process.env.HROOM_HOME = home;
  if (!fs.existsSync(home)) die('E_SEAT_HOME', '数据根不存在: ' + home, '检查 HROOM_HOME 或在host上先执行 hroom doctor', 5);
  let seat = null;
  try { seat = loadSeat(room, member); } catch (e) { die('E_SEAT_NOT_FOUND', '席位不存在: ' + room + '/' + member, '让host执行 hroom seat add', 3); }
  if (!seat || seat.kind !== 'ssh') die('E_SEAT_NOT_FOUND', '席位不存在: ' + room + '/' + member, '让host执行 hroom seat add', 3);
  const publicInfo = { ok: true, kind: 'ssh', room, member, harness: seat.harness, role: seat.role, hub: seat.hub, expires_at: seat.expires_at, nonce_sha256: seat.nonce_sha256, seat: seatPath(room, member) };
  if (Date.parse(seat.expires_at) < Date.now()) die('E_SEAT_EXPIRED', '席位已过期: ' + member + '（' + seat.expires_at + '）', '让host执行 hroom seat renew', 4);
  if (check) { console.log(JSON.stringify(publicInfo, null, 2)); return; }

  // 身份只传给子进程；继承的环境里先剔掉所有 HROOM_*，再注入席位身份。
  const env = {};
  for (const k of Object.keys(process.env)) if (!k.startsWith('HROOM_')) env[k] = process.env[k];
  Object.assign(env, {
    HROOM_HOME: home, HROOM_ROOM: room, HROOM_MEMBER: member,
    HROOM_HARNESS: String(seat.harness || 'unknown'), HROOM_ROLE: String(seat.role || 'worker'),
    HROOM_NONCE: seat.nonce, HROOM_SEAT: '1', HROOM_SOURCE_ROOT: path.join(home, 'rooms', room),
  });
  if (task) env.HROOM_TASK = task;
  const nodeArgs = cliArgs.length ? [path.join(import.meta.dirname, 'hroom.mjs'), ...cliArgs] : [path.join(import.meta.dirname, 'hroom-mcp.mjs')];

  // 降权：以root登录hub时，改以数据根属主身份运行（席位与房间文件都归它）。
  let cmd = process.execPath;
  let pre = [];
  if (typeof process.getuid === 'function' && process.getuid() === 0) {
    let owner;
    try { owner = fs.statSync(home).uid; } catch (_) { die('E_SEAT_OWNER', '读不到数据根属主: ' + home, '检查数据根权限', 5); }
    if (owner !== 0) {
      const name = spawnSync('id', ['-nu', String(owner)], { encoding: 'utf8' }).stdout.trim();
      if (!name) die('E_SEAT_OWNER', '无法解析数据根属主: uid ' + owner, '让数据根属主与登录用户一致', 5);
      cmd = 'runuser';
      pre = ['-u', name, '--', process.execPath];
      const pw = spawnSync('getent', ['passwd', name], { encoding: 'utf8' }).stdout.split(':')[5];
      if (pw) env.HOME = pw;
    }
  }
  const child = spawn(cmd, [...pre, ...nodeArgs], { env, stdio: 'inherit' });
  child.on('error', (e) => die('E_INTERNAL', '启动失败: ' + e.message, '检查 node 与 runuser 是否可用', 1));
  child.on('exit', (code) => { process.exit(code === null ? 1 : code); });
}

main();
