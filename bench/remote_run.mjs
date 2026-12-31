#!/usr/bin/env node
// remote_run.mjs -- member-side orchestrator for one HarnessRoom two-machine seat run.
// Does everything over ssh from the member machine: create room + seat on the hub, start the hub-side responder,
// run bench/seat.mjs as host, then pull responder result / room log / REPORT.md and analyze the log with hub-clock timings.
// Usage: node bench/remote_run.mjs --hub user@hub [--key ~/.ssh/id] [--slug seat-bench] [--member <name>] [--rounds 30] [--tasks 5] [--status 30] [--wait-minutes 2] [--hub-home /home/user/.harnessroom] [--hroom /home/user/bin/hroom] [--node /usr/local/bin/node] [--out results/<file>.json]
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const argv = process.argv.slice(2);
const opt = (k, d) => { const i = argv.indexOf('--' + k); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d; };
const HUB = opt('hub');
if (!HUB) { console.error('usage: node bench/remote_run.mjs --hub user@host [--key file] [--slug s] [--member m] [--rounds n] [--tasks k]'); process.exit(2); }
const KEY = opt('key', null);
const SLUG = opt('slug', 'seat-bench');
const MEMBER = opt('member', os.hostname().toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 32));
const ROUNDS = +opt('rounds', 30), TASKS = +opt('tasks', 5), STATUS_N = +opt('status', 30), WAIT_MIN = +opt('wait-minutes', 2);
const HUB_USER = HUB.includes('@') ? HUB.split('@')[0] : 'user';
const HUB_HOME = opt('hub-home', `/home/${HUB_USER}/.harnessroom`);
const HROOM = opt('hroom', `/home/${HUB_USER}/bin/hroom`);
const NODE_BIN = opt('node', '/usr/local/bin/node');
const HUB_SRC = opt('hub-src', '~/harnessroom');
const PEER = opt('peer', 'nuomi-worker');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(opt('out', path.join(HERE, 'results', `seat-${MEMBER}-${SLUG}.json`)));

const sshBase = ['-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', '-o', 'ServerAliveInterval=30', ...(KEY ? ['-i', KEY] : [])];
const ssh = (cmd, timeout = 120000) => spawnSync('ssh', [...sshBase, HUB, cmd], { encoding: 'utf8', timeout });
const jout = (r) => { const s = (r.stdout || '').trim(); try { return JSON.parse(s); } catch { const i = s.indexOf('{'); return i >= 0 ? JSON.parse(s.slice(i)) : null; } };

// 1. room + seat on the hub
const up = jout(ssh(`HROOM_HOME=${HUB_HOME} ${HROOM} up --slug ${SLUG} --host ${MEMBER} --json 2>&1`));
if (!up || !up.ok) { console.error('up failed', up, ssh(`HROOM_HOME=${HUB_HOME} ${HROOM} up --slug ${SLUG} --host ${MEMBER} --json 2>&1`).stderr); process.exit(3); }
const ROOM = up.room;
const seat = jout(ssh(`${HROOM} seat add --room ${ROOM} --host ${MEMBER} --member ${MEMBER} --harness dsh --hub ${HUB} --hub-home ${HUB_HOME} --json 2>&1`));
if (!seat || !seat.ok) { console.error('seat add failed', seat); process.exit(4); }
console.error(`[remote_run] room=${ROOM} seat=${seat.seat} expires=${seat.expires_at}`);

// 2. hub-side responder (in-process worker, hub wall clock for delivery_ms)
const respOut = `bench/results/responder-${ROOM}.json`;
const start = ssh(`cd ${HUB_SRC} && mkdir -p bench/results && setsid nohup ${NODE_BIN} bench/responder.mjs --room ${ROOM} --member ${PEER} --rounds ${ROUNDS} --tasks ${TASKS} --timeout 900 --out ${respOut} > bench/results/responder-${ROOM}.log 2>&1 < /dev/null & disown; sleep 1; pgrep -f responder.mjs | head -3`);
console.error('[remote_run] responder pids:', (start.stdout || '').trim().split(/\s+/).join(','), start.stderr ? start.stderr.trim().slice(0, 200) : '');

// 3. host side over the ssh seat
const t0 = Date.now();
const seatArgs = [path.join(HERE, 'seat.mjs'), '--hub', HUB, '--hub-home', HUB_HOME, '--room', ROOM, '--member', MEMBER, '--role', 'host', '--peer', PEER, '--wait-minutes', String(WAIT_MIN), '--rounds', String(ROUNDS), '--tasks', String(TASKS), '--status', String(STATUS_N), '--timeout', '120', '--out', OUT, ...(KEY ? ['--key', KEY] : [])];
const host = spawnSync(process.execPath, seatArgs, { stdio: 'inherit' });
console.error(`[remote_run] seat.mjs exit=${host.status} elapsed=${Date.now() - t0}ms`);

// 4. collect hub-side artifacts
fs.mkdirSync(path.dirname(OUT), { recursive: true });
const base = OUT.replace(/\.json$/, '');
const fetch = (remotePath, localPath) => { const r = spawnSync('scp', [...sshBase.filter(a => a !== '-T'), `${HUB}:${remotePath}`, localPath], { encoding: 'utf8' }); return r.status === 0; };
const gotResp = fetch(`${HUB_SRC.replace(/^~$/, os.homedir())}/${respOut}`, `${base}-responder.json`);
const gotLog = fetch(`${HUB_HOME}/rooms/${ROOM}/log.jsonl`, `${base}-log.jsonl`);
const gotReport = fetch(`${HUB_HOME}/rooms/${ROOM}/REPORT.md`, `${base}-REPORT.md`);
console.error(`[remote_run] fetched responder=${gotResp} log=${gotLog} report=${gotReport}`);

// 5. hub-clock analysis
let analysis = null;
if (gotLog) { const a = spawnSync(process.execPath, [path.join(HERE, 'analyze_log.mjs'), `${base}-log.jsonl`], { encoding: 'utf8' }); try { analysis = JSON.parse(a.stdout); fs.writeFileSync(`${base}-analysis.json`, JSON.stringify(analysis, null, 2)); } catch { console.error('[remote_run] analyze_log failed', a.stderr.slice(0, 300)); } }

// 6. summary
const summary = { room: ROOM, member: MEMBER, hub: HUB, host_result: OUT, files: { responder: gotResp ? `${base}-responder.json` : null, log: gotLog ? `${base}-log.jsonl` : null, report: gotReport ? `${base}-REPORT.md` : null, analysis: analysis ? `${base}-analysis.json` : null }, hub_clock: analysis && { chain_ok: analysis.chain_ok, events: analysis.events, message_to_ack_ms: analysis.message_to_ack_ms, created_to_accept_ms: analysis.created_to_accept_ms, submit_to_accept_ms: analysis.submit_to_accept_ms, closing_to_closed_ms: analysis.closing_to_closed_ms, report_sha256: analysis.report_sha256 } };
fs.writeFileSync(`${base}-summary.json`, JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary));
process.exit(host.status === 0 ? 0 : (host.status ?? 1));
