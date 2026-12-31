"""Shared style, palette and data helpers for the HarnessRoom paper figures.

Import order matters: this module sets MPLCONFIGDIR before importing matplotlib so
that the font cache lands inside paper/figs (keeps the scripts runnable on machines
where ~/.matplotlib is not writable).
"""
from __future__ import annotations

import json
import os
from pathlib import Path

HERE = Path(__file__).resolve().parent          # paper/figs/scripts
FIGS = HERE.parent                              # paper/figs
REPO = FIGS.parent.parent                       # HarnessRoom_dev
RESULTS = REPO / "bench" / "results"

os.environ.setdefault("MPLCONFIGDIR", str(FIGS / ".mplconfig"))

import matplotlib  # noqa: E402

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402

# ---------------------------------------------------------------- palette
# Okabe-Ito colour-blind-safe palette.
BLUE = "#0072B2"      # NTFS / host / member process
VERMILION = "#D55E00"  # ext4 / worker
GREEN = "#009E73"     # tmpfs / hub
GREY = "#7F7F7F"
DARK = "#333333"
LIGHT_GREY = "#E6E6E6"

FS_STYLE = {
    # label: (colour, marker, linestyle, human-readable name)
    "NTFS": (BLUE, "o", "-", "NTFS · mixian (Windows 11)"),
    "ext4": (VERMILION, "s", "--", "ext4 · nuomi (Ubuntu)"),
    "tmpfs": (GREEN, "^", ":", "tmpfs · nuomi (Ubuntu)"),
}
FS_ORDER = ["NTFS", "ext4", "tmpfs"]
FS_FILES = {"NTFS": "mixian.json", "ext4": "nuomi-ext4.json", "tmpfs": "nuomi-tmpfs.json"}

# ---------------------------------------------------------------- style
def setup_style() -> None:
    plt.rcParams.update({
        "font.family": "sans-serif",
        "font.sans-serif": ["Arial", "Helvetica", "DejaVu Sans"],
        "font.monospace": ["Consolas", "DejaVu Sans Mono", "Courier New"],
        "font.size": 8.5,
        "axes.labelsize": 8.5,
        "axes.titlesize": 8.5,
        "xtick.labelsize": 7.5,
        "ytick.labelsize": 7.5,
        "legend.fontsize": 7.5,
        "axes.linewidth": 0.6,
        "axes.spines.top": False,
        "axes.spines.right": False,
        "xtick.major.width": 0.6,
        "ytick.major.width": 0.6,
        "xtick.major.size": 2.5,
        "ytick.major.size": 2.5,
        "xtick.direction": "out",
        "ytick.direction": "out",
        "grid.color": "#CCCCCC",
        "grid.linewidth": 0.4,
        "grid.alpha": 0.8,
        "lines.linewidth": 1.1,
        "lines.markersize": 3.2,
        "errorbar.capsize": 1.8,
        "legend.frameon": False,
        "legend.handlelength": 1.8,
        "pdf.fonttype": 42,   # embed TrueType (IEEE: all fonts embedded)
        "ps.fonttype": 42,
        "savefig.dpi": 300,
        "savefig.bbox": "tight",
        "savefig.pad_inches": 0.02,
        "figure.dpi": 110,
        "axes.unicode_minus": False,
    })


def panel_label(ax, text: str, x: float = -0.02, y: float = 1.02, inside: bool = False) -> None:
    """Small bold (a)/(b)/(c) at the top-left corner of a panel."""
    if inside:
        ax.text(x, y, text, transform=ax.transAxes, fontsize=9, fontweight="bold",
                ha="left", va="top", zorder=10)
    else:
        ax.text(x, y, text, transform=ax.transAxes, fontsize=9, fontweight="bold",
                ha="right" if x < 0 else "left", va="bottom", zorder=10)


def save(fig, name: str) -> list[Path]:
    """Write <name>.png (300 dpi) and <name>.pdf (vector) into paper/figs/."""
    FIGS.mkdir(parents=True, exist_ok=True)
    out = []
    for ext in ("png", "pdf"):
        p = FIGS / f"{name}.{ext}"
        fig.savefig(p, dpi=300 if ext == "png" else None)
        out.append(p)
    plt.close(fig)
    return out


# ---------------------------------------------------------------- data helpers
def load_json(name: str):
    with open(RESULTS / name, encoding="utf-8") as fh:
        return json.load(fh)


def load_jsonl(name: str) -> list[dict]:
    with open(RESULTS / name, encoding="utf-8") as fh:
        return [json.loads(line) for line in fh if line.strip()]


def p95(values) -> float:
    """95th percentile with the convention used by bench/*.mjs (nearest-rank,
    numpy method='higher'): reproduces the p95 values quoted in FACTS.md."""
    return float(np.percentile(np.asarray(values, dtype=float), 95, method="higher"))


def median(values) -> float:
    return float(np.median(np.asarray(values, dtype=float)))


def seat_runs(keys=(2, 3, 5)) -> dict[int, dict]:
    return {k: load_json(f"seat-run{k}-mixian-host.json") for k in keys}


def seat_series(key: str, runs: dict[int, dict]) -> list[float]:
    return [x for r in runs.values() for x in r[key]]


def fmt_ms(v: float, digits: int = 1) -> str:
    return f"{v:.{digits}f}"

# ---------------------------------------------------------------- diagram helpers (data coords = 0.01 in)
def dbox(ax, x, y, w, h, fc="white", ec=DARK, lw=0.7, ls="-", z=2, alpha=1.0, pad=1.2):
    """Rounded box; (x, y) is the lower-left corner."""
    from matplotlib.patches import FancyBboxPatch
    p = FancyBboxPatch((x, y), w, h, boxstyle=f"round,pad=0,rounding_size={pad}",
                       facecolor=fc, edgecolor=ec, lw=lw, ls=ls, zorder=z, alpha=alpha,
                       mutation_aspect=1)
    ax.add_patch(p)
    return p


def darrow(ax, p1, p2, color=DARK, lw=0.7, style="-|>", ls="-", ms=7, z=3, rad=0.0, shrinkA=0, shrinkB=0):
    from matplotlib.patches import FancyArrowPatch
    a = FancyArrowPatch(p1, p2, arrowstyle=style, color=color, lw=lw, linestyle=ls, mutation_scale=ms,
                        zorder=z, shrinkA=shrinkA, shrinkB=shrinkB,
                        connectionstyle=f"arc3,rad={rad}")
    ax.add_patch(a)
    return a


def dtext(ax, x, y, s, size=7.5, color=DARK, ha="left", va="center", weight="normal", family=None, z=5, **kw):
    return ax.text(x, y, s, fontsize=size, color=color, ha=ha, va=va, fontweight=weight,
                   fontfamily=family, zorder=z, **kw)


def canvas(fig_rect, xlim, ylim):
    """Axis off, equal aspect, data units = 0.01 in, occupying fig_rect = (x0, y0, w, h) in inches."""
    fig = plt.gcf()
    W, H = fig.get_size_inches()
    ax = fig.add_axes([fig_rect[0] / W, fig_rect[1] / H, fig_rect[2] / W, fig_rect[3] / H])
    ax.set_xlim(*xlim)
    ax.set_ylim(*ylim)
    ax.set_aspect("equal")
    ax.axis("off")
    return ax


def short(h: str, n: int = 8) -> str:
    """'sha256:4994cfdf…' -> first n hex digits + ellipsis."""
    h = h.split(":")[-1]
    return h[:n] + "…"