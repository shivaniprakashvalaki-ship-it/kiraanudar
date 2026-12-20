# Kirana Udhaar Management System

A digital udhaar (customer credit) ledger for kirana stores: customers, credit entries, payments, automatic balances,
dues with overdue tracking, WhatsApp / SMS reminders, statements, dashboard and reports.

**Stack:** Node.js 22 + Express 5, PostgreSQL, plain HTML/CSS/JavaScript front-end (no build step).
**Why this stack:** Vercel runs Express with zero configuration, and Postgres survives serverless restarts
(a SQLite file would be wiped on every deploy).

---

## 1. Run it locally

You need Node 22+ and a PostgreSQL database (a free Neon database works, or Docker:
`docker run -d --name kirana-db -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=kirana -p 5432:5432 postgres:17`).

```bash
npm install
cp .env.example .env        # then edit DATABASE_URL and JWT_SECRET
npm run dev                 # http://localhost:3000
```

Tables are created automatically on the first request. To create them by hand: `npm run db:init`.
Open the app, register a shop, and press **Load sample data** on the empty dashboard to see everything populated.

## 2. Deploy to Vercel (about 10 minutes)

1. **Database.** Create a free PostgreSQL database at [neon.com](https://neon.com) (or add Neon from the Vercel
   Marketplace). Copy the connection string, it looks like `postgresql://user:pass@host/db?sslmode=require`.
2. **Push this folder to a GitHub repository** (the folder contents must be at the repository root, next to `package.json`).
3. **Vercel -> Add New -> Project -> import the repository.** Leave Framework Preset, Build Command and Output
   Directory on their defaults. Do not set anything else.
4. **Environment Variables** (before the first deploy):

   | Name | Value |
   |---|---|
   | `DATABASE_URL` | your connection string (the Neon Marketplace integration may add `POSTGRES_URL`, which also works) |
   | `JWT_SECRET` | any random string of 16+ characters: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` |

5. **Deploy.** Then open `https://YOUR-APP.vercel.app/api/health`. You should see `{"ok":true,"database":"ok","jwt_secret":"ok"}`.
   If not, the message tells you exactly what is wrong (wrong password, database unreachable, missing secret).

CLI alternative: `npm i -g vercel`, then `vercel` in this folder, add the two variables, then `vercel --prod`.

**Optional variables:** `DATABASE_SSL=no-verify` (provider with a self-signed certificate, e.g. some Supabase setups),
`APP_TIMEZONE` (default `Asia/Kolkata`; decides what "today" and "overdue" mean), `DISABLE_DEMO=true`.

**Region tip:** set the Vercel Function Region (Settings -> Functions) to the same region as your database. For an
Indian audience pick Mumbai (`bom1`) and a Mumbai/Singapore database. Otherwise every request pays a long round trip.

## 3. Test it

```bash
DATABASE_URL=postgresql://... JWT_SECRET=anything-long npm test
```

Runs 41 end-to-end checks against the real app and database (money maths, FIFO overdue, validation, security,
tenant isolation, concurrency, CSV, reports). It creates users named `tst...` and deletes them afterwards, so point
it at a development database, never one holding real data.

## 4. What maps to what (for your viva / report)

| Module in the project brief | Where it lives |
|---|---|
| 1. Registration & login | `auth.js`, `view-auth.js` |
| 2. Customer management | `routes-customers.js`, `view-customers.js`, `view-customer-detail.js`, `forms.js` |
| 3. Credit entries | `routes-entries.js` (`/api/credits`), `forms.js` |
| 4. Payments | `routes-entries.js` (`/api/payments`), `forms.js` |
| 5. Balance & ledger statement | `summaries.js` (`buildLedger`), `view-statement.js` |
| 6. Due payment management | `logic.js` (`dueSummary`), `routes-dues.js`, `view-dues.js` |
| 7. WhatsApp / SMS reminders | `view-dues.js` (`KUD.reminder`), `logic.js` (`reminderMessage`) |
| 8. Dashboard & analytics | `routes-dashboard.js`, `view-dashboard.js`, `charts.js` |
| 9. Reports & export | `routes-reports.js`, `csv.js`, `view-reports.js` |

Other files: `server.js` (entry, security headers, CSRF guard, static files), `db.js` / `schema.js` (database and
tables), `logic.js` (all money/date/overdue rules, no I/O), `validate.js`, `demo.js`, `test-api.js`.

## 5. Design decisions worth knowing

- **Money is stored as `NUMERIC(12,2)` and calculated in integer paise.** No floating point anywhere.
- **Overdue is calculated per credit entry with first-in-first-out allocation** (payments clear the oldest credit
  first), exactly as the brief recommends. A new purchase still inside its period never makes an account overdue.
- **Payments cannot exceed the outstanding balance**, including back-dated ones (checked in date order, with a row
  lock so two simultaneous requests cannot both pass). Advance payments are intentionally not supported.
- **Duplicate submissions are harmless:** every form sends a one-time key; a repeated request returns the original.
- **Customers with history cannot be deleted**, only deactivated. **Removed entries are kept in the database** (voided,
  not erased) but disappear from every total.
- **Security:** bcrypt passwords, HttpOnly + SameSite cookie sessions, account lock after 5 wrong passwords (15 min),
  CSRF header + Origin check, strict Content-Security-Policy (no inline scripts), parameterised SQL only, every query
  scoped to the logged-in shop, CSV formula-injection guard.

## 6. Honest limitations

- **PDF:** the statement uses the browser's *Print -> Save as PDF*. There is no server-side PDF generator.
- **WhatsApp:** click-to-chat. It opens WhatsApp with the message filled in and you press Send. Nothing is sent
  automatically (that needs the paid WhatsApp Business API).
- **SMS:** opens your phone's SMS app with the text filled in. A real SMS gateway (MSG91, Twilio...) needs an account and
  charges; `routes-dues.js` is the place to add one.
- **No password reset by email** and no multi-user roles per shop. One login = one shop.
- Login lockout is per account, not per IP. For a public production launch add Vercel Firewall rate limiting.
- Amounts are rupees only (single currency); one-time entry limit is ₹1,00,00,000.
