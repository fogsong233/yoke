---
name: review
description: Run independent reviewers over consequential Yoke changes and verify the findings with reproductions.
---

# Review a Yoke change

Use this skill for persistence, protocols, lifecycle, event rendering, a non-trivial commit or a requested audit. Give reviewers the base revision and diff, relevant parts of [AGENTS.md](../../../AGENTS.md), and output expectations. Do not share the author's conclusions.

Launch independent reviewers in parallel, each with one focus and the same reporting contract.

- **Correctness and persistence** checks races, data paths, lifecycle, compatibility and failure recovery.
- **Protocol and UI** checks state convergence, partial and full views, accessibility, language switching and narrow layouts.
- **Tests and release** checks behavioral regressions, reproducibility, build and installer entry points and the release assets.

Reviewers report ranked findings with a file and line, concrete inputs and incorrect output, and a test or probe that exposes each problem. Reviewers can run isolated checks. The author owns changes, uses scratch paths, and checks each finding before fixing it. Re-run the affected tests and release gates after fixes. Report confirmed findings, explicitly refuted findings and any verification that was unavailable.
