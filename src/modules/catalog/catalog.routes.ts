import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { Pool } from '../../db/pool.js';
import { createCatalogController } from './catalog.controller.js';
import { EventParams, EventTiersResponse, ListEventsResponse } from './catalog.schemas.js';
import { createCatalogService } from './catalog.service.js';

export const catalogRoutes: FastifyPluginAsync<{ pool: Pool }> = async (fastify, { pool }) => {
  const app = fastify.withTypeProvider<ZodTypeProvider>();
  const controller = createCatalogController(createCatalogService(pool));

  app.get('/events', { schema: { response: { 200: ListEventsResponse } } }, controller.listEvents);

  app.get(
    '/events/:eventId/tiers',
    { schema: { params: EventParams, response: { 200: EventTiersResponse } } },
    controller.getEventTiers,
  );
};
