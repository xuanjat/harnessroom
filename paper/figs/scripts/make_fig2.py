"""fig2_protocol: (a) anatomy of one event record and its hash, (b) how a member reaches hroom-mcp through
the ssh seat, (c) task state machine and the two-step room close.
Field names, hash rule, seat steps, MCP tool names and state transitions follow paper/FACTS.md; the record
shown is the real seq 120 of bench/results/seat-run5-mixian-host-log.jsonl.
Sized for IEEE double column: 7.16 x 3.1 in, all text >= 7 pt.
Run:  python make_fig2.py   ->  ../fig2_protocol.{png,pdf}
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from plot_utils import (BLUE, DARK, GREEN, GREY, VERMILION, canvas, darrow, dbox, dtext, load_jsonl,  # noqa: E402
                        save, setup_style, short)
import matplotlib.pyplot as plt  # noqa: E402

setup_style()
MONO = "monospace"
FIG_W, FIG_H = 7.16, 3.1
fig = plt.figure(figsize=(FIG_W, FIG_H))
ax = canvas((0.0, 0.0, FIG_W, FIG_H), (0, FIG_W * 100), (0, FIG_H * 100))

# ---------------------------------------------------------------- data: the real seq 120 (and its predecessors)
ev = load_jsonl("seat-run5-mixian-host-log.jsonl")
by_seq = {e["seq"]: e for e in ev}
rec = by_seq[120]
assert rec["prev"] == by_seq[119]["hash"] and by_seq[119]["prev"] == by_seq[118]["hash"]
chain = [by_seq[s] for s in (118, 119, 120)]

# ================================================================ (a) event record anatomy
RX, RY, RW = 6, 136, 236
lines = [
    "{",
    f'  v: {rec["v"]}, seq: {rec["seq"]},',
    f'  mid: "{rec["mid"]}",',
    f'  ts: "{rec["ts"]}",',
    f'  room: "{rec["room"]}",',
    f'  from: "{rec["from"]}",',
    f'  to: {json.dumps(rec["to"])},',
    f'  kind: "{rec["kind"]}",',
    f'  body: {json.dumps(rec["body"])},',
    f'  prev: "{short(rec["prev"], 8)}",',
    f'  hash: "{short(rec["hash"], 8)}"',
    "}",
]
LH = 12.5
RH = len(lines) * LH + 10
dbox(ax, RX, RY, RW, RH, fc="white", ec=DARK, lw=0.7, pad=1.5)
ys = []
for i, ln in enumerate(lines):
    y = RY + RH - 5 - LH / 2 - i * LH
    ys.append(y)
    col, weight = DARK, "normal"
    if ln.lstrip().startswith("prev"):
        col, weight = VERMILION, "bold"
    if ln.lstrip().startswith("hash"):
        col, weight = BLUE, "bold"
    dtext(ax, RX + 7, y, ln, size=7.5, family=MONO, color=col, weight=weight)
y_prev, y_hash = ys[9], ys[10]
dtext(ax, 6, FIG_H * 100 - 7, "(a)", size=9, weight="bold", va="center")

# canonical JSON -> SHA-256 loop from the record (all fields except hash) back into the hash field
LX = 346
ax.plot([RX + RW, LX, LX], [ys[3], ys[3], y_hash], color=BLUE, lw=0.7, zorder=3)
darrow(ax, (LX, y_hash), (RX + RW + 1, y_hash), color=BLUE, lw=0.7, ms=6)
dtext(ax, LX - 7, ys[3] - 10, "canonical JSON", size=7.5, color=BLUE, ha="right")
dtext(ax, LX - 7, ys[3] - 20, "sorted keys", size=7.5, color=BLUE, ha="right")
dtext(ax, LX - 7, ys[3] - 30, "→ SHA-256", size=7.5, color=BLUE, ha="right")

# three consecutive events; the middle one's hash is the record's prev
CY = 94
for i, e in enumerate(chain):
    x = 6 + i * 68
    ec = BLUE if e is rec else DARK
    dbox(ax, x, CY, 60, 36, fc="#EEF4FA" if e is rec else "white", ec=ec, lw=0.7, pad=1.5)
    dtext(ax, x + 30, CY + 25, f"seq {e['seq']}", size=7.5, weight="bold", color=ec, ha="center")
    dtext(ax, x + 30, CY + 12, short(e["hash"]), size=7.5, family=MONO, ha="center")
    if i:
        darrow(ax, (x - 8, CY + 12), (x - 1.5, CY + 12), color=VERMILION, ms=5)
darrow(ax, (6 + 68 + 30, CY + 37), (6 + 68 + 30, RY - 1), color=VERMILION, lw=0.7, ms=5)
dtext(ax, 6 + 68 + 36, (CY + 37 + RY) / 2, "prev", size=7.5, color=VERMILION, weight="bold")
dtext(ax, 6 + 68 * 2 + 60 + 10, CY + 27, "hash = sha256(canonical JSON,", size=7.5, color="#444444", ha="left")
dtext(ax, 6 + 68 * 2 + 60 + 10, CY + 15, "sorted keys, no hash field)", size=7.5, color="#444444", ha="left")

# ================================================================ (b) seat + MCP sequence diagram
X_MEM, X_SSH, X_HUB = 420, 545, 660
TOP, BOT = 270, 80
for x, lab, col, w in ((X_MEM, "member process\n(mixian)", BLUE, "bold"), (X_SSH, "ssh client\n↔ sshd", DARK, "normal"),
                       (X_HUB, "hroom-seat →\nhroom-mcp (hub)", GREEN, "bold")):
    dtext(ax, x, TOP + 30, lab, size=7.5, ha="center", weight=w, color=col, va="center")
    ax.plot([x, x], [TOP + 16, BOT], color="#999999", lw=0.6, ls=(0, (3, 3)), zorder=1)


def msg(y, x1, x2, text, color=DARK, ls="-", dy=3):
    darrow(ax, (x1, y), (x2, y), color=color, lw=0.7, ms=6, ls=ls)
    dtext(ax, (x1 + x2) / 2, y + dy, text, size=7.5, family=MONO, ha="center", color=color, va="bottom")


msg(TOP, X_MEM, X_HUB, "ssh -T hub hroom-seat <room> <member>")
dbox(ax, X_HUB - 224, 200, 224, 56, fc="#F2F8F5", ec=GREEN, lw=0.7, pad=1.5)
for k, ln in enumerate(["load seats/<room>/<member>.json (0600)", "clear inherited HROOM_* variables",
                        "inject HROOM_ROOM · MEMBER · NONCE", "HARNESS · ROLE → exec hroom-mcp"]):
    dtext(ax, X_HUB - 216, 245 - k * 12, ln, size=7.5, family=MONO, color=DARK)
y = 184
for call, ret in (("initialize · tools/list", "serverInfo hroom · 23 tools"),
                  ("join", "ok · nonce_sha256 in presence/"),
                  ("wait (long poll)", "{events, token, ack_upto, next_seq}"),
                  ("ack {token}", "member.ack appended · cursor updated")):
    msg(y, X_MEM, X_HUB, call, color=BLUE)
    y -= 12
    msg(y, X_HUB, X_MEM, ret, color=BLUE, ls="--")
    y -= 18
assert y + 18 >= BOT - 2, y  # the last arrow drawn sits at y+18
dtext(ax, 356, FIG_H * 100 - 7, "(b)", size=9, weight="bold", va="center")

# ================================================================ (c) task state machine + two-step close, one row
SY0, SH0, SW0, GAP0 = 20, 30, 82, 20
states = [("proposed", "task_add", DARK), ("claimed", "lease 15 min", DARK), ("submitted", "≥ 1 artifact", DARK),
          ("accepted", "→ files/final/", DARK), ("room.closing", "+120 s deadline", GREEN),
          ("member.ack", "closing_seq ×n", VERMILION), ("room.closed", "report_sha256", GREEN)]
for i, (name, sub, col) in enumerate(states):
    x = 8 + i * (SW0 + GAP0)
    dbox(ax, x, SY0, SW0, SH0, fc="white", ec=BLUE if i < 4 else col, lw=0.8, pad=3)
    dtext(ax, x + SW0 / 2, SY0 + 20, name, size=7.5, weight="bold", color=BLUE if i < 4 else col, ha="center")
    dtext(ax, x + SW0 / 2, SY0 + 8, sub, size=7.5, color="#444444", ha="center")
    if i:
        darrow(ax, (x - GAP0 + 1, SY0 + SH0 / 2), (x - 1, SY0 + SH0 / 2), ms=6)
labels = ["task_claim", "task_submit", "task_accept", "all tasks accepted", "ack --closing", "finalize"]
for i, lab in enumerate(labels):
    dtext(ax, 8 + (i + 1) * SW0 + i * GAP0 + GAP0 / 2, SY0 + SH0 + 4, lab, size=7.5, ha="center", va="bottom", color="#444444")
# rework: submitted -> claimed (below the states)
xs, xc = 8 + 2 * (SW0 + GAP0) + SW0 / 2, 8 + 1 * (SW0 + GAP0) + SW0 / 2
ax.plot([xs, xs], [SY0 - 1, SY0 - 8], color=VERMILION, lw=0.7, zorder=3)
ax.plot([xc, xc], [SY0 - 1, SY0 - 8], color=VERMILION, lw=0.7, zorder=3)
darrow(ax, (xs, SY0 - 8), (xc, SY0 - 8), color=VERMILION, lw=0.7, ms=6)
dtext(ax, (xs + xc) / 2 + 60, SY0 - 8, "task_reject → rework", size=7.5, ha="left", va="center", color=VERMILION)
dtext(ax, 8, 76, "(c)", size=9, weight="bold", va="center")

print("fig2 record:", json.dumps({k: rec[k] for k in ("v", "seq", "mid", "ts", "room", "from", "to", "kind", "body")}))
print("fig2 chain:", [(e["seq"], e["kind"], e["hash"][:15]) for e in chain])
print("fig2 sequence bottom y", y)
for p in save(fig, "fig2_protocol"):
    print("wrote", p)