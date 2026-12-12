import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { withTransaction, type Pool } from '../src/db/pool.js';
import { seedEvent } from '../src/db/seed.js';
import { bookingsRepository, type TierRow } from '../src/modules/bookings/bookings.repository.js';
import { createTestPool, resetDatabase } from './helpers/db.js';

let pool: Pool;
let eventId: string;
let vip: TierRow;
let ga: TierRow;

const TIERS = [
  { code: 'VIP' as const, name: 'VIP', priceCents: 10_000, quantity: 5, sortOrder: 1 },
  { code: 'GA' as const, name: 'General Admission', priceCents: 1_000, quantity: 10, sortOrder: 3 },
];

async function newPending(userId = 'user-1'): Promise<string> {
  const id = await bookingsRepository.insertPendingBooking(pool, {
    userId,
    eventId,
    idempotencyKey: randomUUID(),
    requestHash: 'hash',
  });
  return id!;
}

async function hold(bookingId: string, tier: TierRow, quantity: number, ttlSeconds = 60): Promise<string[]> {
  return withTransaction(pool, async (client) => {
    const ids = await bookingsRepository.lockAvailableTickets(client, tier.id, quantity);
    await bookingsRepository.holdTickets(client, bookingId, ids, ttlSeconds);
    return ids;
  });
}

async function statusCounts(): Promise<Record<string, number>> {
  const { rows } = await pool.query<{ status: string; n: number }>(
    `SELECT status, count(*)::int AS n FROM tickets GROUP BY status`,
  );
  return Object.fromEntries(rows.map((r) => [r.status, r.n]));
}

beforeAll(async () => {
  pool = await createTestPool();
});

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await resetDatabase(pool);
  eventId = await seedEvent(pool, { tiers: TIERS });
  const tiers = await bookingsRepository.findTiers(pool, eventId, ['GA', 'VIP']);
  [vip, ga] = tiers as [TierRow, TierRow];
});

describe('bookingsRepository', () => {
  it('returns tiers in fixed lock order regardless of request order', () => {
    expect([vip.code, ga.code]).toEqual(['VIP', 'GA']);
  });

  it('returns null for a duplicate idempotency key instead of throwing', async () => {
    const key = randomUUID();
    const input = { userId: 'user-1', eventId, idempotencyKey: key, requestHash: 'h' };
    const first = await bookingsRepository.insertPendingBooking(pool, input);
    const second = await bookingsRepository.insertPendingBooking(pool, input);
    expect(first).toBeTruthy();
    expect(second).toBeNull();
    const found = await bookingsRepository.findByIdempotencyKey(pool, 'user-1', key);
    expect(found?.id).toBe(first);
  });

  it('gives concurrent transactions disjoint tickets via SKIP LOCKED', async () => {
    const clientA = await pool.connect();
    const clientB = await pool.connect();
    try {
      await clientA.query('BEGIN');
      await clientB.query('BEGIN');
      const a = await bookingsRepository.lockAvailableTickets(clientA, vip.id, 3);
      const b = await bookingsRepository.lockAvailableTickets(clientB, vip.id, 3);
      expect(a).toHaveLength(3);
      expect(b).toHaveLength(2);
      expect(a.filter((id) => b.includes(id))).toEqual([]);
    } finally {
      await clientA.query('ROLLBACK');
      await clientB.query('ROLLBACK');
      clientA.release();
      clientB.release();
    }
  });

  it('does not hold a ticket that is no longer available', async () => {
    const first = await newPending();
    const ids = await hold(first, vip, 2);
    const second = await newPending();
    const held = await withTransaction(pool, (client) =>
      bookingsRepository.holdTickets(client, second, ids, 60),
    );
    expect(held).toBe(0);
  });

  it('holds, sells and confirms a booking', async () => {
    const bookingId = await newPending();
    const ids = await hold(bookingId, vip, 2);
    const total = await withTransaction(pool, (client) =>
      bookingsRepository.insertItemsAndTotal(client, bookingId, [
        { tierId: vip.id, quantity: 2, unitPriceCents: vip.price_cents },
      ]),
    );
    expect(total).toBe(20_000);

    await withTransaction(pool, async (client) => {
      expect(await bookingsRepository.sellHeldTickets(client, bookingId)).toBe(2);
      expect(await bookingsRepository.confirmBooking(client, bookingId, 'ref-1')).toBe(true);
    });

    const details = await bookingsRepository.findById(pool, bookingId);
    expect(details?.status).toBe('CONFIRMED');
    expect(details?.payment_ref).toBe('ref-1');
    expect([...(details?.ticket_ids ?? [])].sort()).toEqual([...ids].sort());
    expect(details?.items).toEqual([
      { tier_id: vip.id, tier_code: 'VIP', quantity: 2, unit_price_cents: 10_000 },
    ]);
    expect(await statusCounts()).toEqual({ SOLD: 2, AVAILABLE: 13 });
  });

  it('confirms a booking only once', async () => {
    const bookingId = await newPending();
    await hold(bookingId, ga, 1);
    await withTransaction(pool, async (client) => {
      await bookingsRepository.sellHeldTickets(client, bookingId);
      expect(await bookingsRepository.confirmBooking(client, bookingId, 'ref-1')).toBe(true);
      expect(await bookingsRepository.confirmBooking(client, bookingId, 'ref-2')).toBe(false);
      expect(await bookingsRepository.failBooking(client, bookingId, 'LATE')).toBe(false);
    });
  });

  it('releases held tickets when payment fails', async () => {
    const bookingId = await newPending();
    await hold(bookingId, ga, 4);
    await withTransaction(pool, async (client) => {
      expect(await bookingsRepository.releaseHeldTickets(client, bookingId)).toBe(4);
      expect(await bookingsRepository.failBooking(client, bookingId, 'PAYMENT_DECLINED')).toBe(true);
    });
    const details = await bookingsRepository.findById(pool, bookingId);
    expect(details?.status).toBe('FAILED');
    expect(details?.failure_reason).toBe('PAYMENT_DECLINED');
    expect(details?.ticket_ids).toEqual([]);
    expect(await statusCounts()).toEqual({ AVAILABLE: 15 });
  });

  it('expires stale holds and refuses to sell them afterwards', async () => {
    const stale = await newPending('user-1');
    const fresh = await newPending('user-2');
    await hold(stale, vip, 2);
    await hold(fresh, ga, 3);
    await pool.query(`UPDATE tickets SET held_until = now() - interval '1 second' WHERE booking_id = $1`, [
      stale,
    ]);

    expect(await bookingsRepository.expireHolds(pool)).toEqual({ releasedTickets: 2, expiredBookings: 1 });
    expect((await bookingsRepository.findById(pool, stale))?.status).toBe('EXPIRED');
    expect((await bookingsRepository.findById(pool, fresh))?.status).toBe('PENDING');

    const sold = await withTransaction(pool, (client) => bookingsRepository.sellHeldTickets(client, stale));
    expect(sold).toBe(0);
    expect(await statusCounts()).toEqual({ AVAILABLE: 12, HELD: 3 });
  });

  it('refuses to sell a hold that has passed its expiry before the sweeper runs', async () => {
    const bookingId = await newPending();
    await hold(bookingId, vip, 1);
    await pool.query(`UPDATE tickets SET held_until = now() - interval '1 second' WHERE booking_id = $1`, [
      bookingId,
    ]);
    const sold = await withTransaction(pool, (client) => bookingsRepository.sellHeldTickets(client, bookingId));
    expect(sold).toBe(0);
  });

  it('returns null for an unknown booking', async () => {
    expect(await bookingsRepository.findById(pool, randomUUID())).toBeNull();
  });
});
