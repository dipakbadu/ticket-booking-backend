import { z } from 'zod';

export const EventDto = z.object({
  id: z.string().uuid(),
  name: z.string(),
  venue: z.string(),
  startsAt: z.string(),
});

export const TierDto = z.object({
  id: z.string().uuid(),
  code: z.enum(['VIP', 'FRONT_ROW', 'GA']),
  name: z.string(),
  priceCents: z.number().int(),
  currency: z.literal('USD'),
  total: z.number().int(),
  available: z.number().int(),
});

export const EventParams = z.object({ eventId: z.string().uuid() });

export const ListEventsResponse = z.object({ events: z.array(EventDto) });

export const EventTiersResponse = z.object({ event: EventDto, tiers: z.array(TierDto) });
