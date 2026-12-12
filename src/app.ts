import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import {
  serializerCompiler,
  validatorCompiler,
  hasZodFastifySchemaValidationErrors,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import type { Config } from './config.js';
import type { Pool } from './db/pool.js';
import { AppError, type ErrorBody } from './lib/errors.js';
import { healthRoutes } from './modules/health.routes.js';
import { catalogRoutes } from './modules/catalog/catalog.routes.js';
import { bookingsRoutes } from './modules/bookings/bookings.routes.js';
import { MockPaymentGateway, type PaymentGateway } from './modules/bookings/payment.js';

export interface AppDeps {
  config: Config;
  pool: Pool;
  payment?: PaymentGateway;
}

export async function buildApp({ config, pool, payment }: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({
    logger:
      config.NODE_ENV === 'development'
        ? { level: config.LOG_LEVEL, transport: { target: 'pino-pretty' } }
        : { level: config.LOG_LEVEL },
    genReqId: (req) => (req.headers['x-request-id'] as string | undefined) ?? crypto.randomUUID(),
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  await app.register(cors, {
    origin: config.CORS_ORIGIN.split(',').map((o) => o.trim()),
    allowedHeaders: ['Content-Type', 'Idempotency-Key', 'X-User-Id', 'X-Request-Id'],
    exposedHeaders: ['Idempotent-Replayed'],
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof AppError) {
      const body: ErrorBody = { error: { code: err.code, message: err.message, details: err.details } };
      return reply.status(err.httpStatus).send(body);
    }
    if (hasZodFastifySchemaValidationErrors(err)) {
      const body: ErrorBody = {
        error: { code: 'VALIDATION_ERROR', message: 'Invalid request', details: { issues: err.validation } },
      };
      return reply.status(400).send(body);
    }
    req.log.error({ err }, 'unhandled error');
    const body: ErrorBody = { error: { code: 'INTERNAL_ERROR', message: 'Something went wrong' } };
    return reply.status(500).send(body);
  });

  app.setNotFoundHandler((req, reply) => {
    const body: ErrorBody = { error: { code: 'NOT_FOUND', message: `Route ${req.method} ${req.url} not found` } };
    return reply.status(404).send(body);
  });

  await app.register(healthRoutes, { pool });
  await app.register(catalogRoutes, { prefix: '/api/v1', pool });
  await app.register(bookingsRoutes, {
    prefix: '/api/v1',
    pool,
    holdTtlSeconds: config.HOLD_TTL_SECONDS,
    payment:
      payment ??
      new MockPaymentGateway({ latencyMs: config.PAYMENT_LATENCY_MS, failureRate: config.PAYMENT_FAILURE_RATE }),
  });

  return app;
}
