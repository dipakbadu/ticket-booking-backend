import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { Pool } from '../../db/pool.js';
import { createBookingsController } from './bookings.controller.js';
import {
  BookingParams,
  BookingResponse,
  CreateBookingBody,
  CreateBookingHeaders,
  UserHeaders,
} from './bookings.schemas.js';
import { createBookingsService } from './bookings.service.js';
import type { PaymentGateway } from './payment.js';

export interface BookingsRoutesOptions {
  pool: Pool;
  payment: PaymentGateway;
  holdTtlSeconds: number;
}

export const bookingsRoutes: FastifyPluginAsync<BookingsRoutesOptions> = async (fastify, options) => {
  const app = fastify.withTypeProvider<ZodTypeProvider>();
  const controller = createBookingsController(createBookingsService(options));

  app.post(
    '/bookings',
    { schema: { headers: CreateBookingHeaders, body: CreateBookingBody, response: { 201: BookingResponse } } },
    controller.createBooking,
  );

  app.get(
    '/bookings/:bookingId',
    { schema: { headers: UserHeaders, params: BookingParams, response: { 200: BookingResponse } } },
    controller.getBooking,
  );
};
