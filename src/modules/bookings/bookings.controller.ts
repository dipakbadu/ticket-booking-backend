import type { FastifyReply, FastifyRequest } from 'fastify';
import type {
  BookingParams,
  BookingResponse,
  CreateBookingBody,
  CreateBookingHeaders,
  UserHeaders,
} from './bookings.dto.js';
import type { BookingsService } from './bookings.service.js';

export function createBookingsController(service: BookingsService) {
  return {
    async createBooking(
      req: FastifyRequest<{ Body: CreateBookingBody; Headers: CreateBookingHeaders }>,
      reply: FastifyReply,
    ): Promise<BookingResponse> {
      const { booking, replayed } = await service.createBooking({
        userId: req.headers['x-user-id'],
        idempotencyKey: req.headers['idempotency-key'],
        body: req.body,
      });
      reply.status(201).header('Idempotent-Replayed', String(replayed));
      return { booking };
    },

    async getBooking(
      req: FastifyRequest<{ Params: BookingParams; Headers: UserHeaders }>,
    ): Promise<BookingResponse> {
      const booking = await service.getBooking(req.headers['x-user-id'], req.params.bookingId);
      return { booking };
    },
  };
}
