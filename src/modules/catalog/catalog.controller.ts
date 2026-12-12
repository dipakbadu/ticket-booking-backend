import type { FastifyRequest } from 'fastify';
import type { EventParams, EventTiersResponse, ListEventsResponse } from './catalog.dto.js';
import type { CatalogService } from './catalog.service.js';

export function createCatalogController(service: CatalogService) {
  return {
    listEvents(): Promise<ListEventsResponse> {
      return service.listEvents();
    },

    getEventTiers(req: FastifyRequest<{ Params: EventParams }>): Promise<EventTiersResponse> {
      return service.getEventTiers(req.params.eventId);
    },
  };
}
