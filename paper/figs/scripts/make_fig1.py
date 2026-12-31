"""fig1_overview: the idea in one look.
Three machines (mixian host, tangyuan member, nuomi hub), the ssh seat + stdio JSON-RPC path between
them, and the room directory on the hub with four real consecutive events from bench/results/
seat-run5-mixian-host-log.jsonl (seq 119..122: the two-step close handshake) showing prev -> hash.
Run:  python make_fig1.py   ->  ../fig1_overview.{png,pdf}
"""
from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from plot_utils import (BLUE, DARK, GREEN, GREY, VERMILION, canvas, darrow, dbox, dtext, load_jsonl,  # noqa: E402
                        save, setup_style, short)
import matplotlib.pyplot as plt  # noqa: E402

setup_style()
MONO = "monospace"
FIG_W, FIG_H = 7.16, 3.1

# ---------------------------------------------------------------- data: four consecutive real events (run-5 log)
ev = load_jsonl("seat-run5-mixian-host-log.jsonl")
by_seq = {e["seq"]: e for e in ev}
chain = [by_seq[s] for s in (119, 120, 121, 122)]
for a, b in zip(chain, chain[1:]):                      # the chain really links
    assert b["prev"] == a["hash"]
room = by_seq[1]["body"]["room"] if "room" in by_seq[1]["body"] else chain[0]["room"]
members = [e["from"] for e in ev if e["kind"] == "member.joined"]
host = next(e for e in ev if e["kind"] == "room.created")["from"]


def body_line(e):
    b = e["body"]
    if e["kind"] == "room.closing":
        return "ack_deadline +120 s"
    if e["kind"] == "member.ack" and "closing_seq" in b:
        return f"closing_seq {b['closing_seq']}"
    if e["kind"] == "member.ack":
        return f"ack_upto {b['ack_upto']}"
    return ""


fig = plt.figure(figsize=(FIG_W, FIG_H))
ax = canvas((0.0, 0.0, FIG_W, FIG_H), (0, FIG_W * 100), (0, FIG_H * 100))

# ---------------------------------------------------------------- hub box with the room directory
HUB = (16, 134, 684, 170)
dbox(ax, *HUB, fc="#F2F8F5", ec=GREEN, lw=0.9, pad=2)
dtext(ax, HUB[0] + 12, HUB[1] + HUB[3] - 13, "nuomi · Ubuntu · hub", size=8.5, weight="bold")
dtext(ax, HUB[0] + 12, HUB[1] + HUB[3] - 25, "~/.harnessroom/rooms/<room>/", size=7.5, family=MONO)
tree = ["log.jsonl", "files/", "cursors/", "presence/", "seats/", "REPORT.md"]
TY = HUB[1] + 42
dbox(ax, HUB[0] + 10, TY, 86, 6 * 11 + 6, fc="white", ec="#BBBBBB", lw=0.5, pad=1)
for i, name in enumerate(tree):
    dtext(ax, HUB[0] + 18, TY + 6 * 11 - 2 - i * 11, name, size=7.5, family=MONO,
          weight="bold" if i == 0 else "normal", color=DARK if i == 0 else "#444444")

# chain of four consecutive events
dtext(ax, 150, HUB[1] + HUB[3] - 38, "log.jsonl — append-only; every event carries the hash of its predecessor",
      size=7.5, color="#444444")
BW, BH, GAP = 118, 80, 20
x0, yb = 150, TY
for i, e in enumerate(chain):
    x = x0 + i * (BW + GAP)
    ec = BLUE if e["from"] == host else VERMILION
    dbox(ax, x, yb, BW, BH, fc="#FFFFFF" if e["from"] == host else "#FDF3EC", ec=ec, lw=0.7, pad=1.5)
    dtext(ax, x + 7, yb + BH - 10, f"seq {e['seq']} · {'host' if e['from'] == host else 'member'}", size=7.5, weight="bold", color=ec)
    dtext(ax, x + 7, yb + BH - 22, e["kind"], size=7.5, family=MONO)
    dtext(ax, x + 7, yb + BH - 33, body_line(e), size=7.5, color="#444444")
    dtext(ax, x + 7, yb + 20, f"prev {short(e['prev'])}", size=7.5, family=MONO, color=DARK)
    dtext(ax, x + 7, yb + 8, f"hash {short(e['hash'])}", size=7.5, family=MONO, color=DARK)
    if i:
        darrow(ax, (x - GAP, yb + 14), (x - 1.5, yb + 14), ms=6)
dtext(ax, 150, HUB[1] + 30, "hash = sha256(canonical JSON of the event without hash, keys sorted)",
      size=7.5, color="#444444")
dtext(ax, 150, HUB[1] + 17, "verifyChain → SEQ_GAP · PREV_MISMATCH · HASH_MISMATCH", size=7.5, color="#444444")

# ---------------------------------------------------------------- member machines
def machine(x, y, w, h, title, sub, ec):
    dbox(ax, x, y, w, h, fc="white", ec=ec, lw=0.9, pad=2)
    dtext(ax, x + 12, y + h - 13, title, size=8.5, weight="bold", color=ec)
    dtext(ax, x + 12, y + h - 25, sub, size=7.5, color="#444444")
    dtext(ax, x + 12, y + 11, "MCP client (stdio)", size=7.5, family=MONO, color=DARK)


MW, MH, MY = 270, 54, 6
machine(60, MY, MW, MH, "mixian · Windows 11", "DSH agent — host", BLUE)
machine(386, MY, MW, MH, "tangyuan · Windows 11", "agent — member", VERMILION)

# ---------------------------------------------------------------- connection labels + arrows member <-> hub
Y0, Y1 = MY + MH, HUB[1]
for xc in (60 + MW / 2, 386 + MW / 2):
    dtext(ax, xc, Y0 + 24, "ssh -T hub hroom-seat <room> <member>", size=7.5, family=MONO, ha="center")
    dtext(ax, xc, Y0 + 11, "stdio JSON-RPC 2.0 (MCP, 23 tools)", size=7.5, family=MONO, ha="center")
    darrow(ax, (xc - 45, Y0 + 32), (xc - 45, Y1 - 1), ms=7)                   # member opens the seat
    darrow(ax, (xc + 45, Y0 + 32), (xc + 45, Y1 - 1), style="<|-|>", ms=7)    # JSON-RPC both ways

print("fig1 numbers")
for e in chain:
    print(f"  seq {e['seq']} kind {e['kind']} from {e['from']} prev {e['prev'][:15]} hash {e['hash'][:15]} body {e['body']}")
print("  room", chain[0]["room"], "host", host, "members", members)
for p in save(fig, "fig1_overview"):
    print("wrote", p)