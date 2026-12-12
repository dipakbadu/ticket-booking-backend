import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Pool } from '../src/db/pool.js';
import { seedEvent } from '../src/db/seed.js';
import { MockPaymentGateway, type ChargeRequest, type PaymentGateway } from '../src/modules/bookings/payment.js';
import { buildTestApp, postBooking, ticketStatusCounts } from './helpers/app.js';
import { createTestPool, resetDatabase } from './helpers/db.js';

const TIERS = [
  { code: 'VIP' as const, name: 'VIP', priceCents: 10_000, quantity: 5, sortOrder: 1 },
  { code: 'FRONT_ROW' as const, name: 'Front Row', priceCents: 5_000, quantity: 5, sortOrder: 2 },
  { code: 'GA' as const, name: 'General Admission', priceCents: 1_000, quantity: 3, sortOrder: 3 },
];

let pool: Pool;
let app: FastifyInstance;
let eventId: string;

beforeAll(async () => {
  pool = await createTestPool();
  app = await buildTestApp(pool);
});

afterAll(async () => {
  await app.close();
  await pool.end();
});

beforeEach(async () => {
  await resetDatabase(pool);
  eventId = await seedEvent(pool, { tiers: TIERS });
});

describe('POST /api/v1/bookings', () => {
  it('confirms a multi-tier booking and sells the tickets', async () => {
    const res = await postBooking(app, {
      eventId,
      items: [
        { tierCode: 'GA', quantity: 2 },
        { tierCode: 'VIP', quantity: 1 },
      ],
    });

    expect(res.statusCode).toBe(201);
    expect(res.headers['idempotent-replayed']).toBe('false');
    const { booking } = res.json();
    expect(booking.status).toBe('CONFIRMED');
    expect(booking.totalCents).toBe(12_000);
    expect(booking.currency).toBe('USD');
    expect(booking.items).toEqual([
      { tierCode: 'VIP', quantity: 1, unitPriceCents: 10_000 },
      { tierCode: 'GA', quantity: 2, unitPriceCents: 1_000 },
    ]);
    expect(booking.ticketIds).toHaveLength(3);
    expect(await ticketStatusCounts(pool)).toEqual({ SOLD: 3, AVAILABLE: 10 });
  });

  it('reserves nothing when any tier is short (all-or-nothing)', async () => {
    const res = await postBooking(app, {
      eventId,
      items: [
        { tierCode: 'VIP', quantity: 2 },
        { tierCode: 'GA', quantity: 5 },
      ],
    });

    expect(res.statusCode).toBe(409);
    expect(res.json().error).toEqual({
      code: 'INSUFFICIENT_INVENTORY',
      message: 'Not enough tickets available',
      details: { shortages: [{ tierCode: 'GA', requested: 5, available: 3 }] },
    });
    expect(await ticketStatusCounts(pool)).toEqual({ AVAILABLE: 13 });
    const { rows } = await pool.query('SELECT 1 FROM bookings');
    expect(rows).toHaveLength(0);
  });

  it('returns 402 and releases tickets when payment fails', async () => {
    const res = await postBooking(app, {
      eventId,
      items: [{ tierCode: 'VIP', quantity: 2 }],
      simulatePayment: 'fail',
    });

    expect(res.statusCode).toBe(402);
    const { error } = res.json();
    expect(error.code).toBe('PAYMENT_FAILED');
    expect(error.details.booking.status).toBe('FAILED');
    expect(error.details.booking.failureReason).toBe('PAYMENT_DECLINED');
    expect(error.details.booking.ticketIds).toEqual([]);
    expect(await ticketStatusCounts(pool)).toEqual({ AVAILABLE: 13 });
  });

  it('returns 404 for an unknown event', async () => {
    const res = await postBooking(app, { eventId: randomUUID(), items: [{ tierCode: 'VIP', quantity: 1 }] });
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe('NOT_FOUND');
  });

  it('returns 404 for a tier the event does not sell', async () => {
    const otherEvent = await seedEvent(pool, { tiers: [TIERS[0]!] });
    const res = await postBooking(app, { eventId: otherEvent, items: [{ tierCode: 'GA', quantity: 1 }] });
    expect(res.statusCode).toBe(404);
    expect(res.json().error.details).toEqual({ eventId: otherEvent, tierCodes: ['GA'] });
  });

  it.each([
    ['quantity above 10', { items: [{ tierCode: 'VIP', quantity: 11 }] }],
    ['quantity of 0', { items: [{ tierCode: 'VIP', quantity: 0 }] }],
    ['duplicate tier codes', { items: [{ tierCode: 'VIP', quantity: 1 }, { tierCode: 'VIP', quantity: 1 }] }],
    ['unknown tier code', { items: [{ tierCode: 'BALCONY', quantity: 1 }] }],
    ['empty items', { items: [] }],
  ])('rejects %s with 400', async (_name, override) => {
    const res = await postBooking(app, { eventId, ...override });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_ERROR');
  });

  it('requires an Idempotency-Key header', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/bookings',
      headers: { 'x-user-id': 'user-1' },
      payload: { eventId, items: [{ tierCode: 'VIP', quantity: 1 }] },
    });
    expect(res.statusCode).toBe(400);
  });

  it('refunds and returns 409 when the hold expires before confirmation', async () => {
    const refunds: string[] = [];
    const inner = new MockPaymentGateway({ latencyMs: 0, failureRate: 0 });
    const slowGateway: PaymentGateway = {
      async charge(request: ChargeRequest) {
        await pool.query(`UPDATE tickets SET held_until = now() - interval '1 second' WHERE booking_id = $1`, [
          request.bookingId,
        ]);
        return inner.charge(request);
      },
      async refund(ref) {
        refunds.push(ref);
      },
    };
    const expiringApp = await buildTestApp(pool, { payment: slowGateway });
    try {
      const res = await postBooking(expiringApp, { eventId, items: [{ tierCode: 'VIP', quantity: 2 }] });
      expect(res.statusCode).toBe(409);
      const { error } = res.json();
      expect(error.code).toBe('HOLD_EXPIRED');
      expect(error.details.booking.status).toBe('FAILED');
      expect(refunds).toHaveLength(1);
      expect(await ticketStatusCounts(pool)).toEqual({ AVAILABLE: 13 });
    } finally {
      await expiringApp.close();
    }
  });
});

describe('GET /api/v1/bookings/:bookingId', () => {
  it('returns the booking to its owner only', async () => {
    const created = await postBooking(app, { eventId, items: [{ tierCode: 'GA', quantity: 1 }] });
    const { booking } = created.json();

    const own = await app.inject({ url: `/api/v1/bookings/${booking.id}`, headers: { 'x-user-id': 'user-1' } });
    expect(own.statusCode).toBe(200);
    expect(own.json().booking).toEqual(booking);

    const other = await app.inject({ url: `/api/v1/bookings/${booking.id}`, headers: { 'x-user-id': 'user-2' } });
    expect(other.statusCode).toBe(404);
  });
});
