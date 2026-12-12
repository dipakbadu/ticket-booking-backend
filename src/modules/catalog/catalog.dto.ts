import type { z } from 'zod';
import type { EventRow, TierAvailabilityRow } from './catalog.repository.js';
import type {
  EventDto as EventDtoSchema,
  EventParams as EventParamsSchema,
  EventTiersResponse as EventTiersResponseSchema,
  ListEventsResponse as ListEventsResponseSchema,
  TierDto as TierDtoSchema,
} from './catalog.schemas.js';

export type EventDto = z.infer<typeof EventDtoSchema>;
export type TierDto = z.infer<typeof TierDtoSchema>;
export type EventParams = z.infer<typeof EventParamsSchema>;
export type ListEventsResponse = z.infer<typeof ListEventsResponseSchema>;
export type EventTiersResponse = z.infer<typeof EventTiersResponseSchema>;

export const toEventDto = (e: EventRow): EventDto => ({
  id: e.id,
  name: e.name,
  venue: e.venue,
  startsAt: e.starts_at.toISOString(),
});

export const toTierDto = (t: TierAvailabilityRow): TierDto => ({
  id: t.id,
  code: t.code,
  name: t.name,
  priceCents: t.price_cents,
  currency: 'USD',
  total: t.total_quantity,
  available: t.available,
});
