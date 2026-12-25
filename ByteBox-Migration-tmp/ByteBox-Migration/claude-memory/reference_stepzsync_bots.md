---
name: reference_stepzsync_bots
description: StepzSync race bots — smooth velocity-matched map glide + automatic web avatars (pravatar) via model injection
metadata: 
  node_type: memory
  type: reference
  originSessionId: 4fd7e376-eebb-4a0c-a752-8a800089277d
---

StepzSync race **bots** are server-controlled competitors (Cloud Functions update their distance only ~once/minute: `functions/scheduled/botUpdateScheduler.js`, created by `publicRaceBotFiller.js` / `quickRaceBotFiller.js` / `createFirstPublicRace.js` + client `lib/services/race_bot_service.dart addSingleBotToRace/addBotsToRace`). Bot participant docs have `isBot:true`, `userId` like `u_xxxxxxxx`, `botLevel`, `speedFactor`, and (until this change) NO photo. See [[project_stepzsync]], [[reference_stepzsync_tutorial_overhaul]].

**Two polish fixes (UNCOMMITTED, branch `feature/server-authoritative-positioning`):**

1. **Smooth bot movement** (`lib/controllers/race/race_map_controller.dart` `_botRenderKm` + `_BotGlide`). The bots jumped once/min because the glide extrapolated at a guessed pace and snapped on each server re-anchor. Now `_BotGlide` keeps the **last two server samples** and derives **measured velocity** (Δkm/Δt, blended 85/15 with a stable per-bot base pace, clamped to `kMaxPaceKmPerSec`), the render **eases** toward a coasting target (`_kBotEaseAlpha=0.30`, coast capped `_kBotMaxCoastSec=75`), glide tick 1000→**400ms**, and bots get a sub-meter marker threshold (0.75m vs 5m for real others) so the fine motion renders. Base pace band lowered to 2.2–3.2 km/h so the pre-measurement glide under-shoots (forward eased corrections, never a pause). Purely visual; ranking/Firestore stay server-authoritative. Glide timer started at `_ensureBotGlideTimer()` (called ~line 3584); gated OFF when `_useServerPositioning` (that path interpolates everyone).

2. **Automatic bot avatars** via `lib/utils/bot_avatar.dart` `BotAvatar` → deterministic **pravatar.cc** URL `https://i.pravatar.cc/150?img=<1..70>` (FNV-1a hash of botId; realistic faces so bots blend in; free, no key). Injected at the SINGLE chokepoint: `Participant.fromFirestoreMap` + `fromJson` in `lib/core/models/race_data_model.dart` via `BotAvatar.resolve(existing, isBot, userId)` — so every consumer of `participant.userProfilePicture` (map marker `generateAvatarMarker` → `NetworkImage`, leaderboard, race cards, winner screens) shows the face automatically, for existing AND future bots, no function redeploy. Real users untouched; network failure falls back to drawn initials. NOTE: legacy `RaceParticipantModel` (lib/models/race_models.dart) has no `isBot` and isn't the bot-render path, so left alone.

`flutter analyze` 0 errors. **Needs device test** (race map: watch a normal bot glide smoothly between minute updates; confirm bot faces load).
