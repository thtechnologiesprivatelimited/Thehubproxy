---
name: project_stepzsync_website
description: "StepzSync marketing website — React site live at stepzsync.com, deploy + deep-link setup"
metadata: 
  node_type: memory
  type: project
  originSessionId: 3da1af3a-3203-46d7-865e-bde9210f68cd
---

StepzSync's marketing website is a **React 19 + Vite 7 + Tailwind v4** app (NOT Flutter). Repo `netsphereofficial-jpg/stepzsync-website` (public); cloned locally at `~/Development/stepzsync-website`.

**Live at https://stepzsync.com** (and stepzsync-750f9.web.app). Deployed 2026-06-14, replacing the old Flutter **web** admin panel that used to occupy that hosting. There is only ONE Firebase Hosting site on project `stepzsync-750f9`, so the website and any web-admin compete for it — the marketing site won. (Admin is a Flutter mobile app now — see [[project_stepzsync_admin]].)

**Deploy:** `cd ~/Development/stepzsync-website && npm run build && firebase deploy --only hosting --project stepzsync-750f9`. `firebase.json` → `public: dist`, SPA rewrite to `/index.html`, `appAssociation: NONE`. Source pushed via PR (don't push straight to `main` — classifier blocks it; use a feature branch + PR).

**⚠️ Deep-link gotcha (website→app redirect):** the in-app invite link is `https://stepzsync.com/invite/<code>` (also `/race/<id>`, `/profile/<user>`). For this to open the app, the site MUST serve `/.well-known/assetlinks.json` (Android `com.netsphere.stepzsync`) and `/.well-known/apple-app-site-association` (iOS `F7KVCCY935.com.health.stepzsync.stepzsync`) as `application/json`. Master copies live in the app repo `~/Development/stepzsync/web/.well-known/` — keep them byte-identical. They're in `public/.well-known/` and a Vite `closeBundle` plugin copies them to `dist/` (Vite can skip dot-dirs). NEVER add `**/.*` to firebase.json `ignore` (would drop them). Verify after deploy: `curl https://stepzsync.com/.well-known/assetlinks.json` (200 json) + the Google Digital Asset Links API.

Has `/privacy-policy`, `/terms-of-service`, `/delete-account` (DeleteAccount posts a Firestore deletion request) for App Store / Play Console URLs. Both App Store (id6752641870) + Play Store links are live. Sister project: [[project_stepzsync]].
