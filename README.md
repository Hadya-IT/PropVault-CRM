# PropVault CRM — Week 1 foundation

React + Zustand + Tailwind (client) · Node/Express (server) · Oracle ATP · Microsoft Entra SSO

## What is in this build
- **Dynamic entities and modules.** Admins create entities and assign any module from the library, with a menu label, order, on/off switch and an optional fixed filter (e.g. JS gets the Units module twice: "Office Units" with category=Office and "Retail Showrooms" with category=Retail).
- **Module library (Phase 1):** Units, Leads, Pipeline, Activities, Deals, Customers/Members, Bookings, Maintenance, Events, CX. The Overview and Reports screens follow in week 4.
- **Security**
  - Microsoft sign-in (PKCE, no secret in the browser). The server verifies the ID token: signature, tenant, audience and expiry.
  - Only users added under Admin → Users can sign in.
  - Session lives in an httpOnly, SameSite=Strict signed cookie. There is no token in localStorage.
  - Every API call checks, on the server, that the module is assigned and enabled for that entity and that the user's role in that entity allows the action.
  - SQL uses bind variables only. Column names come from a code whitelist, never from the request.
  - Referenced ids must belong to the same entity.
  - Optimistic locking (row_version) and soft delete.
  - Audit log on every write and every config change.
  - Helmet/CSP, CSRF header, rate limits, 100 KB body limit.
  - Booking clash prevention uses a row lock.
- **Responsive:** sidebar drawer on mobile, card lists on phones, tables on tablet and desktop.
- **Tailwind only:** no inline styles anywhere. `src/index.css` contains only `@import "tailwindcss"`, which Tailwind v4 needs as its entry point.

## Setup
1. **Database:** run `db/01_schema.sql`, then `db/02_seed.sql`. The seed asks for `BOOTSTRAP_ADMIN_EMAIL`; enter your own email.
2. **Server**
   ```
   cd server && cp .env.example .env
   ```
   - Fill in `SESSION_SECRET` and the DB/wallet values.
   - Then run `npm install && npm run dev`.
3. **Client**
   ```
   cd client && cp .env.example .env
   npm install && npm run dev
   ```
   Then open http://localhost:5173.
4. **Tests:** `cd server && npm test` (27 tests: permissions, SQL safety, auth/CSRF/CORS).

## Entra app (PropVault CRM)
Already configured:
- SPA platform with redirect URI `http://localhost:5173` (Auth Code + PKCE)
- Implicit grant: off
- Single tenant
- `User.Read` permission

**Before go-live:** add the production URL as a second SPA redirect URI.

SSO does **not** need a client secret. The secret created on this app was shared in chat, so delete or rotate it under Certificates & secrets. Email (Graph `Mail.Send` from d365@hadya.com) will use a **separate** app registration, limited by an Application Access Policy.

## Next (week 2)
- JS screens in full: entity-specific fields (field_definitions → attrs)
- Lead detail with activities timeline
- Contract Signed → auto Deal + unit status
- CSV import


## Approved workflows update (Dec 2026)
Built from the workflow maps approved for JS, Gravita, SOLO (Rakan), HOMCO (Kassim), Movenpick (Monther) and H-Gourmet (Essam).

**Database (run in this order, from `server/`):**
1. `node scripts/run-sql.js ../db/09_sales_ddl.sql` (once)
2. `node scripts/run-sql.js ../db/10_approved_workflows.sql` (safe to re-run)

What changes:
- Each entity gets one `sales` pipeline with the approved stages, stage values and a won/lost stage. Existing leads move to the nearest approved stage; the old Capsule stages are switched off, not deleted.
- New lead fields: company, grade (A/B/C), service type, move-in date, lease term, expected close date.
- Per-entity pick lists (lead sources, service types) in `entity_options`; extra fields (H-Gourmet event/menu/client, Movenpick block details, HOMCO location) in `field_definitions`, saved in `attrs`.
- `lead_stage_history` records every stage change and feeds the dashboard.
- Won / lost only through **Contract signed** (creates a Won deal, marks the unit Leased) and **Close** (reason required, optional follow-up task).
- Sales agents cannot change customer/company details on an existing lead.
- Overview → **Sales Dashboard**: KPIs with "vs last period", 3/6/9/12-month filter, leads by source, pipeline by stage, forecast, funnel, trend, service type, grades, entity pick-list distributions.
- Ad spend: `PUT /api/admin/entities/:id/ad-spend` `{ channel, month: "YYYY-MM", amount }` until the Meta/Google sync exists.

Do not re-run `scripts/import-capsule.js` after step 2: it still maps to the old Capsule stages.

## Round 2 (24 Dec 2026): lead webhooks, attachments, payments, ad spend, reviews
- Run once: `db/13_lead_intake.sql`, then `db/15_crm_round2.sql`.
- Lead files: `POST/GET/DELETE /api/e/:entity/m/:slug/records/:id/files`, history at `.../:id/history`. 10 MB per file; nginx needs `client_max_body_size 11m` on the CRM site.
- Webhooks: `/api/hooks/meta`, `/api/hooks/google` (off until their secrets are in `.env`). `META_SYSTEM_TOKENS` = one system-user token per Meta business portfolio, comma-separated.
- Nightly syncs (pm2 cron, after their `.env` values are set):
  - `pm2 start scripts/sync-meta-spend.js --name sync-meta-spend --cron "10 2 * * *" --no-autorestart`
  - `pm2 start scripts/sync-google-spend.js --name sync-google-spend --cron "20 2 * * *" --no-autorestart`
  - `pm2 start scripts/sync-google-reviews.js --name sync-google-reviews --cron "30 2 * * *" --no-autorestart`
  - Each takes `--dry` to print without saving.
- `.env` for the syncs: `META_AD_ACCOUNTS`, `CAMPAIGN_RULES`, `FX_TO_SAR`, `GOOGLE_ADS_DEVELOPER_TOKEN`, `GOOGLE_ADS_CUSTOMERS`, `GOOGLE_ADS_LOGIN_CUSTOMER_ID`, `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `GOOGLE_OAUTH_REFRESH_TOKEN`, `GBP_LOCATIONS`.
