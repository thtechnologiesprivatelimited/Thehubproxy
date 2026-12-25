# Historical planning documents

These are snapshots from earlier in the build. They are kept because the reasoning
in them is still useful, but **they describe intent at a point in time, not the
current state of the code.** Where one of these disagrees with the code, the code
wins.

| Document | What it was | Written |
|---|---|---|
| [`REQUIREMENTS_GAP.md`](REQUIREMENTS_GAP.md) | Audit of 459 requirement lines against the code, scored done / partial / missing | June 2026 |
| [`FEATURES_1-8_VERIFICATION.md`](FEATURES_1-8_VERIFICATION.md) | Evidence trail for feature areas 1 to 8, plus a 26-item remediation list | June 2026 |
| [`CHAT_MVP_PLAN.md`](CHAT_MVP_PLAN.md) | Plan for the messaging layer, before it was built | June 2026 |
| [`IMPLEMENTATION_BRIEF.md`](IMPLEMENTATION_BRIEF.md) | Long-form brief covering the full product scope | June 2026 |

Most of what these list as missing has since shipped: chat, groups, channels,
stories, presence, attachments, the marketplace, billing, and ads are all live.
Treat the gap counts as historical.

The sub-project READMEs (`api/README.md`, `web/README.md`,
`terabot/README.md`) are also partly dated. They describe the video pipeline and
resumable uploads as future phases, and the web one still describes a direct APK
download that has since been retired in favour of Google Play. The root
[`README.md`](../../README.md) and [`ARCHITECTURE.md`](../ARCHITECTURE.md) are the
current ones.
