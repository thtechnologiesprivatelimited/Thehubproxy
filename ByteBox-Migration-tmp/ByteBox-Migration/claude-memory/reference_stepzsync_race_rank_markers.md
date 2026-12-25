---
name: reference_stepzsync_race_rank_markers
description: "StepzSync race-map fix — realtime rank (\"My Position\"/leading) + marker position decoupling (stale clamp)"
metadata: 
  node_type: memory
  type: reference
  originSessionId: 4fd7e376-eebb-4a0c-a752-8a800089277d
---

Two race-map bugs fixed in `lib/controllers/race/race_map_controller.dart` (UNCOMMITTED, branch `feature/server-authoritative-positioning`). See [[reference_stepzsync_server_positioning]], [[reference_stepzsync_bots]].

**Bug A — "My Position #1 / You're leading" wrong while behind.** `getCurrentUserRank()` echoed the **stale server `rank` field** (only refreshed when `functions/helpers/rankUpdater.js` runs), and the current user's `participant.distance` is optimistically boosted. Fix: `getCurrentUserRank()` now computes a **live rank** via new `_computeLiveRanks()` → sorts participants with `compareRankKeys(_rankKeyFor(a), _rankKeyFor(b), preferServerRank:false)`. Added `preferServerRank` param to `compareRankKeys` in `lib/utils/race_interpolation.dart` (default true preserves the server-sort contract test). `_rankKeyFor` uses `_serverDistance[uid].currKm` → so the current user is ranked by SERVER-truth distance, not the optimistic own number. To make that work flag-OFF, `_captureServerDistances` is now **ungated** (always populates `_serverDistance` from the UNMERGED docs; the dead-reckon interp timer stays gated; nothing else reads `_serverDistance` when flag off, so markers/gap unchanged).

**Bug B — marker positions wrong while rank/distance correct** (e.g. Gunjan/Shirley visually swapped). The on-map marker position ran through a separate pipeline DECOUPLED from the rank/distance label: a permanent **max-ever monotonic clamp** on `coveredMeters` (rejected ALL backward moves) parked an avatar ahead forever after one bad/optimistic/out-of-order read (two participant streams: race-doc `.get()` + subcollection snapshot), plus a coarse **5m threshold**. Fix: replaced the max-ever clamp with **timestamp-based stale-snapshot rejection** (`_lastAppliedUpdateMs[userId]`; skip a backward move only when `participant.lastUpdated` is OLDER than last applied → a NEWER snapshot is trusted and self-heals a stuck marker; per-frame dead-reckon re-renders carry the same ts → still pass), and tightened the non-bot threshold 5m→1.5m (bots stay 0.75m).

Per-marker rank badge is dead code (`_drawRankBadge` unreferenced) so avatars show no rank number → no badge-vs-"My Position" inconsistency. `flutter analyze` 0 errors; 17/17 race_interpolation + server_sort_compare tests pass. Added logs: "Skipping stale snapshot for X", "User live rank: N". **NOT in TestFlight 6.0.5+105 — needs a new build to test.** Couldn't capture device logs: release build strips `print`, idevicesyslog returned nothing.
