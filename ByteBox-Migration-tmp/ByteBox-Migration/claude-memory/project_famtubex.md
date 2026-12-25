---
name: famtubex project
description: D2C Indian companion-chat product with Hinglish female AI persona — Gemini text + ElevenLabs v3 voice; located at ~/Development/famtubex; production at https://famtubex.com (Hetzner 91.98.150.209)
type: project
originSessionId: 8dfee1c5-7282-4b83-bb5c-a4947c78792f
---

**Stack:** Node.js/Express + Socket.io + SQLite (better-sqlite3) + Firebase Admin + Agora (WebRTC). Frontend in plain JS/CSS. Deployed via PM2 + Caddy on Hetzner Falkenstein (91.98.150.209). Repo at `~/Development/famtubex`. Production path on server: `/var/www/famtubex/app`.

**Working production state (post-2026-05-08 fixes — voice + persona confirmed "amazing" by operator):**
- Gemini `gemini-2.5-flash` with `temperature: 0.80`, `topK: 40`, `maxOutputTokens: 320`, `thinkingConfig: { thinkingBudget: 0 }`, `safetySettings: BLOCK_NONE` on all four categories.
- ElevenLabs `eleven_v3` (default; override `ELEVENLABS_MODEL_ID`), voice "Alisha" `OHY6EjdeHKeQymoihwfz`, `language_code: hi`, creative-mode `voice_settings` (stability 0.30–0.45, style 0.30–0.45, `use_speaker_boost: true`, mood-adaptive). Streaming endpoint `/text-to-speech/{id}/stream` — `optimize_streaming_latency=3` is gated to non-v3 (v3 returns 400 with that param).
- Multi-provider chain via `AI_PROVIDER` env: gemini (default) → openai (gpt-4.1-mini) → sarvam (sarvam-m) → grok. All four use the same `callOpenAICompatible` helper.
- LLM emits inline audio tags (`[giggles] [whispers] [flirty]` etc.) + `<<MEM>>{...}<</MEM>>` trailer. `generateProfileResponse` returns `{ text (tags stripped, for chat UI/DB), ttsText (tags kept, for v3) }`.
- Persona prompt includes 3 random stage-relevant few-shot dialogue examples per request (from a 6-stage × 4-example bank in `ai-chat.js` `FEWSHOT_BANK`).
- Voice calls: Web Audio dual-tone ringtone (440+480Hz, 1.2s ring + 0.8s gap) + server-side random 1.5–3.5s connection delay. Web Speech API STT requires `interimResults: true` for Safari to fire onresult reliably.

**Three silent-null traps in `callGemini` to remember when debugging fallback rotation:**
1. `if (!geminiModel)` — init failed (now logs loudly).
2. `if (!lastUserMsg || lastUserMsg.role !== 'user')` — caller passed wrong-shaped history (was true for voice-call.js which used DB-shape `{sender, content}` instead of role-shape `{role, content}`; now logs loudly with diagnostic preview).
3. Empty after sanitize — Gemini returned content but sanitizer ate it all (safety block, all-thoughts output, all `<thought>` tags); now logs `rawLen / sanitizedLen / finishReason / rawPreview`.

**Snapshot of working state (2026-05-08):** Full project backup at `~/Desktop/famtubex-backup-2026-05-08/` (and `.zip`, ~6MB), curated AI/voice model logic + `MODEL.md` documentation at `~/Desktop/famtubex-ai-model-2026-05-08/` (and `.zip`, ~52KB).

**How to apply:** When debugging chat/voice, the common failure mode is silent-null fallback rotation (`FALLBACK_RESPONSES[]` cycling "haan batao na 😊" / "arey gayab ho gaye the!" etc.). Always check pm2 logs for `[Gemini]` and `[AI]` warnings first. For TTS issues, verify `ELEVENLABS_MODEL_ID` env override hasn't been set to multilingual_v2 (which can't perform audio tags). The 2026-05-08 snapshot is the canonical working state — diff against it when something regresses. For LLM swaps, GPT-4.1-mini and Sarvam-30B are wired and tested; flipping `AI_PROVIDER` env + adding the key is the only change needed.
