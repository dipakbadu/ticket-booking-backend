import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Pool } from '../src/db/pool.js';
import { seedEvent } from '../src/db/seed.js';
import { MockPaymentGateway } from '../src/modules/bookings/payment.js';
import { buildTestApp, postBooking, ticketStatusCounts } from './helpers/app.js';
import { createTestPool, resetDatabase } from './helpers/db.js';

let pool: Pool;
let app: FastifyInstance;
let eventId: string;

beforeAll(async () => {
  pool = await createTestPool(30);
  app = await buildTestApp(pool, { payment: new MockPaymentGateway({ latencyMs: 25, failureRate: 0 }) });
});

afterAll(async () => {
  await app.close();
  await pool.end();
});

beforeEach(async () => {
  await resetDatabase(pool);
  eventId = await seedEvent(pool, {
    tiers: [
      { code: 'VIP', name: 'VIP', priceCents: 10_000, quantity: 50, sortOrder: 1 },
      { code: 'GA', name: 'General Admission', priceCents: 1_000, quantity: 50, sortOrder: 3 },
    ],
  });
});

async function assertNoDoubleBooking(): Promise<void> {
  const { rows } = await pool.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM tickets t
       JOIN bookings b ON b.id = t.booking_id
      WHERE t.status = 'SOLD' AND b.status <> 'CONFIRMED'`,
  );
  expect(rows[0]!.n).toBe(0);
  const sold = await pool.query<{ booked: number; sold: number }>(
    `SELECT (SELECT coalesce(sum(i.quantity), 0)::int FROM booking_items i
               JOIN bookings b ON b.id = i.booking_id WHERE b.status = 'CONFIRMED') AS booked,
            (SELECT count(*)::int FROM tickets WHERE status = 'SOLD') AS sold`,
  );
  expect(sold.rows[0]!.booked).toBe(sold.rows[0]!.sold);
}

describe('concurrent booking', () => {
  it('sells exactly 50 VIP tickets to 200 parallel buyers', async () => {
    const responses = await Promise.all(
      Array.from({ length: 200 }, (_, i) =>
        postBooking(app, { eventId, items: [{ tierCode: 'VIP', quantity: 1 }] }, { userId: `buyer-${i}` }),
      ),
    );

    const confirmed = responses.filter((r) => r.statusCode === 201);
    const rejected = responses.filter((r) => r.statusCode === 409);
    expect(confirmed).toHaveLength(50);
    expect(rejected).toHaveLength(150);
    expect(rejected.every((r) => r.json().error.code === 'INSUFFICIENT_INVENTORY')).toBe(true);

    const ticketIds = confirmed.flatMap((r) => r.json().booking.ticketIds as string[]);
    expect(new Set(ticketIds).size).toBe(50);

    expect(await ticketStatusCounts(pool)).toEqual({ SOLD: 50, AVAILABLE: 50 });
    await assertNoDoubleBooking();
  });

  it('never oversells with mixed multi-tier orders racing', async () => {
    const responses = await Promise.all(
      Array.from({ length: 60 }, (_, i) =>
        postBooking(
          app,
          {
            eventId,
            items:
              i % 2 === 0
                ? [
                    { tierCode: 'GA', quantity: 2 },
                    { tierCode: 'VIP', quantity: 1 },
                  ]
                : [{ tierCode: 'VIP', quantity: 2 }],
          },
          { userId: `buyer-${i}` },
        ),
      ),
    );

    expect(responses.every((r) => r.statusCode === 201 || r.statusCode === 409)).toBe(true);
    const counts = await ticketStatusCounts(pool);
    expect(counts.HELD ?? 0).toBe(0);
    expect((counts.SOLD ?? 0) + (counts.AVAILABLE ?? 0)).toBe(100);

    const ticketIds = responses
      .filter((r) => r.statusCode === 201)
      .flatMap((r) => r.json().booking.ticketIds as string[]);
    expect(new Set(ticketIds).size).toBe(ticketIds.length);
    expect(ticketIds.length).toBe(counts.SOLD ?? 0);
    await assertNoDoubleBooking();
  });
});
