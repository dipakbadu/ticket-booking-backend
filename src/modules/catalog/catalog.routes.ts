import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Pool } from '../../db/pool.js';
import { notFound } from '../../lib/errors.js';
import { catalogRepo } from './catalog.repo.js';

const EventDto = z.object({
  id: z.string().uuid(),
  name: z.string(),
  venue: z.string(),
  startsAt: z.string(),
});

const TierDto = z.object({
  id: z.string().uuid(),
  code: z.enum(['VIP', 'FRONT_ROW', 'GA']),
  name: z.string(),
  priceCents: z.number().int(),
  currency: z.literal('USD'),
  total: z.number().int(),
  available: z.number().int(),
});

export const catalogRoutes: FastifyPluginAsync<{ pool: Pool }> = async (fastify, { pool }) => {
  const app = fastify.withTypeProvider<ZodTypeProvider>();

  app.get('/events', { schema: { response: { 200: z.object({ events: z.array(EventDto) }) } } }, async () => {
    const events = await catalogRepo.listEvents(pool);
    return {
      events: events.map((e) => ({ id: e.id, name: e.name, venue: e.venue, startsAt: e.starts_at.toISOString() })),
    };
  });

  app.get(
    '/events/:eventId/tiers',
    {
      schema: {
        params: z.object({ eventId: z.string().uuid() }),
        response: { 200: z.object({ event: EventDto, tiers: z.array(TierDto) }) },
      },
    },
    async (req) => {
      const { eventId } = req.params;
      const event = await catalogRepo.findEvent(pool, eventId);
      if (!event) throw notFound('Event', { eventId });
      const tiers = await catalogRepo.tierAvailability(pool, eventId);
      return {
        event: { id: event.id, name: event.name, venue: event.venue, startsAt: event.starts_at.toISOString() },
        tiers: tiers.map((t) => ({
          id: t.id,
          code: t.code,
          name: t.name,
          priceCents: t.price_cents,
          currency: 'USD' as const,
          total: t.total_quantity,
          available: t.available,
        })),
      };
    },
  );
};
