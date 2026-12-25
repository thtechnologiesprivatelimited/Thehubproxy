---
name: feedback_build_email_notifications
description: User wants an email to netsphere.official@gmail.com whenever a build/fastlane run happens
metadata: 
  node_type: memory
  type: feedback
  originSessionId: 3191c72f-82eb-40f2-aa2f-a81fa4edd564
---

Nikhil wants an email to **netsphere.official@gmail.com every time a build runs** (fastlane beta/release, flutter build ipa/apk/appbundle, xcodebuild, gradle assemble/bundle).

**Why:** he's often away while builds run and wants a heads-up without watching the terminal.

**How to apply (mechanism set up 2026-06-21):**
- Harness hook: `~/.claude/settings.json` → `PostToolUse` / matcher `Bash` → `bash ~/.claude/hooks/build-mail.sh` (async, timeout 30). The script reads the hook JSON, greps the command for build keywords, and on a match emails via the prod box.
- Sender: `/srv/unfyltered/cc-build-mail.py` on netsphere-prod (91.99.100.173) — reads SMTP creds from `/srv/unfyltered/.env` (Zoho, hello@unfyltered.com) and sends a plaintext `{to,subject,body}` from stdin. Secrets stay on the box; the local hook just pipes JSON over ssh. Reusable for any ad-hoc mail: `jq -n '{to,subject,body}' | ssh root@91.99.100.173 'python3 /srv/unfyltered/cc-build-mail.py'`.
- **Gotcha — background builds:** the PostToolUse hook fires when the Bash tool call RETURNS, which for `run_in_background:true` is at LAUNCH, not completion. So for background builds I must ALSO send a completion email myself (via the sender above) when the task-notification arrives. Foreground build commands fire the hook at completion automatically.
- To review/disable: `/hooks`. See [[reference_unfyltered_release]], [[reference_unfyltered_verify_global_batch]].
