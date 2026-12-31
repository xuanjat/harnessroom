# BUILD_NOTES: HarnessRoom paper (IEEEtran, journal mode)

Built 2026-12-30 from `paper/main.tex` (single file, \documentclass[journal]{IEEEtran}) with `paper/refs.bib` (24 entries, verified by the lit-scout pass; nothing added).

## How to compile

From the `paper/` directory of the HarnessRoom tree:

    D:\texlive\2024\bin\windows\latexmk.exe -pdf -interaction=nonstopmode -halt-on-error main.tex

latexmk runs pdflatex and bibtex (\bibliographystyle{IEEEtran}) until stable. Clean with `latexmk -C`.
Figures are included with \IfFileExists guards; if `figs/fig1_overview.pdf`, `fig2_protocol.pdf`, `fig3_micro.pdf` or `fig4_seat.pdf` are missing, a "Figure pending" box is printed and the paper still compiles.

## Result

- Output: `paper/main.pdf`, **7 pages** (two columns, IEEEtran journal, US letter), 469 KB.
- LaTeX log: no errors, no undefined references or citations, no overfull boxes. 34 underfull hboxes remain (cosmetic, caused by long URLs inside bibliography entries).
- All 24 \cite keys of `refs.bib` are used; nothing outside `refs.bib` is cited.
- Abstract 198 words; 6 index terms; author block "Anonymous submission (author and affiliation omitted in this draft)".
- Figures: four, all vector PDF from `paper/figs/`, full text width, height capped at 0.28\textheight (canvas fonts 8.5/7.5 pt scale to about 7/6.2 pt in print).
- Tables: I room operations (operation, event kind, guard); II microbenchmarks by file system (E1 append vs length, E3 task pipeline, E4 transport, E5 concurrent appends; medians, median/p95 where stated); III two-machine seat runs (member side pooled over runs 2, 3 and 5; hub clock run 5).

## What was checked

1. Numbers: every value in the text, tables and captions was compared with `paper/FACTS.md` sections 1 to 5 (version after the section 4 correction of 2026-12-30, pooled seat runs 2+3+5). No number is stated that is not in FACTS.md or the JSON files it points to. Table II omits the E2 messaging group, the E6 close group and the bare \code{node -e 0} row for space; the E2 and E6 numbers are therefore not in the paper (two-machine close is reported from section 4 instead).
2. Layout: page 7 ends inside the text block (last text baseline y = 687 pt of a 748 pt block); pages rendered with pdftoppm and inspected (title page, figure pages 3, 4, 6, reference page 7).
3. Style scan of the full source: no banned AI-tone words (delve, leverage, crucially, notably, furthermore at sentence start, "it is worth noting", robust, seamless, holistic, innovative, unprecedented, ...), no em or en dashes, every \cite preceded by a tie or comma, every label referenced except the two section labels \label{sec:eval} and \label{sec:seat}.
4. Pre-submission review (skill \texttt{pre-submission-reviewer}) applied: contributions map to sections, every RQ answered with a number and a lesson, topic sentence per paragraph, paragraphs longer than 10 full-width lines split (Implementation, RQ4, Related Work A), appositives set in parentheses, the hash equation referenced, figure captions state the finding.
5. Anti-defensive writing pass: the Discussion states the three design trade-offs (whole-log re-read per append, nonce+pid identity behind ssh, POSIX hub) once, as trade-offs at room scale; no disclaimers or self-limiting phrases elsewhere.

## Known constraints for the next editor

- Page budget is tight: about 5 lines of slack on page 7. Adding more than two sentences anywhere before the references pushes the paper to 8 pages (the references alone need about 1.9 columns). The \balance command must stay before the bibliography; replacing it with flushend gave 8 pages.
- \textfloatsep/\floatsep/\intextsep are tightened (12/8/8 pt) in the preamble to keep four full-width figures and three tables on 7 pages.
- The seat section uses the pooled numbers of FACTS.md section 4 (runs 2, 3 and 5; run 4 excluded because of a benchmark-script race that has since been fixed).
