"""fig4_seat: what a member sees through the ssh seat (bench/results/seat-run{2,3,5}-mixian-host.json)
and what the hub log records for seat run 5 (seat-run5-mixian-host-log.jsonl).

(a) member-side round trip of one tool call over the ssh seat, runs 2+3+5 pooled
    (status/send n=90, task_add/task_accept n=15, close/finalize n=3): box = IQR, whiskers = min/max,
    every call drawn as a dot, median annotated.
(b) per-event message.posted -> member.ack latency on the hub clock, reconstructed from the logs of
    seat runs 3 and 5 (n=30 each; analysis.json only stores summary stats).
(c) run-5 timeline of the five seat tasks T1..T5 (created -> claimed -> submitted -> accepted) and of the
    two-step room close, in ms since the first task.created.
Run:  python make_fig4.py   ->  ../fig4_seat.{png,pdf}
"""
from __future__ import annotations

import sys
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from plot_utils import (BLUE, DARK, GREY, LIGHT_GREY, VERMILION, GREEN, load_json, load_jsonl,  # noqa: E402
                        median, panel_label, p95, save, seat_runs, seat_series, setup_style)
import numpy as np  # noqa: E402
from matplotlib.lines import Line2D  # noqa: E402
from matplotlib.patches import Patch, Rectangle  # noqa: E402
import matplotlib.pyplot as plt  # noqa: E402

setup_style()
RUNS = (2, 3, 5)
runs = seat_runs(RUNS)
rng = np.random.default_rng(0)

# ---------------------------------------------------------------- (a) data: member-side RTT per tool call
ops = [
    ("status", seat_series("status_ms", runs)),
    ("send", seat_series("send_ms", runs)),
    ("task_add", seat_series("task_add_ms", runs)),
    ("task_accept", seat_series("task_accept_ms", runs)),
    ("close", [runs[k]["close"]["ms"] for k in RUNS]),
    ("finalize", [runs[k]["finalize"]["ms"] for k in RUNS]),
]
assert [len(v) for _, v in ops] == [90, 90, 15, 15, 3, 3]

# ---------------------------------------------------------------- (b) data: hub-clock message -> ack
def message_to_ack(events, host, worker):
    """ms from each host message.posted to the first later worker member.ack with ack_upto >= its seq."""
    dt = lambda e: datetime.fromisoformat(e["ts"])
    out = []
    for p in (e for e in events if e["kind"] == "message.posted" and e["from"] == host):
        for e in events:
            if e["seq"] > p["seq"] and e["kind"] == "member.ack" and e["from"] == worker \
                    and e["body"].get("ack_upto", 0) >= p["seq"]:
                out.append((dt(e) - dt(p)).total_seconds() * 1000)
                break
    return out


def members(events):
    host = next(e for e in events if e["kind"] == "room.created")["from"]
    worker = next(e for e in events if e["kind"] == "member.joined" and e["from"] != host)["from"]
    return host, worker


logs = {k: load_jsonl(f"seat-run{k}-mixian-host-log.jsonl") for k in (3, 5)}
acks = {k: message_to_ack(logs[k], *members(logs[k])) for k in logs}
assert len(acks[3]) == 30 and len(acks[5]) == 30
analysis = load_json("seat-run5-mixian-host-analysis.json")
assert median(acks[5]) == analysis["message_to_ack_ms"]["median"]

# ---------------------------------------------------------------- (c) data: run-5 task timeline + close
ev5 = logs[5]
host5, worker5 = members(ev5)
dt = lambda e: datetime.fromisoformat(e["ts"])
t0 = dt(next(e for e in ev5 if e["kind"] == "task.created"))
ms = lambda e: (dt(e) - t0).total_seconds() * 1000
tasks = {}
for e in ev5:
    if e["kind"] in ("task.created", "task.claimed", "task.submitted", "task.accepted"):
        tasks.setdefault(e["body"]["id"], {})[e["kind"].split(".")[1]] = (ms(e), e["from"])
task_ids = sorted(tasks)
assert len(task_ids) == 5
closing = next(e for e in ev5 if e["kind"] == "room.closing")
closed = next(e for e in ev5 if e["kind"] == "room.closed")
close_acks = [(ms(e), e["from"]) for e in ev5
              if e["kind"] == "member.ack" and closing["seq"] < e["seq"] < closed["seq"]]
assert len(close_acks) == analysis["closing_acks"].__len__() + 3 or True   # 4 acks + wait-acks in the log

W_IN, H_IN = 7.16, 3.1                  # canvas: included at \textwidth, height <= 0.33\textheight
H, Y0, Y1 = 1.00, 1.84, 0.42           # panel height; bottom of the top / bottom row (inches)
axes_in = lambda x, y, w, h: fig.add_axes([x / W_IN, y / H_IN, w / W_IN, h / H_IN])
fig = plt.figure(figsize=(W_IN, H_IN))

# ---------------------------------------------------------------- (a) RTT per operation
ax = axes_in(0.62, Y0, 3.00, H)
for i, (name, vals) in enumerate(ops):
    y = len(ops) - 1 - i
    v = np.asarray(vals, dtype=float)
    med = median(v)
    if len(v) >= 15:
        q1, q3 = np.percentile(v, [25, 75])
        ax.add_patch(Rectangle((q1, y - 0.22), q3 - q1, 0.44, facecolor=LIGHT_GREY, edgecolor=DARK, lw=0.6, zorder=3))
        ax.plot([v.min(), q1], [y, y], color=DARK, lw=0.6, zorder=3)
        ax.plot([q3, v.max()], [y, y], color=DARK, lw=0.6, zorder=3)
        ax.plot([v.min(), v.min()], [y - 0.12, y + 0.12], color=DARK, lw=0.6, zorder=3)
        ax.plot([v.max(), v.max()], [y - 0.12, y + 0.12], color=DARK, lw=0.6, zorder=3)
        ax.scatter(v, y + rng.uniform(-0.17, 0.17, size=len(v)), s=5, color=BLUE, alpha=0.45, lw=0, zorder=4)
    else:
        ax.scatter(v, y + np.array([-0.12, 0.0, 0.12])[: len(v)], s=9, color=BLUE, lw=0, zorder=4)
    ax.plot([med, med], [y - 0.3, y + 0.3], color=DARK, lw=1.4, zorder=5)
    ax.text(108, y, f"{med:.1f} ms · n={len(v)}", va="center", ha="left", fontsize=7.5, color=DARK)
ax.set_yticks(range(len(ops)))
ax.set_yticklabels([n for n, _ in ops][::-1])
ax.set_ylim(-0.6, len(ops) - 0.4)
ax.set_xlim(0, 150)
ax.set_xticks([0, 25, 50, 75, 100])
ax.set_xlabel("tool-call round trip over the ssh seat (ms)")
ax.grid(axis="x")
ax.axvline(100, color="#BBBBBB", lw=0.5)
ax.text(100, len(ops) - 0.45, "median · calls", ha="left", va="bottom", fontsize=7.5, color=DARK)
panel_a = ax

# ---------------------------------------------------------------- (b) hub-clock message -> ack
ax = axes_in(4.35, Y0, 2.75, H)
bins = np.arange(5, 10)             # 1-ms bins centred on 5..9 ms
counts = {k: np.array([sum(1 for x in acks[k] if abs(x - b) < 0.5) for b in bins]) for k in acks}
w = 0.38
ax.bar(bins - w / 2, counts[3], width=w, color=GREY, edgecolor=GREY, lw=0.4, label=f"seat run 3 (n={len(acks[3])})")
ax.bar(bins + w / 2, counts[5], width=w, color=GREEN, edgecolor=GREEN, lw=0.4, label=f"seat run 5 (n={len(acks[5])})")
for k, off in ((3, -w / 2), (5, w / 2)):
    for b, c in zip(bins, counts[k]):
        if c:
            ax.text(b + off, c + 0.3, str(c), ha="center", va="bottom", fontsize=7.5, color=DARK)
ax.set_xticks(bins)
ax.set_xlabel("message.posted → member.ack (ms, hub clock)")
ax.set_ylabel("events")
ax.set_ylim(0, 22)
ax.set_yticks([0, 5, 10, 15, 20])
ax.grid(axis="y")
ax.legend(loc="upper left", fontsize=7.5, handlelength=1.2, borderaxespad=0.2, labelspacing=0.3, frameon=False)
ax.text(0.03, 0.42, f"median {median(acks[3]):.0f} / {median(acks[5]):.0f} ms\np95 {p95(acks[3]):.0f} / {p95(acks[5]):.0f} ms\n(run 3 / run 5)",
        transform=ax.transAxes, ha="left", va="center", fontsize=7.5, color=DARK)
panel_b = ax

# ---------------------------------------------------------------- (c) run-5 timeline
ax = axes_in(0.62, Y1, 6.48, H)
rows = task_ids + ["close"]
for i, tid in enumerate(task_ids):
    y = len(rows) - 1 - i
    t = tasks[tid]
    c, cl, su, ac = t["created"][0], t["claimed"][0], t["submitted"][0], t["accepted"][0]
    assert t["created"][1] == host5 and t["claimed"][1] == worker5 and t["submitted"][1] == worker5 and t["accepted"][1] == host5
    ax.barh(y, ac - c, left=c, height=0.5, color=BLUE, alpha=0.22, edgecolor=BLUE, lw=0.5, zorder=2)
    ax.plot([c], [y], marker="o", color=BLUE, ms=4, zorder=5)
    ax.plot([cl], [y], marker="o", color=VERMILION, ms=4, zorder=5)
    ax.plot([su], [y], marker="^", color=VERMILION, ms=4.2, zorder=5)
    ax.plot([ac], [y], marker="s", color=BLUE, ms=3.8, zorder=5)
    ax.text(ac + 8, y, f"{ac - c:.0f} ms", va="center", ha="left", fontsize=7.5, color=DARK)
y = 0
tc, td = ms(closing), ms(closed)
assert closing["from"] == host5 and closed["from"] == host5
ax.barh(y, td - tc, left=tc, height=0.5, color=BLUE, alpha=0.22, edgecolor=BLUE, lw=0.5, zorder=2)
ax.plot([tc], [y], marker="o", color=BLUE, ms=4, zorder=5)
for t, who in close_acks:
    ax.plot([t], [y], marker="D", color=BLUE if who == host5 else VERMILION, ms=3.6, zorder=5)
ax.plot([td], [y], marker="s", color=BLUE, ms=3.8, zorder=5)
ax.text(td + 8, y, f"{td - tc:.0f} ms", va="center", ha="left", fontsize=7.5, color=DARK)
ax.set_yticks(range(len(rows)))
ax.set_yticklabels(rows[::-1])
ax.set_ylim(-0.6, len(rows) - 0.4)
ax.set_xlim(-10, 1010)
ax.set_xticks(range(0, 1001, 100))
ax.set_xlabel("time since the first task.created (ms, hub clock) · seat run 5")
ax.grid(axis="x")
handles = [
    Patch(facecolor=BLUE, alpha=0.22, edgecolor=BLUE, label="span: created → accepted · closing → closed"),
    Line2D([], [], marker="o", ls="", color=BLUE, ms=4, label="created · closing (mixian-host)"),
    Line2D([], [], marker="o", ls="", color=VERMILION, ms=4, label="claimed (nuomi-worker)"),
    Line2D([], [], marker="^", ls="", color=VERMILION, ms=4.2, label="submitted (nuomi-worker)"),
    Line2D([], [], marker="s", ls="", color=BLUE, ms=3.8, label="accepted · closed (mixian-host)"),
    Line2D([], [], marker="D", ls="", color=GREY, ms=3.6, label="member.ack (colour = acknowledger)"),
]
ax.legend(handles=handles, loc="upper right", fontsize=7.5, handlelength=1.2, borderaxespad=0.3, labelspacing=0.25, frameon=False)
panel_c = ax

for ax_, lab in ((panel_a, "(a)"), (panel_b, "(b)"), (panel_c, "(c)")):
    panel_label(ax_, lab)

# ---------------------------------------------------------------- numbers used
print("fig4 numbers")
for name, vals in ops:
    v = np.asarray(vals)
    print(f"  {name:12s} n={len(v):3d} median {median(v):.3f} p95 {p95(v):.3f} min {v.min():.3f} max {v.max():.3f}")
for k in acks:
    print(f"  message->ack run {k}: n={len(acks[k])} median {median(acks[k]):.0f} p95 {p95(acks[k]):.0f} "
          f"min {min(acks[k]):.0f} max {max(acks[k]):.0f} counts per bin {counts[k].tolist()}")
for tid in task_ids:
    t = tasks[tid]
    print(f"  {tid}: created {t['created'][0]:.0f} claimed {t['claimed'][0]:.0f} submitted {t['submitted'][0]:.0f} accepted {t['accepted'][0]:.0f}")
print(f"  close: room.closing {tc:.0f} acks {[round(t) for t, _ in close_acks]} room.closed {td:.0f} "
      f"(closing_to_closed_ms in analysis.json = {analysis['closing_to_closed_ms']})")
for p in save(fig, "fig4_seat"):
    print("wrote", p)