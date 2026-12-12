import { randomUUID } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { withTransaction, type Pool } from '../src/db/pool.js';
import { seedEvent } from '../src/db/seed.js';
import { startHoldSweeper } from '../src/jobs/expire-holds.js';
import { bookingsRepository } from '../src/modules/bookings/bookings.repository.js';
import { ticketStatusCounts } from './helpers/app.js';
import { createTestPool, resetDatabase } from './helpers/db.js';

let pool: Pool;
let eventId: string;

const log = { info: vi.fn(), error: vi.fn() } as unknown as FastifyBaseLogger;

beforeAll(async () => {
  pool = await createTestPool();
});

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await resetDatabase(pool);
  eventId = await seedEvent(pool, {
    tiers: [{ code: 'GA', name: 'General Admission', priceCents: 1_000, quantity: 5, sortOrder: 3 }],
  });
});

describe('hold sweeper', () => {
  it('releases expired holds and marks the booking EXPIRED', async () => {
    const bookingId = (await bookingsRepository.insertPendingBooking(pool, {
      userId: 'user-1',
      eventId,
      idempotencyKey: randomUUID(),
      requestHash: 'h',
    }))!;
    const [tier] = await bookingsRepository.findTiers(pool, eventId, ['GA']);
    await withTransaction(pool, async (client) => {
      const ids = await bookingsRepository.lockAvailableTickets(client, tier!.id, 2);
      await bookingsRepository.holdTickets(client, bookingId, ids, 60);
    });
    await pool.query(`UPDATE tickets SET held_until = now() - interval '1 second' WHERE booking_id = $1`, [
      bookingId,
    ]);

    const sweeper = startHoldSweeper({ pool, intervalMs: 60_000, log });
    await sweeper.runOnce();
    await sweeper.stop();

    expect(await ticketStatusCounts(pool)).toEqual({ AVAILABLE: 5 });
    expect((await bookingsRepository.findById(pool, bookingId))?.status).toBe('EXPIRED');
    expect(log.info).toHaveBeenCalledWith({ releasedTickets: 2, expiredBookings: 1 }, 'expired ticket holds released');
  });
});
