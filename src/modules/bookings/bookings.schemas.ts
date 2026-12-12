import { z } from 'zod';

export const TierCode = z.enum(['VIP', 'FRONT_ROW', 'GA']);

export const BookingStatus = z.enum(['PENDING', 'CONFIRMED', 'FAILED', 'EXPIRED']);

export const BookingItemInput = z.object({
  tierCode: TierCode,
  quantity: z.number().int().min(1).max(10),
});

export const CreateBookingBody = z.object({
  eventId: z.string().uuid(),
  items: z
    .array(BookingItemInput)
    .min(1)
    .max(3)
    .refine((items) => new Set(items.map((i) => i.tierCode)).size === items.length, {
      message: 'tierCode must be unique within a booking',
    }),
  simulatePayment: z.enum(['success', 'fail']).optional(),
});

export const UserHeaders = z.object({
  'x-user-id': z.string().trim().min(1).max(128),
});

export const CreateBookingHeaders = UserHeaders.extend({
  'idempotency-key': z.string().uuid(),
});

export const BookingParams = z.object({ bookingId: z.string().uuid() });

export const BookingItemDto = z.object({
  tierCode: TierCode,
  quantity: z.number().int(),
  unitPriceCents: z.number().int(),
});

export const BookingDto = z.object({
  id: z.string().uuid(),
  eventId: z.string().uuid(),
  status: BookingStatus,
  totalCents: z.number().int(),
  currency: z.literal('USD'),
  items: z.array(BookingItemDto),
  ticketIds: z.array(z.string().uuid()),
  failureReason: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const BookingResponse = z.object({ booking: BookingDto });
