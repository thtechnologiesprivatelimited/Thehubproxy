---
name: reference_vd_tatkal_images
description: "Why Tatkal-Loan vehicle images never auto-fetch, and the fix (Drive folder, not Meta)"
metadata: 
  node_type: memory
  type: reference
  originSessionId: acef2ffc-b9b0-4bd1-a147-dd02fa11ad6c
---

Vehicle Duniya **Tatkal-Loan (TLA, Meta event 2215) auction images** have "not rendered" repeatedly because of how the organizer Excel ships images: **every vehicle row's `Images` column is the SAME Google Drive FOLDER link** (`drive.google.com/open?id=<folderId>&usp=drive_fs`). The folder holds all photos, each file **named by the vehicle's contract/loan number**. There is no per-vehicle image URL in the sheet.

Why prior fixes failed: both admins tried to download the folder ID as if it were a file (`uc?export=download&id=<folderId>`) → Google returns HTML → not an image → the broken folder link stayed in `vehicles.images` → app can't render it. Meta-portal import only covers LIVE events and isn't the real source here.

**The fix (now in the new Go admin, [[project_vehicle_duniya_admin_v2]]):** `admin-api/internal/images/drive.go` lists the shared Drive folder once via the service account's Drive-readonly token (`google.FindDefaultCredentials` — Drive API IS enabled on project `vehicle-duniya-198e5`; SA `admin-api-prod@…` can read "anyone-with-link" folders), indexes files by leading contract-number token, matches each vehicle by contractNo (with T-on/T-off variants), then downloads → R2. Triggered by "Reprocess images" (per-auction) or "Reprocess all images". Non-image/folder links are now DROPPED (clean placeholder) instead of kept broken. Manual fallback = the global "one ZIP matched by loan number" upload. Proven approach mirrors `consumer-app/functions/scripts/recover_tla_drive_images.js`.

**CONFIRMED WORKING in prod (2026-06-13):** old admin `processVehicleImages` (`admin-web/functions/index.js`) now ALSO expands Drive folders (deployed; runtime SA mints a Drive token fine, folder was public). Both the manual reprocess button and the 30-min `sweepUnprocessedVehicleImages` cron already send `drive.google.com` links, so the old admin auto-fixes current + new auctions with only a functions deploy (no Flutter rebuild). The June-2026 live Tatkal event: 434/482 vehicles got CDN images; the other **48 simply have no matching file in the organizer's Drive folder** (logs: `Drive folder → 0 file url(s)`) — a data gap on the organizer side, not a code bug. Re-running won't fix those; the organizer must add the photos.

**Caveat to verify each time:** the specific Drive folder must be shared "anyone with link" or the SA can't list it (logs: "Drive folder X could not be read — upload as ZIP instead").
