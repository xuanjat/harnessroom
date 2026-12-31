import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { HroomError, fail, homeDir, isHroomError, sleep, VERSION } from './core.mjs';
import * as ops from './ops.mjs';
import { createInvite } from './invite.mjs';
import * as seat from './seat.mjs';
import { exportAll, exportRoom, loadConfig, resolveDeliverablesRoot, setConfig, transcriptOf } from './export.mjs';
import { monitorFile, startServer, stopRunning, stopServer } from './web.mjs';

function parse(argv) {
  const out = { _: [], artifacts: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { out._.push(...argv.slice(i + 1)); break; }
    if (a.startsWith('--')) {
      const raw = a.slice(2);
      const eq = raw.indexOf('=');
      let key;
      let val;
      if (eq >= 0) { key = raw.slice(0, eq); val = raw.slice(eq + 1); }
      else { key = raw; val = undefined; }
      if (val === undefined && i + 1 < argv.length && !argv[i + 1].startsWith('--')) { val = argv[i + 1]; i++; }
      if (val === undefined) val = true;
      if (key === 'artifact') out.artifacts.push(String(val));
      else out[key] = val;
    } else {
      out._.push(a);
    }
  }
  return out;
}

function usage() {
  return [
    'HarnessRoom CLI ' + VERSION,
    '',
    'hroom up --slug <slug> --host <member> [--brief <file>] [--json]',
    'hroom join --room <id> --member <member> --harness <h> [--role worker] [--json]',
    'hroom send --room <id> --from <member> (--text <s> | --artifact <id>) [--to <m|*>] [--json]',
    'hroom wait --room <id> --member <m> [--after <seq>] [--timeout 25] [--json]',
    'hroom ack --room <id> --member <m> (--token <t> | --closing <seq>) [--json]',
    'hroom task add --room <id> --host <m> --id <T1> --title <s> [--json]',
    'hroom task claim --room <id> --member <m> --task <T1> [--json]',
    'hroom task get --room <id> --task <T1> [--json]',
    'hroom task submit --room <id> --member <m> --task <T1> --artifact <A-...> [--json]',
    'hroom task accept --room <id> --host <m> --task <T1> [--json]',
    'hroom task reject --room <id> --host <m> --task <T1> --reason <s> [--json]',
    'hroom put --room <id> --member <m> --task <T1> (--file <p> | --content <s>) [--name <n>] [--role deliverable|input] [--json]',
    'hroom get --room <id> --artifact <A-...> [--out <file>] [--json]',
    'hroom report --room <id> --member <m> (--text <s> | --file <p>) [--json]',
    'hroom leave --room <id> --member <m> [--reason <s>] [--json]',
    'hroom close --room <id> --host <m> [--force] [--json]',
    'hroom close --room <id> --host <m> --finalize [--force] [--json]',
    'hroom board --room <id> [--json]',
    'hroom workflow add --room <id> --host <m> --id <WF> --goal <s> (--file <stages.json> | --stages <json>) [--json]   # 计划建好后等用户批准',
    'hroom workflow show --room <id> [--json]          # 各阶段状态、是否在等用户',
    'hroom workflow next --room <id> [--json]          # 下一步该谁做什么',
    'hroom handoff --room <id> --task <T1>             # 生成交接卡，复制给被指派的harness',
    'hroom decide --room <id> --host <m> (--task <T1> | --workflow <WF>) --decision approve|reject|revise|pause|resume [--note <s>] [--quote <用户原话>] [--json]',
    'hroom monitor --room <id> [--json]                # 监视卡，贴给用户看',
    'hroom status --room <id> [--json]',
    'hroom list [--json]',
    'hroom invite --room <id> --host <m> --member <m> --harness <h> [--out <dir>] [--force] [--json]          # 本机席位：套件里带nonce',
    'hroom invite --room <id> --host <m> --member <m> --harness <h> --kind ssh --hub <ssh别名> [--hub-home <dir>] [--days 7] [--out <dir>] [--force] [--json]   # 跨设备席位：套件不含凭据',
    'hroom seat add --room <id> --host <m> --member <m> --harness <h> [--role worker] [--days 7] [--force] [--json]   # 只建席位（在room host上执行）',
    'hroom seat renew|remove --room <id> --host <m> --member <m> [--days 7] [--json]     # 续期（换nonce）/ 删除',
    'hroom seat list [--room <id>] [--json]',
    'hroom serve [--port 18090] [--open] [--detach] [--json]      # 本地监视网页（默认 http://127.0.0.1:18090）',
    'hroom serve --stop [--json]                                  # 停止在跑的监视页',
    'hroom transcript --room <id> [--member <m>] [--out <file>] [--json]   # 对话记录（记录目录里自动生成）',
    'hroom export (--room <id> | --all) [--json]                   # 手动重导；平时每次写日志后自动导出',
    'hroom config get [--json] | config set deliverables_dir <dir> | config set records <member|harness> <dir|->',
    'hroom doctor [--room <id>] [--json]',
    'hroom selftest [--json]',
  ].join('\n');
}

function pick(o, ...keys) {
  for (const k of keys) if (o[k] !== undefined) return o[k];
  return undefined;
}

function printHuman(cmd, r) {
  if (cmd === 'up') {
    console.log('HROOM ROOM ' + r.room);
    console.log('dir: ' + r.dir);
    console.log('host: ' + r.host);
    console.log('brief: ' + r.brief + ' ' + r.brief_sha256);
    return;
  }
  if (cmd === 'join') {
    console.log('HROOM JOINED ' + r.room + ' as ' + r.member + ' (' + r.role + ')');
    console.log('host: ' + r.host + ' state: ' + r.state);
    if (r.resumed) console.log('resumed: true');
    return;
  }
  if (cmd === 'send') { console.log('sent seq=' + r.seq + ' from=' + r.from + ' to=' + r.to.join(',')); return; }
  if (cmd === 'wait') {
    console.log('wait after=' + r.after + ' count=' + r.count + ' token=' + (r.token || 'none') + ' preview=' + r.preview);
    for (const e of r.events) console.log('#' + e.seq + ' ' + e.kind + ' ' + e.from + (e.body && e.body.text ? ' :: ' + String(e.body.text).slice(0, 200) : ''));
    return;
  }
  if (cmd === 'ack') { console.log('ack ' + (r.closing_seq ? 'closing=' + r.closing_seq : 'upto=' + r.ack_upto)); return; }
  if (cmd === 'put') { console.log('put ' + r.artifact_id + ' task=' + r.task + ' role=' + r.role + ' bytes=' + r.bytes + ' sha256=' + r.sha256); return; }
  if (cmd === 'get') {
    if (r.written) console.log('get ' + r.artifact.id + ' -> ' + r.written + ' bytes=' + r.bytes + ' sha256=' + r.sha256);
    else console.log('get ' + r.artifact.id + ' bytes=' + r.bytes + ' sha256=' + r.sha256);
    return;
  }
  if (cmd === 'board') { process.stdout.write(r.markdown); return; }
  if (cmd === 'monitor' || cmd === 'handoff') { process.stdout.write(r.markdown); return; }
  if (cmd === 'workflow' && r.markdown) { process.stdout.write(r.markdown); return; }
  if (cmd === 'workflow') { console.log(JSON.stringify({ room: r.room, state: r.state, workflows: r.workflows, awaiting_user: r.awaiting_user }, null, 2)); return; }
  if (cmd === 'status') { console.log(JSON.stringify({ room: r.room, state: r.state, host: r.host, last_seq: r.last_seq, members: r.members, tasks: r.tasks }, null, 2)); return; }
  if (cmd === 'list') { console.log(JSON.stringify(r.rooms, null, 2)); return; }
  if (cmd === 'doctor') {
    for (const c of r.checks) console.log((c.ok ? 'PASS ' : 'FAIL ') + c.name + ': ' + (c.value === undefined ? '' : c.value) + (c.error ? ' error=' + c.error : ''));
    return;
  }
  if (cmd === 'invite') { console.log('invite room=' + r.room + ' member=' + r.member + ' kit=' + r.kit_dir); console.log('doc: ' + r.join_doc); return; }
  if (cmd === 'seat') { console.log(JSON.stringify(r, null, 2)); return; }
  if (cmd === 'report') { console.log('report ' + r.path + ' bytes=' + r.bytes + ' sha256=' + r.sha256); return; }
  if (cmd === 'leave') { console.log('left ' + r.member + ' seq=' + r.seq); return; }
  if (cmd === 'close') { console.log('close status=' + r.status + (r.report ? ' report=' + r.report : '') + (r.closing_seq ? ' closing_seq=' + r.closing_seq : '')); return; }
  if (cmd === 'serve') {
    if (r.message) { console.log(r.message); return; }
    if (r.url) { console.log('HROOM MONITOR ' + r.url + (r.pid ? '  pid=' + r.pid : '') + (r.home ? '  home=' + r.home : '')); return; }
    if (r.stopped) { console.log('monitor stopped'); return; }
  }
  if (cmd === 'export') {
    for (const x of r.results || []) {
      if (!x.ok) { console.log('FAILED  ' + x.room + ' ' + (x.code ? '[' + x.code + '] ' : '') + (x.message || '')); continue; }
      console.log('exported ' + x.room + ' seq=' + x.last_seq + (x.skipped ? ' (未配置落点，跳过)' : ' records=' + (x.records || []).length + ' deliverables=' + ((x.deliverables && x.deliverables.files) || []).length));
    }
    return;
  }
  if (cmd === 'config') { console.log(JSON.stringify(r, null, 2)); return; }
  console.log(JSON.stringify(r, null, 2));
}

function exitCode(e) {
  const map = {
    E_USAGE: 2, E_ROOM_NOT_FOUND: 3, E_TASK_NOT_FOUND: 3, E_ARTIFACT_NOT_FOUND: 3,
    E_ROOM_CLOSED: 9, E_ROOM_CLOSING: 4, E_TASK_STATE: 4, E_TASK_OWNED: 4, E_TASK_DUP: 4,
    E_NOT_HOST: 5, E_NOT_MEMBER: 5, E_MEMBER_ACTIVE: 5, E_NOT_OWNER: 5, E_INPUT_LATE: 5,
    E_INPUT_NOT_READY: 4, E_INPUT_NAME: 5, E_INPUT_DUP: 4, E_HASH_MISMATCH: 5, E_FILE_NOT_FOUND: 3,
    E_LOCK_TIMEOUT: 8, E_LOG_PARSE: 8, E_UNSUPPORTED: 8, E_UNACKED: 4, E_CLOSE_STEP: 4, E_PATH_ESCAPE: 5, E_ROOM_MISMATCH: 5, E_NONCE_MISSING: 5, E_NONCE_MISMATCH: 5, E_NONCE_REVOKED: 5, E_INVITE_REQUIRED: 4, E_PID_INVALID: 5, E_FINAL_CONFLICT: 5, E_REQUIRED_ARTIFACT: 5, E_INVITE_EXISTS: 4, E_INVITE_EXPIRED: 4, E_INVITE_PATH: 5, E_ABORTED: 8,
    E_USER_GATE: 6, E_NOT_ASSIGNEE: 6, E_WORKFLOW_NOT_FOUND: 3, E_WORKFLOW_DUP: 4, E_DEP_NOT_FOUND: 3, E_DEP_NOT_READY: 4, E_CYCLE: 2, E_REASON: 2,
    E_CONFIG: 2, E_ROOM_ID: 2, E_MEMBER: 2, E_PORT_IN_USE: 7,
    E_HUB: 2, E_HUB_HOME: 2, E_SEAT_EXISTS: 4, E_SEAT_NOT_FOUND: 3, E_SEAT_EXPIRED: 4, E_SEAT_OWNER: 5,
  };
  return map[e.code] || 1;
}

// hroom serve --detach：另起一个脱离当前终端的node进程跑监视页，等它写出monitor.pid并应答健康检查后再返回。
async function detachServe(args) {
  const extra = ['--port', String(args.port || 18090), '--host', args.host || '127.0.0.1'];
  if (args.open) extra.push('--open');
  const entry = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'hroom.mjs');
  const child = spawn(process.execPath, [entry, 'serve', ...extra], { detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
  let exited = null; // 子进程先退出（典型：端口被占 E_PORT_IN_USE）时不再空等 10 秒
  child.on('exit', (code) => { exited = code; });
  const deadline = Date.now() + 10000;
  let last = null;
  while (Date.now() < deadline) {
    await sleep(300);
    if (exited !== null) fail(exited === 7 ? 'E_PORT_IN_USE' : 'E_INTERNAL', '监视页进程已退出（exit ' + exited + '）', '在前台跑 hroom serve 看报错');
    try { last = JSON.parse(fs.readFileSync(monitorFile(), 'utf8')); } catch (_) { continue; }
    // 只认本次拉起的进程：旧 monitor.pid（别的进程或已停的监视页）不算就绪
    if (!last.url || !last.token || last.pid !== child.pid) continue;
    try {
      const res = await fetch(last.url + 'api/health', { signal: AbortSignal.timeout(1500) });
      if (res.ok) return { ok: true, url: last.url, pid: last.pid, home: homeDir() };
    } catch (_) {}
  }
  fail('E_INTERNAL', '监视页进程没有在10秒内就绪' + (last && last.pid ? '（pid ' + last.pid + '，见 ' + monitorFile() + '）' : ''), '在前台跑 hroom serve 看报错');
}

export async function main(argv) {
  const args = parse(argv);
  // 席位（hroom-seat）注入的 HROOM_ROOM 作为 --room 的缺省值；显式传参仍优先。
  if (args.room === undefined && process.env.HROOM_ROOM) args.room = process.env.HROOM_ROOM;
  if (!args._.length || args.help || args.h) { console.log(usage()); return; }
  const cmd = args._[0];
  const sub = args._[1];
  const json = !!args.json;
  try {
    let result;
    if (cmd === 'up') {
      let briefText;
      if (args.brief) briefText = fs.readFileSync(path.resolve(String(args.brief)), 'utf8');
      else if (args['brief-text']) briefText = String(args['brief-text']);
      result = await ops.up({ slug: args.slug || args._[1], host: args.host || process.env.HROOM_MEMBER || 'dsh-lead', briefText });
    } else if (cmd === 'join') {
      result = await ops.join({ room: args.room, member: args.member || process.env.HROOM_MEMBER, harness: args.harness || 'unknown', role: args.role || 'worker', task: args.task, spawnId: args['spawn-id'], pid: args.pid || process.pid, sessionId: args['session-id'], cwd: args.cwd });
    } else if (cmd === 'send') {
      result = await ops.send({ room: args.room, from: args.from || args.member || process.env.HROOM_MEMBER, to: args.to, text: args.text, artifactId: args['artifact-id'] || args.artifacts[0], refs: args.refs, replyTo: args['reply-to'], intent: args.intent });
    } else if (cmd === 'wait') {
      result = await ops.waitFor({ room: args.room, member: args.member || process.env.HROOM_MEMBER, after: args.after, timeout: args.timeout, kinds: args.kinds, toMe: args.to === 'me', pollSeq: args['poll-seq'] });
    } else if (cmd === 'ack') {
      result = await ops.ack({ room: args.room, member: args.member || process.env.HROOM_MEMBER, token: args.token, closing: args.closing !== undefined ? args.closing : args['closing-seq'] });
    } else if (cmd === 'put') {
      const putRoot = args['source-root'] || (args.file ? path.dirname(path.resolve(String(args.file))) : undefined);
      result = await ops.putArtifact({ room: args.room, member: args.member || process.env.HROOM_MEMBER, task: args.task, file: args.file, content: args.content, name: args.name, role: args.role, inputName: args['input-name'], sourceRoot: putRoot });
    } else if (cmd === 'get') {
      result = ops.getArtifact({ room: args.room, artifact: args.artifact || args.artifacts[0] });
      if (args.out) {
        fs.writeFileSync(path.resolve(String(args.out)), result.buffer);
        result.written = path.resolve(String(args.out));
        delete result.buffer;
      } else if (args.raw) {
        process.stdout.write(result.buffer);
        return;
      } else {
        result.base64 = result.buffer.toString('base64');
        delete result.buffer;
      }
    } else if (cmd === 'report') {
      const reportText = args.content !== undefined ? String(args.content) : (args.file ? fs.readFileSync(path.resolve(String(args.file)), 'utf8') : args.text);
      result = await ops.report({ room: args.room, member: args.member || process.env.HROOM_MEMBER, text: reportText });
    } else if (cmd === 'leave') {
      result = await ops.leave({ room: args.room, member: args.member || process.env.HROOM_MEMBER, reason: args.reason });
    } else if (cmd === 'close') {
      if (args.finalize) result = await ops.finalizeClose({ room: args.room, host: args.host || process.env.HROOM_MEMBER, force: !!args.force });
      else result = await ops.closeRoom({ room: args.room, host: args.host || process.env.HROOM_MEMBER, summary: args.summary });
    } else if (cmd === 'board') {
      result = ops.board({ room: args.room });
    } else if (cmd === 'status') {
      result = ops.status({ room: args.room });
    } else if (cmd === 'list') {
      result = ops.list({});
    } else if (cmd === 'invite') {
      result = await createInvite({ room: args.room, host: args.host || process.env.HROOM_MEMBER, member: args.member, harness: args.harness || 'unknown', role: args.role || 'worker', out: args.out, force: !!args.force, kind: args.kind, hub: args.hub, hubHome: args['hub-home'], days: args.days });
    } else if (cmd === 'seat') {
      if (sub === 'add') result = await seat.addSeat({ room: args.room, host: args.host || process.env.HROOM_MEMBER, member: args.member, harness: args.harness || 'unknown', role: args.role || 'worker', days: args.days, force: !!args.force, hub: args.hub, hubHome: args['hub-home'] });
      else if (sub === 'renew') result = await seat.renewSeat({ room: args.room, host: args.host || process.env.HROOM_MEMBER, member: args.member, days: args.days });
      else if (sub === 'remove') result = await seat.removeSeat({ room: args.room, host: args.host || process.env.HROOM_MEMBER, member: args.member });
      else if (sub === 'list') result = seat.listSeats({ room: args.room });
      else { console.log(usage()); process.exitCode = 2; return; }
    } else if (cmd === 'doctor') {
      result = ops.doctor({ room: args.room });
    } else if (cmd === 'selftest') {
      const mod = await import('../tests/selftest.mjs');
      result = await mod.run({ quiet: false });
    } else if (cmd === 'task') {
      if (sub === 'add') result = await ops.addTask({ room: args.room, host: args.host || process.env.HROOM_MEMBER, id: args.id || args._[2], title: args.title, desc: args.desc, dependsOn: args['depends-on'], acceptance: args.acceptance, requiredArtifacts: args['required-artifacts'], requiredInputs: args['required-inputs'], assignee: args.assignee, userGate: args['user-gate'], workflow: args.workflow });
      else if (sub === 'claim') result = await ops.claimTask({ room: args.room, member: args.member || process.env.HROOM_MEMBER, task: args.task || args._[2] });
      else if (sub === 'get') result = ops.getTask({ room: args.room, task: args.task || args._[2] });
      else if (sub === 'submit') result = await ops.submitTask({ room: args.room, member: args.member || process.env.HROOM_MEMBER, task: args.task, artifacts: args.artifacts.length ? args.artifacts : args.artifact, summary: args.summary });
      else if (sub === 'accept') result = await ops.acceptTask({ room: args.room, host: args.host || process.env.HROOM_MEMBER, task: args.task, note: args.note });
      else if (sub === 'reject') result = await ops.rejectTask({ room: args.room, host: args.host || process.env.HROOM_MEMBER, task: args.task, reasons: args.reason || args.reasons });
      else { console.log(usage()); return; }
    } else if (cmd === 'workflow') {
      if (sub === 'add') {
        let stages = args.stages;
        if (args.file) stages = JSON.parse(fs.readFileSync(path.resolve(String(args.file)), 'utf8'));
        if (typeof stages === 'string') stages = JSON.parse(stages);
        if (stages && !Array.isArray(stages) && Array.isArray(stages.stages)) stages = stages.stages;
        result = await ops.createWorkflow({ room: args.room, host: args.host || process.env.HROOM_MEMBER, id: args.id || args._[2], goal: args.goal, stages });
      } else if (sub === 'show') result = ops.workflowView({ room: args.room });
      else if (sub === 'next') result = ops.nextUp({ room: args.room });
      else { console.log(usage()); return; }
    } else if (cmd === 'decide') {
      result = await ops.decide({ room: args.room, host: args.host || process.env.HROOM_MEMBER, task: args.task, workflow: args.workflow, decision: args.decision, note: args.note, quote: args.quote, user: args.user });
    } else if (cmd === 'monitor') {
      result = ops.monitor({ room: args.room });
    } else if (cmd === 'handoff') {
      result = ops.handoff({ room: args.room, task: args.task });
    } else if (cmd === 'serve') {
      if (args.stop) {
        result = await stopRunning();
      } else if (args.detach) {
        result = await detachServe(args);
      } else {
        const s = await startServer({ port: args.port, host: args.host, open: !!args.open });
        if (!json) { console.log('HROOM MONITOR ' + s.url + '  home=' + homeDir() + '  (Ctrl+C 停止)'); }
        const onSig = () => stopServer(s);
        process.once('SIGINT', onSig);
        process.once('SIGTERM', onSig);
        await s.closed;
        result = { ok: true, stopped: true };
      }
    } else if (cmd === 'transcript') {
      if (!args.room) fail('E_USAGE', '用法: hroom transcript --room <id> [--member <m>] [--out <file>]');
      const member = args.member || null;
      const text = transcriptOf(args.room, { member });
      if (args.out) { fs.mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true }); fs.writeFileSync(args.out, text, 'utf8'); }
      result = json ? { ok: true, room: args.room, member, out: args.out || null, text } : { ok: true, out: args.out || null };
      if (!json && !args.out) { process.stdout.write(text); return; }
    } else if (cmd === 'export') {
      if (args.all) result = await exportAll();
      else if (args.room) result = { ok: true, home: homeDir(), results: [await exportRoom(args.room)] };
      else fail('E_USAGE', '用法: hroom export --room <id> | hroom export --all');
    } else if (cmd === 'config') {
      const sub2 = args._[1];
      if (sub2 === 'set' && args._[2] === 'deliverables_dir') {
        if (!args._[3]) fail('E_USAGE', '用法: hroom config set deliverables_dir <绝对路径>');
        result = { ok: true, ...setConfig({ deliverablesDir: String(args._[3]) }), home: homeDir(), deliverables_root: resolveDeliverablesRoot() };
      } else if (sub2 === 'set' && args._[2] === 'records') {
        if (!args._[3] || !args._[4]) fail('E_USAGE', '用法: hroom config set records <member|harness> <绝对路径|->   （- 表示删除该落点）');
        result = { ok: true, ...setConfig({ recordsMember: String(args._[3]), recordsDir: args._[4] === '-' ? null : String(args._[4]) }), home: homeDir(), deliverables_root: resolveDeliverablesRoot() };
      } else if (sub2 === 'get') {
        result = { ok: true, ...loadConfig(), home: homeDir(), deliverables_root: resolveDeliverablesRoot() };
      } else {
        console.log(usage()); process.exitCode = 2; return;
      }
    } else if (cmd === 'spawn') {
      result = await ops.spawnStub({});
    } else {
      console.log(usage());
      process.exitCode = 2;
      return;
    }
    if (json) console.log(JSON.stringify(result, null, 2));
    else printHuman(cmd, result);
  } catch (e) {
    if (isHroomError(e)) {
      if (json) console.log(JSON.stringify(e.toJSON(), null, 2));
      else console.error('[' + e.code + '] ' + e.message + (e.hint ? '\nhint: ' + e.hint : ''));
      process.exitCode = exitCode(e);
    } else {
      if (json) console.log(JSON.stringify({ ok: false, code: 'E_INTERNAL', message: e.message, stack: e.stack }, null, 2));
      else console.error('[E_INTERNAL] ' + e.message + '\n' + (e.stack || ''));
      process.exitCode = 1;
    }
  }
}
