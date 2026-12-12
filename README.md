# Ticket Booking Backend

Concert ticket booking API built with Node.js, TypeScript, Fastify and PostgreSQL.
It is designed so that two users can never book the same ticket, even when they click at the same moment.

> Work in progress. The booking flow and the design write-up are coming in later commits.

## Requirements

- Node.js 20+
- Docker (runs Postgres)

## Run locally

```bash
cp .env.example .env
docker compose up -d --wait db   # Postgres on localhost:5544
npm install
npm run db:migrate
npm run db:seed                  # 1 concert: 50 VIP, 100 Front Row, 1000 GA tickets
npm run dev                      # API on http://localhost:4000
```

If port 5544 is taken, set `DB_PORT` before `docker compose up` and update `DATABASE_URL` in `.env`.

## API (so far)

| Method | Path | Description |
|--------|------|-------------|
| GET | `/health` | Liveness check |
| GET | `/ready` | Readiness check (database reachable) |
| GET | `/api/v1/events` | List concerts |
| GET | `/api/v1/events/:eventId/tiers` | Tiers with price (USD cents) and available count |

## Scripts

| Script | Purpose |
|--------|---------|
| `npm run dev` | Start API with reload |
| `npm run build` / `npm start` | Compile and run production build |
| `npm run db:migrate` | Apply SQL migrations |
| `npm run db:seed` | Insert a sample concert |
| `npm test` | Run tests (needs the database running) |
| `npm run typecheck` / `npm run lint` | Static checks |
