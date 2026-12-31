# Figure scripts — HarnessRoom paper

Re-renders `paper/figs/fig1_overview`, `fig2_protocol`, `fig3_micro`, `fig4_seat` (`.png` 300 dpi + `.pdf` vector, TrueType embedded via `pdf.fonttype 42`).

## How to re-run

```powershell
$py = '<venv-with-matplotlib>\Scripts\python.exe'   # matplotlib 3.11, numpy 2.6, Pillow; Arial + Consolas installed
$scripts = '<HarnessRoom_dev>\paper\figs\scripts'
foreach ($f in 'make_fig1','make_fig2','make_fig3','make_fig4') { & $py "$scripts\$f.py" }
```

Each script prints the exact numbers it drew (medians, p95, n, event seqs) before writing the files, so a re-run is self-checking.
`plot_utils.py` must be imported **before** matplotlib (it sets `MPLCONFIGDIR=paper/figs/.mplconfig` so the font cache stays inside the repo); every `make_fig*.py` does this. On this machine the PowerShell here-string mangles quotes, so edit scripts with a file editor, not `@"…"@ | python -`.

## Canvas and type (fixed by paper/main.tex)

* Canvas 7.16 × 3.1 in; `savefig.bbox = tight` → tight sizes fig1 7.20 × 3.14, fig2 7.20 × 3.15, fig3 7.11 × 3.07, fig4 7.21 × 2.94 in (≈ 518 × 226 pt). Included at `width=\textwidth` with a height cap, nothing is scaled below 0.98.
* Fonts (after paper-writer's request of 2026-12-30): base / axis labels 8.5 pt, tick labels 7.5 pt, legends 7.5 pt, in-figure annotations 7.5 pt, diagram headers 8.5 pt bold, panel labels 9 pt bold. Nothing below 7.5 pt.
* Palette = Okabe–Ito: NTFS / host / member process `#0072B2`, ext4 / worker `#D55E00`, tmpfs / hub `#009E73`; neutral `#333333`, `#7F7F7F`, `#E6E6E6`.
* Glyphs: Arial has no U+27F7 (⟷) — use ↔ (U+2194); → (U+2192), ·, —, ×, ≥ are fine.

## Data sources (nothing is typed in by hand)

| Figure | Source files under `bench/results/` | Panels |
|---|---|---|
| fig1_overview | `seat-run5-mixian-host-log.jsonl` (events 119–122), `paper/FACTS.md` for the protocol text | single diagram: hub layout, hash chain of four real events, two member machines over `ssh -T hub hroom-seat` |
| fig2_protocol | same log (event 120 verbatim, events 118–120 hashes), FACTS.md | (a) record + SHA-256 loop, (b) seat/MCP sequence, (c) task state machine + two-step close |
| fig3_micro | `mixian.json` (NTFS), `nuomi-ext4.json`, `nuomi-tmpfs.json`, `seat-run{2,3,5}-mixian-host.json` for (d) | (a) append latency vs log length, (b) verifyChain, (c) reduce, (d) transport cost of one status call, (e) concurrent appends |
| fig4_seat | `seat-run{2,3,5}-mixian-host.json`, `seat-run{3,5}-mixian-host-log.jsonl`, `seat-run5-mixian-host-analysis.json` | (a) tool-call round trip over the seat, (b) message→ack per event, (c) run-5 task timeline + close |

Conventions: p95 = `numpy.percentile(a, 95, method="higher")`; whiskers in fig3(a–c) are median → p95 (upper only); the dashed open-marker series in fig3(a) is the median of the 200-append batches at the same log length. Seat runs are pooled 2 + 3 + 5 (`seat_runs()` / `seat_series()` in `plot_utils.py`).

## Numbers drawn (printed by the scripts, cross-checked against paper/FACTS.md)

**fig3 — chain length 2031 / 3031 / 6031 / 11031 events**

| metric (median ms) | NTFS | ext4 | tmpfs |
|---|---|---|---|
| append single | 15.64 / 18.25 / 28.66 / 56.16 | 3.36 / 4.54 / 7.88 / 14.03 | 1.43 / 2.18 / 5.52 / 11.13 |
| append single p95 | 19.67 / 20.02 / 33.47 / 58.97 | 4.27 / 5.65 / 9.86 / 16.50 | 1.96 / 2.92 / 6.63 / 13.37 |
| append batch of 200 | 20.11 / 23.53 / 36.04 / 54.93 | 5.38 / 6.41 / 11.14 / 17.28 | 3.31 / 4.36 / 8.15 / 14.03 |
| verifyChain | 24.75 / 30.99 / 68.29 / 123.63 | 10.20 / 17.01 / 28.18 / 49.82 | 10.20 / 15.69 / 28.07 / 49.63 |
| reduce | 0.24 / 0.38 / 0.89 / 1.44 (p95 at 11031: 2.87) | 0.08 / 0.25 / 0.27 / 0.53 | 0.09 / 0.13 / 0.26 / 0.54 |

(d) one `status` call, median ms: in-process 2.61 / 0.04 / 0.02; CLI `hroom status` (process spawn) 198.2 / 46.5 / 44.8; MCP `status` on a local server 4.48 / 0.09 / 0.08 (NTFS / ext4 / tmpfs); over the ssh seat 4.82 ms (pooled n = 90, runs 2+3+5). Underlying: MCP send 17.12 / 2.30 / 0.36, node startup 101.99 / 18.70 / 17.94, MCP server startup 141.39 / 34.58 / 26.15, task op 111.70 / 19.58 / 3.07 (NTFS / ext4 / tmpfs).
(e) 4 MCP server processes × 50 sends: 207/207 events, chain ok on all three; wall 3199.3 / 964.1 / 158.4 ms → 62.5 / 207.5 / 1262.5 events/s (NTFS / ext4 / tmpfs).

**fig4 — seat (ssh from mixian to nuomi)**

(a) member-side round trip, pooled n: status n=90 median 4.82 ms (p95 10.97, min 2.84, max 33.97); send n=90 13.54 (31.11, 10.47–49.53); task_add n=15 14.23 (35.78, 10.70–35.78); task_accept n=15 14.73 (97.52, 9.84–97.52); close n=3 12.63 (10.26–14.57); finalize n=3 24.71 (24.44–43.19). Per run: join 16.18 / 20.49 / 12.26 ms; seat startup 523.8 / 1615.7 / 596.6 ms (runs 2 / 3 / 5 — not drawn).
(b) hub-clock `message.posted` → first later worker `member.ack` with `ack_upto ≥ seq`, reconstructed event by event from the logs (analysis.json stores only summary stats): run 3 n=30 median 8 ms, p95 9, min 5, max 9, counts in 1-ms bins 5..9 = [1, 1, 3, 17, 8]; run 5 n=30 median 8, p95 9, min 6, max 9, counts [0, 2, 12, 14, 2]. Run-5 values equal `analysis.json.message_to_ack_ms` (asserted in the script).
(c) run 5, ms since the first `task.created` (20:31:29.598), created / claimed / submitted / accepted: T1 0 / 19 / 86 / 247; T2 28 / 108 / 139 / 296; T3 40 / 146 / 164 / 311; T4 51 / 173 / 204 / 323; T5 67 / 212 / 229 / 336 (analysis.json medians: created→claim 106, claim→submit 31, submit→accept 147, created→accept 269). Close: `room.closing` 350, `member.ack` at 356 (worker, ack_upto 119), 361 (host, closing_seq 119), 380 (worker, closing_seq 119), 400 (host, ack_upto 121), 676 (host, ack_upto 122), `room.closed` 696 → 346 ms = `analysis.json.closing_to_closed_ms`.

**fig1 / fig2 — the real chain tail of seat run 5 (`log.jsonl`, 125 events, host `mixian-host`, worker `nuomi-worker`)**

| seq | kind | from | body | prev | hash |
|---|---|---|---|---|---|
| 118 | member.ack | nuomi-worker | — | … | sha256:504815a2… |
| 119 | room.closing | mixian-host | ack_deadline +120 s | 504815a2… | f25bc895… |
| 120 | member.ack | nuomi-worker | {ack_upto: 119} | f25bc895… | 4994cfdf… |
| 121 | member.ack | mixian-host | {closing_seq: 119, ack_upto: 120} | 4994cfdf… | 76bcd9fc… |
| 122 | member.ack | nuomi-worker | {closing_seq: 119, ack_upto: 121} | 76bcd9fc… | 2465fb1a… |

Event 120 is reproduced verbatim in fig2(a): `mid "20261230T203129-nuomi-worker-120"`, `ts "2026-12-30T20:31:29.954+08:00"`, `room "20261230-202925-seat-run5"`, `to ["*"]`. Each `prev` equals the predecessor's `hash` (asserted).

## Discrepancies noticed while drawing (figures follow the JSON/logs and state n)

1. FACTS.md says seat run 5 has **130 events**; the log and `analysis.json` both have **125**.
2. FACTS.md lists seat startup for runs 2/3/5 as 524 / 597 / 654 ms; `seat-run3-mixian-host.json` says **1615.7 ms** (runs 2 and 5 agree). Startup is therefore not drawn.
3. FACTS.md quotes status 5.48 ms / send 13.72 ms for n=60 (runs 2+3); pooled over runs 2+3+5 (n=90) the medians are **4.82 / 13.54 ms**. fig3(d) and fig4(a) use the n=90 pool and say so.
4. The lead's sketch used chain seqs 124–127; the real tail of run 5 is 119–122, which is what fig1/fig2 show.
5. Seat run 3's worker is labelled `legion-feng` in its log (fig4(b) only says "run 3").

## What the figures deliberately do not show

* Per-run seat startup and join times (fig4a is per tool call only).
* The second member machine `tangyuan` in fig1 is illustrative of the deployment; every measurement came from mixian (host) → nuomi (hub/worker) only.
* fig4(b) is a reconstruction from the raw logs; the hub does not persist per-event message→ack latencies.
* fig3(d) compares medians only; the per-call distributions behind the ssh bar are in fig4(a).
