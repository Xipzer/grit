---
title: GRIT integration cycle
description: Hourly work session in the GRIT lead thread. Update the Kimaki routine if this path changes.
---

Read the latest owner direction and `docs/ROADMAP.md`. Work from `/home/xipz/WebstormProjects/grit`. Use the actual master tip, not a remembered SHA. A release closes a milestone, not the work queue.

1. Inspect master, lane tips and uncommitted changes. Ask the established domain owners for missing evidence. Do not restart a busy lane, duplicate its assignment, or treat a late handoff for an already merged commit as a new task.
2. Integrate the most valuable ready change in a private candidate checkout. For a player-facing change, exercise the real interaction that motivated it. Preserve legacy saves, tier gates, and the survival/sandbox boundary. Use focused checks during development and run `node tools/verify-all.cjs` once on the combined release candidate. Keep master playable when a check fails. One full release run at a time.
3. Promote verified local changes to master and rebuild the existing preview. Use only the already approved GRIT route. Report playability separately from build or server status. No remote push, new service exposure or shared captures.
4. After a handoff, look again: take the next ready patch, fix a measured regression, or give an available owner a concrete follow-up with a player-visible acceptance check. Keep building while there is useful independent work; the clock is not a deadline. Maintain one accountable owner per change. Use the existing Astra settings.
5. Record the tested tip, outstanding blocker and next owner in this thread when something ships or a decision is needed. Avoid idle roll calls. If Xipz pauses the project, disable this routine and honour the pause. To stop the cadence, delete the GRIT integration routine in Kimaki.

## Thread hygiene (Xipz, 2026-12-11)

- Resuming a cold session must not leave a trail: the new thread gets the lane's short name, and the old thread is archived once its state is carried over.
- New GRIT threads always go in #grit (`--channel 1580229826340456529`), never #general.
