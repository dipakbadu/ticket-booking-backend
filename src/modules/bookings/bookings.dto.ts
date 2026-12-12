import type { z } from 'zod';
import type { BookingDetails } from './bookings.repository.js';
import type {
  BookingDto as BookingDtoSchema,
  BookingParams as BookingParamsSchema,
  BookingResponse as BookingResponseSchema,
  CreateBookingBody as CreateBookingBodySchema,
  CreateBookingHeaders as CreateBookingHeadersSchema,
  UserHeaders as UserHeadersSchema,
} from './bookings.schemas.js';

export type CreateBookingBody = z.infer<typeof CreateBookingBodySchema>;
export type CreateBookingHeaders = z.infer<typeof CreateBookingHeadersSchema>;
export type UserHeaders = z.infer<typeof UserHeadersSchema>;
export type BookingParams = z.infer<typeof BookingParamsSchema>;
export type BookingDto = z.infer<typeof BookingDtoSchema>;
export type BookingResponse = z.infer<typeof BookingResponseSchema>;

export interface CreateBookingCommand {
  userId: string;
  idempotencyKey: string;
  body: CreateBookingBody;
}

export interface CreateBookingResult {
  booking: BookingDto;
  replayed: boolean;
}

export const toBookingDto = (b: BookingDetails): BookingDto => ({
  id: b.id,
  eventId: b.event_id,
  status: b.status,
  totalCents: b.total_cents,
  currency: 'USD',
  items: b.items.map((i) => ({
    tierCode: i.tier_code,
    quantity: i.quantity,
    unitPriceCents: i.unit_price_cents,
  })),
  ticketIds: b.ticket_ids,
  failureReason: b.failure_reason,
  createdAt: b.created_at.toISOString(),
  updatedAt: b.updated_at.toISOString(),
});
