"""fig3_micro: single-machine microbenchmarks (bench/results/{mixian,nuomi-ext4,nuomi-tmpfs}.json)
plus the member-side status RTT over the ssh seat for panel (d).

(a) single-append latency vs log length: median, p95 whiskers, batch-of-200 median (dashed)
(b) verifyChain time vs log length           (c) reduce time vs log length
(d) transport overhead of one status call    (e) concurrent appends (4 MCP writers x 50 sends)
Sized for IEEE double column: 7.16 x 3.1 in, all text >= 7 pt.
Run:  python make_fig3.py   ->  ../fig3_micro.{png,pdf}
"""
from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from plot_utils import (BLUE, DARK, FS_FILES, FS_ORDER, FS_STYLE, GREY, VERMILION,  # noqa: E402
                        load_json, median, panel_label, p95, seat_runs, seat_series, save, setup_style)
import numpy as np  # noqa: E402
from matplotlib.ticker import ScalarFormatter  # noqa: E402
import matplotlib.pyplot as plt  # noqa: E402

setup_style()
data = {fs: load_json(FS_FILES[fs]) for fs in FS_ORDER}
runs = seat_runs()                                   # seat runs 2, 3, 5
seat_status = seat_series("status_ms", runs)         # n = 90
assert len(seat_status) == 90

fig = plt.figure(figsize=(7.16, 3.1))


def axes_in(x, y, w, h):
    """add_axes from inch coordinates (figure is 7.16 x 3.1 in)."""
    return fig.add_axes([x / 7.16, y / 3.1, w / 7.16, h / 3.1])


H = 0.88                                  # axes height of every panel
Y0, Y1 = 1.80, 0.50                       # bottom of the top / bottom row

x = np.array([c["events"] for c in data["NTFS"]["chain"]])
xlabels = [str(v) for v in x]
XT = [0, 2, 3]                              # 2031 and 3031 are too close for adjacent labels; (c) staggers all four
DASH = (0, (2.5, 1.8))

# ----------------------------------------------------------------- (a) append latency
ax = axes_in(0.45, Y0, 2.95, H)
for fs in FS_ORDER:
    col, mk, ls, name = FS_STYLE[fs]
    med = np.array([c["append_single_ms"]["median"] for c in data[fs]["chain"]])
    hi = np.array([c["append_single_ms"]["p95"] for c in data[fs]["chain"]])
    batch = [c["append_batch200_ms"]["median"] for c in data[fs]["chain"]]
    ax.errorbar(x, med, yerr=[np.zeros_like(med), hi - med], color=col, marker=mk, ls=ls,
                label=name, capsize=2, elinewidth=0.7, markeredgewidth=0.7)
    ax.plot(x, batch, color=col, ls=DASH, marker=mk, mfc="white", mec=col, lw=0.8,
            ms=2.6, markeredgewidth=0.7, zorder=5)
ax.plot([], [], color=DARK, ls=DASH, marker="o", mfc="white", ms=2.6, lw=0.8,
        label="batch of 200 (median)")
ax.set_yscale("log")
ax.set_ylim(1, 100)
ax.set_yticks([1, 2, 5, 10, 20, 50, 100])
ax.yaxis.set_major_formatter(ScalarFormatter())
ax.yaxis.set_minor_locator(plt.NullLocator())
ax.set_xticks(x[XT])
ax.set_xticklabels([xlabels[i] for i in XT])
XLIM = (-200, 12500)
ax.set_xlim(*XLIM)
ax.set_xlabel("events in log.jsonl")
ax.set_ylabel("append latency (ms, log scale)")
ax.grid(axis="y")
panel_a = ax

# ----------------------------------------------------------------- (b) verifyChain, (c) reduce
def scaling_panel(gsp, key: str, ylabel: str, ylim, yticks, showx: bool, stagger: bool = False):
    ax = gsp
    for fs in FS_ORDER:
        col, mk, ls, _ = FS_STYLE[fs]
        med = np.array([c[key]["median"] for c in data[fs]["chain"]])
        hi = np.array([c[key]["p95"] for c in data[fs]["chain"]])
        ax.errorbar(x, med, yerr=[np.zeros_like(med), hi - med], color=col, marker=mk, ls=ls,
                    capsize=2, elinewidth=0.7, markeredgewidth=0.7)
    ax.set_xticks(x)
    ax.set_xlim(*XLIM)
    ax.set_ylim(*ylim)
    ax.set_yticks(yticks)
    ax.set_ylabel(ylabel)
    ax.grid(axis="y")
    if not stagger:
        ax.set_xticks(x[XT])
        ax.set_xticklabels([xlabels[i] for i in XT])
    if showx:
        ax.set_xlabel("events in log.jsonl", labelpad=24 if stagger else None)
    else:
        ax.tick_params(labelbottom=False)
    if stagger:                                   # alternate the four tick labels on two rows
        ax.tick_params(axis="x", labelbottom=False)
        for i, (xi, lab) in enumerate(zip(x, xlabels)):
            ax.annotate(lab, (xi, 0), xycoords=("data", "axes fraction"), xytext=(0, -3 - 10 * (i % 2)),
                        textcoords="offset points", ha="center", va="top", fontsize=7.5)
    return ax

ax_b = scaling_panel(axes_in(4.25, Y0, 2.85, H), "verify_chain_ms", "verifyChain (ms)", (0, 150), [0, 50, 100, 150], True)
ax_c = scaling_panel(axes_in(0.45, Y1, 1.25, H), "reduce_ms", "reduce (ms)", (0, 3.2), [0, 1, 2, 3], True)   # same ticks as (a)/(b): 2031, 6031, 11031

# ----------------------------------------------------------------- (d) transport overhead
ax = axes_in(2.65, Y1, 1.60, H)
tr = {fs: data[fs]["transport"] for fs in FS_ORDER}
vals_ntfs = [tr["NTFS"]["inprocess_status_ms"]["median"], tr["NTFS"]["cli_status_ms"]["median"],
             tr["NTFS"]["mcp"]["status_ms"]["median"], None]
vals_ext4 = [tr["ext4"]["inprocess_status_ms"]["median"], tr["ext4"]["cli_status_ms"]["median"],
             tr["ext4"]["mcp"]["status_ms"]["median"], None]
ssh = median(seat_status)
labels = ["in-process\nstatus", "CLI hroom status\n(process spawn)",
          "MCP status call\n(local server)", "MCP status call\n(over ssh seat)"]
ys = np.array([3, 2, 1, 0])
h = 0.3


def vlabel(v):
    return f"{v:.2f}" if v < 10 else f"{v:.0f}"


for y, a, b in zip(ys, vals_ntfs, vals_ext4):
    if a is not None:
        ax.barh(y + 0.19, a, height=h, color=BLUE, edgecolor=BLUE, lw=0.4)
        ax.barh(y - 0.19, b, height=h, color=VERMILION, edgecolor=VERMILION, lw=0.4)
        ax.text(a * 1.2, y + 0.19, vlabel(a), va="center", ha="left", fontsize=7.5, color=BLUE)
        ax.text(b * 1.2, y - 0.19, vlabel(b), va="center", ha="left", fontsize=7.5, color=VERMILION)
ax.barh(0, ssh, height=2 * h, color=DARK, edgecolor=DARK, lw=0.4)
ax.text(ssh / 1.15, 0, vlabel(ssh), va="center", ha="right", fontsize=7.5, color="white")
ax.text(ssh * 1.25, 0, "over ssh seat, n=90", va="center", ha="left", fontsize=7.5, color=DARK)
ax.set_xscale("log")
ax.set_xlim(0.03, 3000)
ax.set_xticks([0.1, 1, 10, 100])
ax.set_xticklabels(["0.1", "1", "10", "100"])
ax.xaxis.set_minor_locator(plt.NullLocator())
ax.set_yticks(ys)
ax.set_yticklabels(labels)
ax.set_ylim(-0.6, 3.6)
ax.set_xlabel("status call latency (ms, log scale)")
ax.grid(axis="x")
ax.axhline(0.5, color="#BBBBBB", lw=0.5)
panel_d = ax

# ----------------------------------------------------------------- (e) concurrent appends
ax = axes_in(5.00, Y1, 2.10, H)
conc = {fs: data[fs]["concurrent"] for fs in FS_ORDER}
thr = [conc[fs]["throughput_events_per_s"] for fs in FS_ORDER]
cols = [FS_STYLE[fs][0] for fs in FS_ORDER]
xs = np.arange(3)
bars = ax.bar(xs, thr, width=0.62, color=cols, edgecolor=cols, lw=0.4)
ticklabels = []
for i, (fs, b) in enumerate(zip(FS_ORDER, bars)):
    c = conc[fs]
    assert c["events_observed"] == c["events_expected"] and c["chain_ok"], fs
    ax.text(b.get_x() + b.get_width() / 2, thr[i] + 40, f"{thr[i]:.0f}", ha="center", va="bottom", fontsize=7.5)
    ticklabels.append(f"{fs}\n{c['wall_ms']:.0f} ms wall")
ax.set_xticks(xs)
ax.set_xticklabels(ticklabels)
ax.set_ylim(0, 1750)
ax.set_yticks([0, 500, 1000, 1500])
ax.set_ylabel("concurrent appends (events/s)")
ax.set_xlabel("4 MCP server processes × 50 sends")
ax.text(0.04, 0.97, "207/207 events · chain ok (all three)", transform=ax.transAxes,
        ha="left", va="top", fontsize=7.5, color=DARK)
ax.grid(axis="y")
panel_e = ax

# ----------------------------------------------------------------- shared legend for the scaling panels
handles = [plt.Line2D([], [], color=FS_STYLE[fs][0], marker=FS_STYLE[fs][1], ls=FS_STYLE[fs][2],
                      ms=3.2, lw=0.8, label=FS_STYLE[fs][3]) for fs in FS_ORDER]
handles.append(plt.Line2D([], [], color=DARK, ls=DASH, marker="o", mfc="white", ms=2.6, lw=0.8,
                          label="batch of 200 appends (median)"))
fig.legend(handles=handles, loc="upper center", ncol=4, fontsize=7.5, frameon=False, bbox_to_anchor=(0.5, 1.0),
           handlelength=2.0, columnspacing=1.6)

# ----------------------------------------------------------------- panel labels
panel_label(panel_a, "(a)")
panel_label(ax_b, "(b)")
panel_label(ax_c, "(c)")
panel_label(panel_d, "(d)")
panel_label(panel_e, "(e)")

# ----------------------------------------------------------------- numbers used (printed for the record)
print("fig3 numbers")
for fs in FS_ORDER:
    print(" ", fs, "append1 med", [c["append_single_ms"]["median"] for c in data[fs]["chain"]],
          "p95", [c["append_single_ms"]["p95"] for c in data[fs]["chain"]],
          "batch200", [c["append_batch200_ms"]["median"] for c in data[fs]["chain"]])
    print(" ", fs, "verify med", [c["verify_chain_ms"]["median"] for c in data[fs]["chain"]],
          "p95", [c["verify_chain_ms"]["p95"] for c in data[fs]["chain"]],
          "reduce med", [c["reduce_ms"]["median"] for c in data[fs]["chain"]],
          "p95", [c["reduce_ms"]["p95"] for c in data[fs]["chain"]],
          "thr", conc[fs]["throughput_events_per_s"], "wall", conc[fs]["wall_ms"])
print("  transport NTFS", vals_ntfs, "ext4", vals_ext4, "ssh seat median", round(ssh, 3), "n", len(seat_status))

for p in save(fig, "fig3_micro"):
    print("wrote", p)