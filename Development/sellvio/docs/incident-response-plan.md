# Incident Response Plan

Sellvio — operated by Abhishek Singh, India.
Last reviewed 2026-08-20.

Sellvio is run by a single operator. This plan is written to be executable by one
person, because pretending otherwise would make it useless in an actual incident.

---

## 1. What counts as an incident

Any of the following is an incident and starts this plan:

- Unauthorised access to seller accounts or buyer personal information
- Exposure of marketplace credentials or API tokens
- A tenant-isolation failure — one seller able to read another's data
- Loss or corruption of order data
- Compromise of the hosting, database or DNS accounts
- Credible report of a vulnerability from a researcher, seller or marketplace

## 2. How incidents are detected

- **Sentry** — application error reporting on both the web and API services
- **Audit log** — administrative access to seller accounts is recorded
- **Sync logs** — channel failures and authentication errors per seller
- **Reports** — `security@` mail routed to `support@forbedev.com`, monitored daily
- **Marketplace notification** — Amazon, Flipkart or a courier reporting misuse

## 3. Response

**Contain — within hours of confirming.**
Revoke the affected credential, token or session. Where marketplace credentials
may be exposed, disconnect the affected channels and force re-authorisation.
Where the application itself is implicated, take the API offline rather than
leave data exposed. Availability is the lesser loss.

**Assess — within 24 hours.**
Determine what data was reachable, whose it was, over what period, and whether it
was actually accessed or only exposed. Preserve logs before making changes.

**Notify.**
- **Affected sellers** — without undue delay, and in every case within 72 hours
  of confirming, by email to their account address. State what happened, what
  data was involved, what has been done, and what they should do.
- **Amazon** — within 24 hours of confirming an incident involving data obtained
  through SP-API, via the Solution Provider Portal, per the Data Protection
  Policy.
- **Other marketplaces and couriers** — where their data or credentials are
  involved, within the window their terms require.
- **CERT-In** — where reporting obligations under Indian law apply.

**Recover.**
Restore from the database provider's point-in-time backups where data was lost.
Rotate every credential that could plausibly have been exposed, not only those
known to be. Confirm the entry point is closed before restoring service.

**Review — within one week.**
Write down the root cause, the timeline, and what change prevents recurrence.
Make that change. Record it in this document's history.

## 4. Contacts

| Role | Contact |
|---|---|
| Operator / incident lead | Abhishek Singh — `support@forbedev.com` |
| Privacy and data requests | `privacy@forbedev.com` |
| Amazon | Solution Provider Portal case |

## 5. Standing safeguards

- Marketplace credentials encrypted with AES-256-GCM before storage
- All traffic over TLS; the database rejects non-TLS connections
- Tenant derived from the authenticated session, never from client input
- Passwords salted and hashed with scrypt
- Rate limiting on public and authentication endpoints
- Administrative access to seller accounts written to an audit log
- Buyer PII from marketplaces redacted 30 days after delivery

## 6. Known limitations

Stated plainly, because a plan that hides its gaps fails in the moment.

- The encryption key is held as an environment variable on the hosting platform,
  not in a dedicated key management service.
- There is no 24/7 on-call rotation. Detection depends on error alerting and
  daily inbox review, so an incident arising overnight may not be seen for
  several hours.
- No independent penetration test has been carried out.

## History

| Date | Change |
|---|---|
| 2026-08-20 | Initial version |
