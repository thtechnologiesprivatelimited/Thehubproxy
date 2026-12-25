---
name: reference-netsphere-entity
description: "Netsphere Technologies Private Limited — legal/registration details (CIN, DUNS, incorporation, registered office) for app-store org enrollment, invoices, legal pages, JSON-LD."
metadata: 
  node_type: memory
  type: reference
  originSessionId: 35d2acd0-9291-4d1f-b74e-bd0ab438bbc9
---

Verified legal-entity details for Nikhil's company (the entity behind Netsphere Global, and the planned org account for Apple/Play). Use for App Store org enrollment, GST/invoices, website legal/footer (Indian Companies Act requires CIN on the site), and structured data.

- **Legal name:** Netsphere Technologies Private Limited
- **CIN:** `U62099MP2024PTC072918`
- **D-U-N-S Number:** `756131641` (issued by Apple/D&B; use to enroll the company as an Apple Developer **organization**, see [[reference-apple-credentials]])
- **Incorporated:** 18 September 2024 (so "founded 2024", NOT 2025)
- **Registered office:** Jabalpur, Madhya Pradesh 482003, India (NOT Bhopal — earlier site copy wrongly said Bhopal; corrected 2026-06-18)
- **Country:** India
- **Director/founder:** Nikhil Sahu
- **Brand:** Netsphere Global (`netsphereglobal.com`)

**Applied to the website** ([[project-netsphere-global]]): `packages/lib/src/brand.ts` now carries `founded: 2024`, `hq: 'Jabalpur, India'`, `cin`, `duns`, `registeredOffice`, `incorporated`. Footer baseline shows `© {year} … CIN … {registeredOffice}`. JSON-LD Organization carries `duns`, CIN `identifier`, foundingDate `2024-09-18`, Jabalpur address. Apple enrollment for the org is still pending (DUNS now available so it can proceed).
