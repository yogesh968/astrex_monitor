# Astrex Monitor

Watches any website from the outside. You give it an address; nothing is installed on the site.

| Check | What it catches | Default interval |
|---|---|---|
| Uptime | Site down, error status codes, slow responses, a required text missing from the page | 5 minutes |
| SSL certificate | Expired, untrusted or soon-to-expire certificates | daily |
| Domain expiry | Domain registration about to lapse (via RDAP) | daily |
| Page health | Blank page, JavaScript errors, broken links (real browser) | hourly |
| Performance & SEO | Lighthouse scores and Core Web Vitals (Google PageSpeed Insights) | daily |

Alerts go out when a problem is confirmed and again when it recovers, by email, Slack, Discord, webhook, SMS or WhatsApp. Each site can have a public status page.

## Run locally

```bash
npm install
cp .env.example .env.local   # set AUTH_SECRET, CRON_SECRET, ENCRYPTION_KEY to random strings
npm run dev
```

- With `DATABASE_URL` empty, an embedded Postgres is created in `./.data`. No database server needed.
- With `RESEND_API_KEY` empty, the sign-in link is printed in the terminal instead of emailed.
- Nothing runs the schedule locally. Trigger it by hand:

```bash
curl -H "Authorization: Bearer $CRON_SECRET" http://localhost:3000/api/cron/tick
```

## Deploy to Vercel

1. Create a Postgres database (Neon, from the Vercel Marketplace) and set `DATABASE_URL`.
2. Run the migrations once: `DATABASE_URL=... npm run db:migrate`.
3. Set the variables listed in `.env.example`. `ALLOWED_EMAILS` decides who can sign in; if it is empty, nobody can.
4. Deploy. `vercel.json` schedules the checker every minute and a daily rollup. Per-minute cron needs a Vercel Pro team.

## How it works

- `src/app/api/cron/tick` claims the monitors that are due and hands them to `src/app/api/checks/run` in small batches.
- `src/lib/checks/` has one file per check type, all with the same interface. To add a check, add a file and list it in `index.ts`.
- `src/lib/incidents.ts` decides when a failure becomes an incident (two failures in a row for uptime) and sends alerts once per incident.
- `src/lib/checks/safe-url.ts` stops the checker from being pointed at private or internal addresses.
- `src/lib/stats.ts` keeps raw results for 30 days and daily summaries forever.

## Commands

| Command | Does |
|---|---|
| `npm run dev` | Start the app |
| `npm test` | Unit tests |
| `npm run typecheck` / `npm run lint` | Static checks |
| `npm run db:generate` | Create a migration after editing `src/db/schema.ts` |
| `npm run db:migrate` | Apply migrations to `DATABASE_URL` |
