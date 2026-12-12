# Ticket Booking Backend

API for booking concert tickets. Node.js 20, TypeScript, Fastify, PostgreSQL 16.
The React frontend is in a separate repo.

## Running it

You need Node 20+ and Docker.

```bash
cp .env.example .env
docker compose up -d --wait db
npm install
npm run db:migrate
npm run db:seed
npm run dev
```

The API runs on http://localhost:4000 and Postgres on port 5544 (change with `DB_PORT`).
The seed creates one concert with 50 VIP, 100 Front Row and 1000 GA tickets.

Tests need the database container running. They create their own `tickets_test` database.

```bash
npm test
```

## API

All routes are under `/api/v1`. There is no auth; the user is whatever you send in `X-User-Id`.

- `GET /events` lists concerts
- `GET /events/:eventId/tiers` returns each tier with price and how many tickets are left
- `POST /bookings` books tickets
- `GET /bookings/:bookingId` returns a booking (only to the user who made it)

Booking request:

```
POST /api/v1/bookings
X-User-Id: alice
Idempotency-Key: 4f1c...   (a UUID, one per click on "Book")

{
  "eventId": "...",
  "items": [{ "tierCode": "VIP", "quantity": 2 }, { "tierCode": "GA", "quantity": 1 }],
  "simulatePayment": "success"
}
```

`simulatePayment` can be `success` or `fail`. Payment is mocked.

Responses: `201` booked, `400` invalid input, `402` payment failed, `404` unknown event or tier,
`409` not enough tickets / request already in progress / hold expired, `422` idempotency key reused with a different body.
Errors look like `{ "error": { "code": "INSUFFICIENT_INVENTORY", "message": "...", "details": {} } }`.

Prices are in USD cents and times are UTC.

## Preventing duplicate bookings

There are two problems to solve: two users getting the same ticket, and one user's request being processed twice (double click, network retry).

### Same ticket, two users

Every ticket is its own row in the `tickets` table with a `status` (`AVAILABLE`, `HELD`, `SOLD`) and a single `booking_id` column. A ticket can only point at one booking.

A booking happens in two short transactions with the payment call in between:

1. Hold. In one transaction, for each requested tier:

   ```sql
   SELECT id FROM tickets
   WHERE tier_id = $1 AND status = 'AVAILABLE'
   ORDER BY id LIMIT $2
   FOR UPDATE SKIP LOCKED;
   ```

   `FOR UPDATE` locks the rows so no other transaction can take them. `SKIP LOCKED` means another buyer running at the same moment skips those rows and takes different ones instead of waiting.
   If any tier doesn't have enough tickets, the whole transaction rolls back and nothing is held (`409`).
   Otherwise the tickets are set to `HELD` with this booking's id and an expiry (`held_until`, 2 minutes).

2. Pay. The mock payment runs with no transaction open, so no locks are held while waiting on it.

3. Confirm or release. On success the tickets move from `HELD` to `SOLD`. On failure they go back to `AVAILABLE`.

Other things that keep this safe:

- Every update checks the current status in its `WHERE` clause (`... AND status = 'HELD'`) and the code checks how many rows changed. A stale request can't overwrite a ticket that has already moved on.
- Tiers are always locked in the same order (VIP, Front Row, GA), so two multi-tier bookings can't deadlock.
- The database has `CHECK` constraints: an `AVAILABLE` ticket has no booking, a `HELD` or `SOLD` ticket always has one.
- If payment takes longer than the hold, confirming fails (`held_until > now()` is part of the update), the payment is refunded and the user gets `409 HOLD_EXPIRED`.
- A background job runs every 30 seconds and releases holds that have expired, for example if the server crashed after holding tickets but before confirming.

Locks are in Postgres, not in application memory, so this works with any number of API instances.

### Same request twice

The client sends an `Idempotency-Key` header, generated once per click and reused on retries.
`bookings` has a unique constraint on `(user_id, idempotency_key)`, so a second request with the same key can't insert a second booking. Instead it gets the result of the first one:

- first one succeeded: same `201` response, no second charge
- first one still running: `409 BOOKING_IN_PROGRESS`
- first one failed: same error again
- same key but different body: `422`

### Tests

`tests/bookings.concurrency.test.ts` sends 200 booking requests at the same time for 50 VIP tickets. Exactly 50 succeed, 150 get `409`, and no ticket ends up in two bookings.
`tests/bookings.idempotency.test.ts` sends the same key 10 times in parallel and checks that only one booking and one charge happen.

## Code layout

```
src/modules/<module>/
  *.routes.ts        routes and their schemas
  *.controller.ts    reads the request, calls the service
  *.service.ts       business logic and transactions
  *.repository.ts    SQL
  *.schemas.ts       Zod validation
  *.dto.ts           response types and mappers
src/jobs/expire-holds.ts   releases expired holds
src/db/migrations/         SQL schema
```

All SQL that locks or changes tickets is in `src/modules/bookings/bookings.repository.ts`.

## Decisions and trade-offs

- One row per ticket instead of a counter per tier. It matches "the same ticket" in the brief and lets buyers lock different rows in parallel. Costs more rows, which is fine at a few thousand per event.
- `SKIP LOCKED` instead of waiting on locks. Requests never queue behind each other. The downside: under heavy load a user can be told a tier is sold out while other people are holding tickets that later get released. Retrying a moment later works.
- Hold, then pay, then confirm. Keeps locks short, but needs the expiry job to clean up after crashes.
- `READ COMMITTED` isolation. The row locks give the guarantee, so `SERIALIZABLE` would only add retries.
- Plain SQL with `pg` instead of an ORM, so the locking is easy to see.
- Fastify instead of Express for lower overhead, and Zod for validation.
- Money stored as integer cents. Prices always come from the database, never from the request.

## Scaling

Not implemented, just how I'd approach the targets in the brief (1M daily users, 50k concurrent, 99.99% uptime, booking p95 under 500ms).

- The API is stateless, so it can run as many instances as needed across several zones and regions behind a load balancer.
- Most traffic is people browsing availability. That can be cached at a CDN or in Redis for a few seconds. A stale count is fine because booking always re-checks under a lock.
- Ticket inventory for an event needs one source of truth. I'd use a managed Postgres with a standby in another zone and automatic failover, plus read replicas for the catalog. For true multi-region writes, a distributed SQL database like CockroachDB or Spanner could keep each event's data close to its venue.
- PgBouncer in front of Postgres, and the `tickets` table partitioned by event.
- For big on-sales, a waiting room that lets buyers in at a rate the database can handle, plus per-user rate limits.
- Booking latency is two small transactions (a few ms each) plus the payment call. Nothing waits on locks, so p95 stays low as long as the database isn't overloaded, which the waiting room prevents.
- Health checks (`/health`, `/ready`) for the load balancer, graceful shutdown, and the expiry job for crash recovery. In production I'd add an outbox table for payment events and metrics on booking latency and failure rates.
