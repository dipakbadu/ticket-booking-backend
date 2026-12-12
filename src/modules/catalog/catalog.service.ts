import type { Pool } from '../../db/pool.js';
import { notFound } from '../../lib/errors.js';
import { toEventDto, toTierDto, type EventTiersResponse, type ListEventsResponse } from './catalog.dto.js';
import { catalogRepository } from './catalog.repository.js';

export interface CatalogService {
  listEvents(): Promise<ListEventsResponse>;
  getEventTiers(eventId: string): Promise<EventTiersResponse>;
}

export function createCatalogService(pool: Pool): CatalogService {
  return {
    async listEvents() {
      const events = await catalogRepository.listEvents(pool);
      return { events: events.map(toEventDto) };
    },

    async getEventTiers(eventId) {
      const event = await catalogRepository.findEvent(pool, eventId);
      if (!event) throw notFound('Event', { eventId });
      const tiers = await catalogRepository.tierAvailability(pool, eventId);
      return { event: toEventDto(event), tiers: tiers.map(toTierDto) };
    },
  };
}
