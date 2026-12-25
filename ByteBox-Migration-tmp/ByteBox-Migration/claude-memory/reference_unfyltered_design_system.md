---
name: reference-unfyltered-design-system
description: Unfyltered design-language conventions + the 2026-06-21 polish pass (foundation + flagship); the remaining call-site sweep tail
metadata: 
  node_type: memory
  type: reference
  originSessionId: 68952516-23ff-43a9-9000-73ed92bccc7a
---

The "professionally clean / not AI-generated" bar = **consistency** (the audit found the drift: ~43 inline letterSpacing, 171 copyWith, 34 hand-rolled shadows, 39 raw circular(999), 6 off-brand gradients, only Nearby on the shared header). Rules: warm cream canvas, ink text, **exactly ONE saturated-pink moment per surface** (the primary action / active heart); **sage = verified-only**; **`UfColors.online` = presence dot**; **gold (`ufGoldGradient`) = premium, never pink**; `brandSoft` = the only decorative pink. Every tab uses the shared `UfTabHeader` (Fraunces title + kicker + bell + own-avatar). Use `UfType` tokens — incl. new `overline` (eyebrows, one 1.2 tracking), `serifTitle` (Fraunces-18 name-in-a-row), `captionStrong` — NOT inline `copyWith(fontSize/letterSpacing)`. Use `UfShadows.card/sheet/floating` + `UfRadii.pill/xs`, not ad-hoc shadows/`circular(999)`. Copy: sentence case, no emoji-as-decoration, no em-dashes. `theme.dart` now wires `textTheme` from `UfType` + adds dialog/bottomSheet/chip/divider/icon/listTile themes.

**Shipped 2026-06-21 (origin/main `d7b483a`→`7388f0f`→`e687044`):** foundation (tokens/typography/theme/uf_button/uf_feedback) + flagship (all 5 active tabs → UfTabHeader [Likes/Chats/Nearby/Events/You]; profile detail one-pink; gold chip + status card → gold; event cards → creamDark Fraunces monogram + success "going" badge; onboarding progress dots; email_step cream; bottom-nav center label ink/inkFaint; emoji sweeps on you-wallet/chats-eyebrows/event-badge). 258 tests green. Note: **Drop tab is NOT in the active full shell** (removed prior session) so its header wasn't migrated.

**Remaining tail (NOT done — follow-up; audit detail in workflow w56ffbt17 output):** paywall SKU-row simplification + gold-tab accent; auth title-scale rule (landing/phone use display, OTP uses headline → align flow to headline) + fold the social-auth button + QOTD buttons into a `UfButton` variant; wallet sheet headers (boost/spark/gift) → editorial cream pattern; `thread_screen` gutter x4→x6 + AppBar title via serifTitle; `likes_recap_banner` + thread-nudge emoji → outline icons; profile card-stack hierarchy (let prompts breathe); the broad call-site sweep onto the new tokens. See [[project-unfyltered-v11]] and [[feedback-copywriting]].
