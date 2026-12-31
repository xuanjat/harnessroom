# HarnessRoom — FACTS sheet for paper + figures (single source of truth, 2026-12-30)

All numbers below are measured and must be quoted verbatim (round to 2 significant digits in the paper where sensible). Source JSON files live in `bench/results/` (mixian.json, nuomi-tmpfs.json, nuomi-ext4.json, seat-run{2,3,5}-mixian-host*.json/-responder.json/-analysis.json/-log.jsonl/-REPORT.md).

## 1. System under study
- HarnessRoom v1.6.0-dev.9 (protocol 1). Pure Node.js (>=18), zero npm dependencies. Runtime code 4 271 lines (core 658 / ops 1 351 / cli 326 / mcp 190 / invite 550 / seat 430 / export 412 / web 205 / pages 72 / hroom-seat 81), tests 1 024 lines (35 self-test checks), total 5 459 lines in 15 files.
- Room = directory on the hub: `log.jsonl` (append-only, hash-chained, single source of truth), `room.json` (rebuildable cache), `brief.v1.md`, `files/{input/<task>, work/<member>, final/<task>, quarantine}`, `cursors/<member>.json` {last_seq, pending, recent}, `presence/<member>.json` {pid, role, nonce_sha256, seat, revoked_nonce_sha256}, `invites/`, `reports/`, `seats/`, `locks/{log, finalize, join-<m>, cursor-<m>, export}`, `REPORT.md`.
- Event = {v:1, seq, mid:'YYYYMMDDTHHMMSS-<from>-<seq>', ts (local ISO with ±HH:MM), room, from, to:[...], kind, body, prev, hash}. `hash = 'sha256:' + sha256(canonicalJSON(ev minus hash))` with sorted keys and no whitespace (JCS-style, RFC 8785). `verifyChain` reports SEQ_GAP / PREV_MISMATCH / HASH_MISMATCH. 38 event kinds; 36 are folded by `reduce` into the room state.
- Append path (lib/core.mjs appendEvents): acquire `locks/log.lock` (open 'wx' + pid + fsync; stale >30 s removed; >5 s → E_LOCK_TIMEOUT; 15 ms retry) → readEvents (whole file, split lines, JSON.parse) → reduce → optional guard → build events with prev = last.hash → writeSync + fsyncSync → refresh room.json cache → release lock → post-append hook (auto-export).
- Identity: `join` stores only sha256 of a 128-bit nonce in presence; every write op calls `requireBoundNonce` (E_NONCE_MISSING / E_NONCE_MISMATCH / E_NONCE_REVOKED). Online = `process.kill(pid, 0)`. Same-pid rejoin idempotent; different live pid → E_MEMBER_ACTIVE. Leave moves the hash into a revocation list (last 20).
- Messaging: `send` ≤ 2 048 bytes (E_TEXT_TOO_LONG) → `message.posted` {text, refs, reply_to, intent, artifact_id}; `wait` = bounded long poll (default 25 s, clamp [0, 115] s) using `fs.watch` on the log + 500 ms size polling; returns {events, token, ack_upto, next_seq} and a pending token in the cursor; `ack(token)` appends `member.ack{ack_upto}` then atomically updates the cursor. `to:'me'` waits only receive addressed events and stop with `blocked_by` at the first unconsumed broadcast (inbox semantics, no skipping).
- Tasks: proposed → claimed (owner-only, lease 15 min, dependencies must be accepted, required inputs ready) → submitted (≥1 artifact) → accepted | rework (→ claimed); also blocked/released/cancelled. `accept` checks required artifact names, copies each to `files/final/<task>/<artifactId>_<basename>` (tmp + rename + sha256 re-check), and appends artifact.verified ×n + artifact.accepted ×n + verification.report + task.accepted in ONE append (atomic multi-event commit).
- Close protocol: `closeRoom` guard (all tasks accepted/cancelled → else E_CLOSE_TASKS; final artifact hashes re-verified) → `room.closing{members online, offline, frozen_at, ack_deadline = +120 s}` → every online member `ack --closing <seq>` → `finalizeClose` (requires closing state, all acks unless --force) → REPORT.md written tmp + fsync → `room.closed{report_path, report_sha256, forced, unacked, closed_at}` → atomic rename. REPORT.md can be rebuilt from the log and checked against report_sha256.
- MCP server (lib/mcp.mjs): stdio, newline-delimited JSON-RPC 2.0 (one message per line), protocolVersion '2024-11-05', serverInfo {name:'hroom'}, 23 tools (up, join, status, board, send, wait, ack, task_add, task_claim, task_get, task_submit, task_accept, task_reject, put, get, report, leave, close, spawn*, doctor, monitor, workflow_next, handoff); errors → {ok:false, code:'E_*', message, hint, isError:true}; initialize/ping/tools/list answered immediately, other calls serialized, wait can run concurrently; stdin end / SIGHUP / SIGTERM aborts waits and exits 0.
- Seat (lib/seat.mjs + bin/hroom-seat.mjs): a seat file `seats/<room>/<member>.json` (0600, tmp+rename) {kind:'ssh', room, member, host, harness, role, hub, hub_home, created_at, expires_at (TTL 1–90 d, default 7), nonce, nonce_sha256}. Member command = `ssh -T -o BatchMode=yes -o ConnectTimeout=15 -o ServerAliveInterval=30 -o ServerAliveCountMax=3 <hub> 'HROOM_HOME=<hub_home> hroom-seat <room> <member>'`. On the hub `hroom-seat` loads the seat, clears every inherited HROOM_* variable, injects HROOM_HOME/ROOM/MEMBER/HARNESS/ROLE/NONCE/HROOM_SEAT=1/HROOM_SOURCE_ROOT and execs `hroom-mcp.mjs` (stdio inherited). The nonce never leaves the hub; the member machine only needs its existing ssh key. Seat replacement: a joining seat with matching nonce SIGTERMs the previous live seat process (≤60×50 ms).
- Web monitor: `hroom serve` binds 127.0.0.1:18090 only (GET only; /api/room/<id>/view long poll ≤60 s). Auto-export after every append.
- Error taxonomy: 94 E_* codes + 3 chain-verification codes; 55 mapped to exit codes 2–9.

## 2. Experimental setup
- Machine A 'mixian' (member/host side in the two-machine runs; local microbenchmarks): Windows 11 build 26300 (win32 10.0.26300), AMD Ryzen 5 3600 (6C/12T), 31.9 GB, NTFS system disk, Node v22.23.3.
- Machine B 'nuomi' (hub; local microbenchmarks): Ubuntu (kernel 7.0.0-44-generic), Intel Core i5-12400 (6C/12T), 22.8 GB, ext4 root; tmpfs = /tmp; Node v24.24.0.
- Two-machine link: 1 Gb/s Ethernet LAN (mixian → nuomi at its LAN address via OpenSSH, ed25519 key). The A30 GPU server was explicitly NOT used.
- Self-test: 35/35 checks pass on both Windows (Node 22.23.3) and Ubuntu (Node 24.24.0).
- Scripts: bench/local.mjs (E1 chain scaling, E2 messaging, E3 task pipeline, E4 transport, E5 concurrent appends, E6 close), bench/seat.mjs (member side over an ssh seat), bench/responder.mjs (hub-side in-process worker), bench/analyze_log.mjs (hub-clock timeline from log.jsonl), bench/remote_run.mjs (one-command orchestrator).

## 3. Microbenchmark results (median / p95, ms) — bench/results/*.json
### E1 append latency vs log length (415–464 B/event)
| events | FS | append 1 (med/p95) | append 200 (med) | verifyChain (med) | reduce (med) |
|---|---|---|---|---|---|
| 2 031 | NTFS (mixian) | 15.64 / 19.67 | 20.11 | 24.75 | 0.24 |
| 3 031 | NTFS | 18.25 / 20.02 | 23.53 | 30.99 | 0.38 |
| 6 031 | NTFS | 28.66 / 33.47 | 36.04 | 68.29 | 0.89 |
| 11 031 (4.64 MB) | NTFS | 56.16 / 58.97 | 54.93 | 123.63 | 1.44 |
| 2 031 | ext4 (nuomi) | 3.36 / 4.27 | 5.38 | 10.20 | 0.08 |
| 3 031 | ext4 | 4.54 / 5.65 | 6.41 | 17.01 | 0.25 |
| 6 031 | ext4 | 7.88 / 9.86 | 11.14 | 28.18 | 0.27 |
| 11 031 | ext4 | 14.03 / 16.50 | 17.28 | 49.82 | 0.53 |
| 2 031 | tmpfs (nuomi) | 1.43 / 1.96 | 3.31 | 10.20 | 0.09 |
| 3 031 | tmpfs | 2.18 / 2.92 | 4.36 | 15.69 | 0.13 |
| 6 031 | tmpfs | 5.52 / 6.63 | 8.15 | 28.07 | 0.26 |
| 11 031 | tmpfs | 11.13 / 13.37 | 14.03 | 49.63 | 0.54 |
Reading: every append re-reads and re-reduces the whole log inside the lock, so single-append latency grows linearly (~4.5–5 µs/event on i5-12400; ~11 µs/event on Ryzen 3600 for verifyChain; reduce ≈ 0.05–0.13 µs/event). NTFS adds a ≈12 ms fixed cost per append (lock-file create + fsync + log fsync). Batch of 200 costs almost the same as one event (one lock, one fsync).
### E2 messaging (in-process, 2 members, 60 rounds; send → delivery)
- NTFS: send 15.54 / 22.20, delivery 12.68 / 17.40, send→delivery 28.43 / 41.30.
- ext4: send 4.70 / 5.94, delivery 2.99 / 3.91, total 7.57 / 9.66.
- tmpfs: send 1.62 / 2.15, delivery 1.29 / 1.79, total 2.95 / 3.95.
### E3 task pipeline (10 rounds; one task = add → claim → put 1 KB → put 100 KB → submit → accept)
- NTFS: add 15.18, claim 15.82, put1k 18.96, put100k 18.21, submit 15.13, accept 29.46, total 112.55 (p95 127.48).
- ext4: add 3.02, claim 3.16, put1k 3.72, put100k 3.51, submit 3.15, accept 4.77, total 20.78 (p95 26.31).
- tmpfs: add 0.30, claim 0.29, put1k 0.36, put100k 0.46, submit 0.29, accept 0.69, total 2.49 (p95 8.40).
### E4 transport overhead (same host, same ops)
| path | NTFS | ext4 | tmpfs |
|---|---|---|---|
| in-process status | 2.61 | 0.04 | 0.02 |
| node -e 0 (process start) | 101.99 | 18.70 | 17.94 |
| CLI `hroom status` (spawn) | 198.22 | 46.50 | 44.75 |
| MCP server start-up (spawn + initialize) | 141.39 | 34.58 | 26.15 |
| MCP status call | 4.48 | 0.09 | 0.08 |
| MCP send call | 17.12 | 2.30 | 0.36 |
| MCP task pipeline total | 111.70 | 19.58 | 3.07 |
### E5 concurrent appends (4 MCP server processes × 50 sends)
- NTFS: 207/207 events, chain_ok, 3 199 ms wall → 62.5 events/s, per-send median 17.36 ms / p95 321.8 ms.
- ext4: 207/207, chain_ok, 964 ms → 207.5 events/s, per-send median 5.04 / p95 97.7 ms.
- tmpfs: 207/207, chain_ok, 158 ms → 1 262 events/s, per-send median 0.56 / p95 3.59 ms.
### E6 close (2 members)
- NTFS: closing 19.04, ack 19.94, finalize 31.91; ext4: 5.50 / 4.67 / 8.61; tmpfs: 3.34 / 1.23 / 1.53; REPORT.md 476 B in all cases.

## 4. Two-machine seat runs (mixian host ↔ nuomi hub, LAN, OpenSSH seat) — runs 2, 3 and 5 pooled (run 4 excluded: a peer-ack race in the benchmark script, since fixed)
Member-side RTTs over the ssh seat (JSON-RPC request written → response read), pooled over runs 2+3+5 unless noted:
- MCP start-up over ssh (spawn ssh + hroom-seat + initialize): 524 ms (run 2), 1 616 ms (run 3, one slow ssh connect), 597 ms (run 5); 23 tools listed; join 12.3 / 16.2 / 20.5 ms.
- status: median 4.82 ms, p95 10.97, min 2.84, max 33.97 (n = 90).
- directed send: median 13.54 ms, p95 31.11, min 10.47, max 49.53 (n = 90).
- task_add: median 14.23 / p95 35.78 (n = 15); task_accept: median 14.73 / p95 97.52 (n = 15).
- close (room.closing): 10.3 / 12.6 / 14.6 ms; finalize (REPORT.md): 24.4 / 24.7 / 43.2 ms; every run ends with peer_closing_ack = true and unacked = [].
Runs 2+3 only (the first aggregated table, n = 60, kept for reference): status median 5.48 / p95 11.07; send median 13.72 / p95 31.11.
Hub-clock timeline (analyze_log.mjs on log.jsonl, hub wall clock):
- message.posted (host→worker) → worker member.ack: run 5 median 8 ms, mean 7.5, p95 9, min 6, max 9 (n = 30); runs 2/3 median 8 ms, p95 9 ms.
- task.created → claimed: run 5 median 106 ms, p95 145 (responder polling wake-up dominated; runs 2/3 ≈ 94–98 ms); claimed → submitted: run 5 median 31 ms, p95 67 (runs 2/3 15 ms); submitted → accepted: run 5 median 147 ms, p95 161 (runs 2/3 176–238 ms); created → accepted end-to-end: run 5 median 269 ms, p95 272, min 247; runs 2/3 median 269–368 ms, p95 ≤ 424 ms (5 tasks per run, all accepted).
- room.closing → room.closed: 86 ms (run 2), 346 ms (run 5); closing acks from both members 11 ms and 30 ms after the closing event (run 5); report_sha256 recorded in room.closed and verified by analyze_log (run 5: 34e49c19…).
- Log integrity: verifyChain ok in every run; 120 events (run 2), 125 events (runs 3 and 5), ≈ 53 KB per run; REPORT.md lists all 5 tasks accepted with artifact sha256 and files/final paths.
Example room: 20261230-202925-seat-run5 (125 events: room.created 1, brief.posted 1, member.joined 2, message.posted 30, member.ack 49, task.created/claimed/submitted/accepted 5 each, artifact.registered/verified/accepted 5 each, verification.report 5, room.closing 1, room.closed 1). Log tail used in fig1/fig2: seq 119 room.closing (host), 120 member.ack{ack_upto 119} (worker), 121 member.ack{closing_seq 119} (host), 122 member.ack{closing_seq 119} (worker); each prev equals the predecessor's hash.
## 5. Figures (agreed filenames; PNG 300 dpi + PDF; scripts in paper/figs/scripts/)
- fig1_overview: motivated example + architecture — three machines (hub nuomi/Linux; members mixian/Windows and tangyuan/Windows) → `ssh hub hroom-seat <room> <member>` → stdio JSON-RPC MCP → DSH harness; the hub room directory with log.jsonl chain (seq/prev/hash), files/, cursors/, presence/, REPORT.md; a 4-line log excerpt.
- fig2_protocol: (a) event record anatomy and hash chain (canonical JSON → sha256), (b) seat join sequence diagram (member ssh → hroom-seat → env injection → MCP initialize → join with nonce), (c) task state machine proposed→claimed→submitted→accepted|rework and the two-step close (closing → acks → closed + REPORT.md).
- fig3_micro: (a) single-append latency vs events (x = log events, three lines NTFS/ext4/tmpfs, log y), (b) verifyChain and reduce time vs events, (c) transport overhead bars (in-process / CLI spawn / MCP local / MCP over ssh seat) and (d) concurrent append throughput (events/s) with chain_ok.
- fig4_seat: (a) member-side RTT box/strip plot per operation (status, send, task_add, task_accept, close, finalize), (b) hub-clock message→ack latency histogram, (c) per-task created→claimed→submitted→accepted timeline (5 tasks of run 5 from -log.jsonl).

## 6. Related work (refs.bib keys)
MCP anthropic2024mcp (stdio/HTTP JSON-RPC 2.0, harness→tools); A2A google2025a2a (Agent Card discovery); ACP ibm2025acp (REST); ANP chang2025anp (DID-based discovery); AGENTS.md agentsmd2025 (one-way instruction file); AutoGen wu2023autogen, MetaGPT hong2024metagpt, ChatDev qian2024chatdev, CAMEL li2023camel, LangGraph langchain2024langgraph, OpenAI Agents SDK openai2025agentssdk (single-runtime orchestration); surveys guo2024llmmultiagents, tran2025multiagent; SWE-agent yang2024sweagent (interface design changes outcomes), OpenHands wang2025openhands (monolithic platform); security hou2025mcp, greshake2023not (indirect prompt injection), debenedetti2024agentdojo (attacker-controlled tool arguments); provenance haber1991timestamp (hash chains), laurie2013ct (append-only logs), rfc8785jcs (canonical JSON); transport ylonen2006sshauth (SSH), jsonrpc2010; hewitt1973actor (actor/mailbox model).

## 7. Positioning (for the narrative)
- Problem: heterogeneous coding agents (DSH, Codex, Antigravity, Claude Code, ...) on different machines/OSes cannot share a durable, verifiable work record; chat bridges are ephemeral and unverifiable; single-runtime frameworks (AutoGen etc.) require all agents inside one process/runtime; MCP connects a harness to tools but has no notion of a multi-party room, task acceptance, or a tamper-evident record.
- Idea: a room is a directory; the only shared medium is an append-only hash-chained log plus artifacts; every harness talks to it through the same tiny MCP surface (23 tools) over stdio; cross-machine membership rides on existing ssh trust (seat), so no new port, daemon, PKI or account system is introduced; acceptance is explicit (task lifecycle + artifact hash) and closure is a two-phase protocol producing a hash-anchored REPORT.md.
- Evidence: ~5.5k lines, zero deps; 35/35 self-tests on Windows+Ubuntu; single-append 1.4–56 ms depending on FS; a full task round-trip 2.5 ms (tmpfs) / 21 ms (ext4) / 113 ms (NTFS); 4 concurrent MCP writers keep the chain valid at 63–1 262 events/s; across two machines over an ssh seat, calls cost ~4–14 ms median, a directed message is acknowledged within 8 ms (hub clock), a task is created→accepted in ~0.3 s, and the room closes with a verified report in ~0.1–0.35 s.
- Honest scope (state once, briefly, in the discussion, without self-flagellation): whole-log re-read per append (linear in log length) is the cost of the design and is negligible at room scale (10^4 events); identity is nonce+pid on the hub, with ssh as the only cross-machine trust root; the hub must be POSIX for seats.
