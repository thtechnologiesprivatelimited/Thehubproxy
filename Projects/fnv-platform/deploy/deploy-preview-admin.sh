#!/usr/bin/env bash
# Build and publish the admin SPA to the Netsphere preview slot.
#
# Use this rather than a hand-typed rsync. The slot holds more than the SPA —
# the staff APK is served from the same directory — and a bare
# `rsync -az --delete dist/ …/adminnilgiri/` deletes it. That failure is
# especially nasty because Caddy's `try_files {path} /index.html` then answers
# the APK URL with the SPA's index.html: HTTP 200, ~500 bytes, and a download
# that installs nothing. Nothing looks broken until somebody tries to install.
set -euo pipefail

HOST="${DEPLOY_HOST:-root@91.99.100.173}"
SLOT="/srv/static/adminnilgiri"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

cd "$HERE/admin-web"
VITE_API_BASE=/adminnilgiri-api npx vite build --base=/adminnilgiri/

# --delete keeps stale hashed assets from accumulating, but every non-SPA
# artefact in the slot has to be excluded by name or it goes with them.
rsync -az --delete \
  --exclude='*.apk' \
  --exclude='*.apk.*' \
  --exclude='*.pdf' \
  dist/ "$HOST:$SLOT/"

echo "--- what survived in the slot ---"
# Listed separately: a single ls over both globs fails as a whole when either
# has no match, which printed the APKs and then claimed there were none.
ssh "$HOST" "for g in '$SLOT'/*.apk '$SLOT'/*.pdf; do [ -e \"\$g\" ] && ls -la \"\$g\"; done; true"

# A 200 proves nothing here: the SPA fallback answers with index.html for any
# missing path. Check that the APK URL still returns an actual APK.
#
# "Could not reach the host" and "reached it and got the wrong bytes" are
# DIFFERENT answers and only the second is the failure this check exists for.
# Reporting them as one thing cried wolf during a DNS outage — the APK was
# fine, served correctly, and the deploy was reported as broken.
PATH_="/adminnilgiri/nilgiri-staff-app.apk"
URL="https://netsphereglobal.net$PATH_"

# First hop over the public URL; --write-out gives the transport verdict that
# the body alone cannot.
# `set -e` is on and a failed curl must not abort the script, so the exit
# status is captured explicitly. Do NOT fall back with `|| echo 000`: curl
# still prints its own %{http_code} first, and the two concatenate into
# "000000", which then matches nothing.
CODE=$(curl -s -o /tmp/.apkhead -r 0-3 -m 20 -w '%{http_code}' "$URL") && RC=0 || RC=$?
TYPE=$(head -c 2 /tmp/.apkhead 2>/dev/null || true)
rm -f /tmp/.apkhead

if [ "$RC" -ne 0 ] || [ "$CODE" = "000" ] || [ -z "$CODE" ]; then
  # The name did not resolve or the connection failed. Verify through Caddy on
  # the host instead, which is what actually serves the file — this is the
  # check that still works when the domain is unreachable.
  echo "NOTE: $URL was unreachable (DNS or network); verifying through the origin instead." >&2
  TYPE=$(ssh "$HOST" "curl -s -k -r 0-3 -m 20 -H 'Host: netsphereglobal.net' \
      --resolve netsphereglobal.net:443:127.0.0.1 'https://netsphereglobal.net$PATH_'" | head -c 2 || true)
  if [ "$TYPE" = "PK" ]; then
    echo "APK served correctly at the origin (zip magic present); the public URL is unreachable for other reasons."
    exit 0
  fi
  echo "WARNING: the origin is not returning an APK either — the SPA fallback is answering it." >&2
  exit 1
fi

if [ "$TYPE" = "PK" ]; then
  echo "APK still served correctly (zip magic present)"
else
  echo "WARNING: $URL returned HTTP $CODE but not an APK — the SPA fallback is answering it." >&2
  exit 1
fi
