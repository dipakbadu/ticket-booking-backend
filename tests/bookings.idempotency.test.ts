import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Pool } from '../src/db/pool.js';
import { seedEvent } from '../src/db/seed.js';
import { MockPaymentGateway, type PaymentGateway } from '../src/modules/bookings/payment.js';
import { buildTestApp, postBooking, ticketStatusCounts } from './helpers/app.js';
import { createTestPool, resetDatabase } from './helpers/db.js';

let pool: Pool;
let app: FastifyInstance;
let eventId: string;
let charges = 0;

const countingGateway = (): PaymentGateway => {
  const inner = new MockPaymentGateway({ latencyMs: 20, failureRate: 0 });
  return {
    charge(request) {
      charges += 1;
      return inner.charge(request);
    },
    refund: () => inner.refund(),
  };
};

beforeAll(async () => {
  pool = await createTestPool();
  app = await buildTestApp(pool, { payment: countingGateway() });
});

afterAll(async () => {
  await app.close();
  await pool.end();
});

beforeEach(async () => {
  charges = 0;
  await resetDatabase(pool);
  eventId = await seedEvent(pool, {
    tiers: [{ code: 'VIP', name: 'VIP', priceCents: 10_000, quantity: 20, sortOrder: 1 }],
  });
});

describe('Idempotency-Key', () => {
  it('replays the original result for a sequential retry', async () => {
    const key = randomUUID();
    const payload = { eventId, items: [{ tierCode: 'VIP', quantity: 2 }] };
    const first = await postBooking(app, payload, { idempotencyKey: key });
    const second = await postBooking(app, payload, { idempotencyKey: key });

    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(201);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.json().booking).toEqual(first.json().booking);
    expect(charges).toBe(1);
    expect(await ticketStatusCounts(pool)).toEqual({ SOLD: 2, AVAILABLE: 18 });
  });

  it('creates exactly one booking for 10 parallel retries of the same key', async () => {
    const key = randomUUID();
    const payload = { eventId, items: [{ tierCode: 'VIP', quantity: 3 }] };
    const responses = await Promise.all(
      Array.from({ length: 10 }, () => postBooking(app, payload, { idempotencyKey: key })),
    );

    const statuses = responses.map((r) => r.statusCode);
    expect(statuses.every((s) => s === 201 || s === 409)).toBe(true);
    expect(responses.filter((r) => r.headers['idempotent-replayed'] === 'false')).toHaveLength(1);
    for (const r of responses.filter((x) => x.statusCode === 409)) {
      expect(r.json().error.code).toBe('BOOKING_IN_PROGRESS');
    }

    const { rows } = await pool.query('SELECT id FROM bookings');
    expect(rows).toHaveLength(1);
    expect(charges).toBe(1);
    expect(await ticketStatusCounts(pool)).toEqual({ SOLD: 3, AVAILABLE: 17 });
  });

  it('rejects the same key with a different body with 422', async () => {
    const key = randomUUID();
    await postBooking(app, { eventId, items: [{ tierCode: 'VIP', quantity: 1 }] }, { idempotencyKey: key });
    const res = await postBooking(app, { eventId, items: [{ tierCode: 'VIP', quantity: 2 }] }, { idempotencyKey: key });
    expect(res.statusCode).toBe(422);
    expect(res.json().error.code).toBe('IDEMPOTENCY_KEY_REUSED');
  });

  it('scopes keys per user', async () => {
    const key = randomUUID();
    const payload = { eventId, items: [{ tierCode: 'VIP', quantity: 1 }] };
    const a = await postBooking(app, payload, { idempotencyKey: key, userId: 'alice' });
    const b = await postBooking(app, payload, { idempotencyKey: key, userId: 'bob' });
    expect(a.statusCode).toBe(201);
    expect(b.statusCode).toBe(201);
    expect(b.json().booking.id).not.toBe(a.json().booking.id);
  });

  it('replays a payment failure without charging again', async () => {
    const key = randomUUID();
    const payload = { eventId, items: [{ tierCode: 'VIP', quantity: 1 }], simulatePayment: 'fail' as const };
    const first = await postBooking(app, payload, { idempotencyKey: key });
    const second = await postBooking(app, payload, { idempotencyKey: key });
    expect(first.statusCode).toBe(402);
    expect(second.statusCode).toBe(402);
    expect(second.json().error.details.booking.id).toBe(first.json().error.details.booking.id);
    expect(charges).toBe(1);
  });
});
