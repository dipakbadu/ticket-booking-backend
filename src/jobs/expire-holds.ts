import type { FastifyBaseLogger } from 'fastify';
import type { Pool } from '../db/pool.js';
import { bookingsRepository } from '../modules/bookings/bookings.repository.js';

export interface HoldSweeperOptions {
  pool: Pool;
  intervalMs: number;
  log: FastifyBaseLogger;
}

export interface HoldSweeper {
  runOnce(): Promise<void>;
  stop(): Promise<void>;
}

export function startHoldSweeper({ pool, intervalMs, log }: HoldSweeperOptions): HoldSweeper {
  let running: Promise<void> | null = null;

  const runOnce = (): Promise<void> => {
    if (running) return running;
    running = bookingsRepository
      .expireHolds(pool)
      .then(({ releasedTickets, expiredBookings }) => {
        if (releasedTickets > 0 || expiredBookings > 0) {
          log.info({ releasedTickets, expiredBookings }, 'expired ticket holds released');
        }
      })
      .catch((err: unknown) => {
        log.error({ err }, 'hold sweeper failed');
      })
      .finally(() => {
        running = null;
      });
    return running;
  };

  const timer = setInterval(() => void runOnce(), intervalMs);
  timer.unref();

  return {
    runOnce,
    async stop() {
      clearInterval(timer);
      await running;
    },
  };
}
