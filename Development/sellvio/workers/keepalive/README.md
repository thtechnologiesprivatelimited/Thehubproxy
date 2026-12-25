# sellvio-keepalive

Cloudflare Worker that pings the app every 5 minutes so Render's free tier
never sleeps (it suspends after 15 minutes idle, then takes 30-60s to boot).

Cloudflare cron triggers fire on schedule; GitHub Actions schedules do not —
they get throttled to 30-60 minute gaps, which is why the Actions-based
keep-alive could not cover the sleep window.

## Deploy

    cd workers/keepalive
    CLOUDFLARE_API_TOKEN=<token> CLOUDFLARE_ACCOUNT_ID=<account-id> npx wrangler deploy

Token needs only: Account -> Workers Scripts -> Edit.

## Check it

    # schedule registered?
    curl -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" \
      https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/workers/scripts/sellvio-keepalive/schedules

Cron invocations are visible in the Cloudflare dashboard under
Workers & Pages -> sellvio-keepalive -> Logs.
