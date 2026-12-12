import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import type { Pool } from '../../src/db/pool.js';
import type { PaymentGateway } from '../../src/modules/bookings/payment.js';
import { TEST_DATABASE_URL } from './db.js';

export interface TestAppOptions {
  payment?: PaymentGateway;
  holdTtlSeconds?: number;
}

export async function buildTestApp(pool: Pool, options: TestAppOptions = {}): Promise<FastifyInstance> {
  const config = loadConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: TEST_DATABASE_URL,
    PAYMENT_LATENCY_MS: '0',
    HOLD_TTL_SECONDS: String(options.holdTtlSeconds ?? 120),
  });
  const app = await buildApp({ config, pool, payment: options.payment });
  await app.ready();
  return app;
}

export interface BookingRequest {
  eventId: string;
  items: { tierCode: string; quantity: number }[];
  simulatePayment?: 'success' | 'fail';
}

export function postBooking(
  app: FastifyInstance,
  payload: BookingRequest,
  headers: { userId?: string; idempotencyKey?: string } = {},
) {
  return app.inject({
    method: 'POST',
    url: '/api/v1/bookings',
    headers: {
      'x-user-id': headers.userId ?? 'user-1',
      'idempotency-key': headers.idempotencyKey ?? randomUUID(),
    },
    payload,
  });
}

export async function ticketStatusCounts(pool: Pool): Promise<Record<string, number>> {
  const { rows } = await pool.query<{ status: string; n: number }>(
    `SELECT status, count(*)::int AS n FROM tickets GROUP BY status`,
  );
  return Object.fromEntries(rows.map((r) => [r.status, r.n]));
}
