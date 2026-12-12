import { createHash } from 'node:crypto';
import { withTransaction, type Pool } from '../../db/pool.js';
import { AppError, notFound } from '../../lib/errors.js';
import {
  toBookingDto,
  type BookingDto,
  type CreateBookingBody,
  type CreateBookingCommand,
  type CreateBookingResult,
} from './bookings.dto.js';
import { bookingsRepository, type BookingRow, type TierRow } from './bookings.repository.js';
import type { ChargeResult, PaymentGateway } from './payment.js';

export const FailureReason = {
  PaymentDeclined: 'PAYMENT_DECLINED',
  HoldExpired: 'HOLD_EXPIRED',
} as const;

export interface BookingsServiceDeps {
  pool: Pool;
  payment: PaymentGateway;
  holdTtlSeconds: number;
}

export interface BookingsService {
  createBooking(command: CreateBookingCommand): Promise<CreateBookingResult>;
  getBooking(userId: string, bookingId: string): Promise<BookingDto>;
}

type HoldOutcome = { kind: 'held'; bookingId: string; totalCents: number; ticketCount: number } | { kind: 'duplicate' };

class HoldLostError extends Error {}

export function hashBookingRequest(body: CreateBookingBody): string {
  const canonical = {
    eventId: body.eventId,
    items: [...body.items]
      .sort((a, b) => a.tierCode.localeCompare(b.tierCode))
      .map((i) => [i.tierCode, i.quantity]),
    simulatePayment: body.simulatePayment ?? 'success',
  };
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

const paymentFailed = (booking: BookingDto) =>
  new AppError('PAYMENT_FAILED', 402, 'Payment was declined; no tickets were reserved', { booking });

const holdExpired = (booking: BookingDto) =>
  new AppError('HOLD_EXPIRED', 409, 'Ticket hold expired before payment completed; any charge was refunded', {
    booking,
  });

export function createBookingsService({ pool, payment, holdTtlSeconds }: BookingsServiceDeps): BookingsService {
  async function loadDto(bookingId: string): Promise<BookingDto> {
    const details = await bookingsRepository.findById(pool, bookingId);
    if (!details) throw notFound('Booking', { bookingId });
    return toBookingDto(details);
  }

  async function resolveTiers(body: CreateBookingBody): Promise<TierRow[]> {
    if (!(await bookingsRepository.eventExists(pool, body.eventId))) {
      throw notFound('Event', { eventId: body.eventId });
    }
    const codes = body.items.map((i) => i.tierCode);
    const tiers = await bookingsRepository.findTiers(pool, body.eventId, codes);
    const missing = codes.filter((c) => !tiers.some((t) => t.code === c));
    if (missing.length > 0) {
      throw notFound('Ticket tier', { eventId: body.eventId, tierCodes: missing });
    }
    return tiers;
  }

  async function holdTickets(
    command: CreateBookingCommand,
    requestHash: string,
    tiers: TierRow[],
  ): Promise<HoldOutcome> {
    const quantityByCode = new Map(command.body.items.map((i) => [i.tierCode, i.quantity]));

    return withTransaction(pool, async (client) => {
      const bookingId = await bookingsRepository.insertPendingBooking(client, {
        userId: command.userId,
        eventId: command.body.eventId,
        idempotencyKey: command.idempotencyKey,
        requestHash,
      });
      if (!bookingId) return { kind: 'duplicate' };

      const shortages: { tierCode: string; requested: number; available: number }[] = [];
      const ticketIds: string[] = [];

      for (const tier of tiers) {
        const quantity = quantityByCode.get(tier.code)!;
        const locked = await bookingsRepository.lockAvailableTickets(client, tier.id, quantity);
        if (locked.length < quantity) {
          shortages.push({ tierCode: tier.code, requested: quantity, available: locked.length });
        }
        ticketIds.push(...locked);
      }

      if (shortages.length > 0) {
        throw new AppError('INSUFFICIENT_INVENTORY', 409, 'Not enough tickets available', { shortages });
      }

      const held = await bookingsRepository.holdTickets(client, bookingId, ticketIds, holdTtlSeconds);
      if (held !== ticketIds.length) {
        throw new Error(`expected to hold ${ticketIds.length} tickets, held ${held}`);
      }

      const totalCents = await bookingsRepository.insertItemsAndTotal(
        client,
        bookingId,
        tiers.map((t) => ({ tierId: t.id, quantity: quantityByCode.get(t.code)!, unitPriceCents: t.price_cents })),
      );

      return { kind: 'held', bookingId, totalCents, ticketCount: ticketIds.length };
    });
  }

  async function charge(bookingId: string, totalCents: number, body: CreateBookingBody): Promise<ChargeResult> {
    try {
      return await payment.charge({ bookingId, amountCents: totalCents, simulate: body.simulatePayment });
    } catch {
      return { ok: false, reason: 'GATEWAY_ERROR' };
    }
  }

  async function confirm(bookingId: string, ticketCount: number, paymentRef: string): Promise<boolean> {
    try {
      await withTransaction(pool, async (client) => {
        const sold = await bookingsRepository.sellHeldTickets(client, bookingId);
        if (sold !== ticketCount) throw new HoldLostError();
        const confirmed = await bookingsRepository.confirmBooking(client, bookingId, paymentRef);
        if (!confirmed) throw new HoldLostError();
      });
      return true;
    } catch (err) {
      if (err instanceof HoldLostError) return false;
      throw err;
    }
  }

  async function release(bookingId: string, reason: string, paymentRef: string | null): Promise<void> {
    await withTransaction(pool, async (client) => {
      await bookingsRepository.releaseHeldTickets(client, bookingId);
      await bookingsRepository.failBooking(client, bookingId, reason, paymentRef);
    });
  }

  async function replay(command: CreateBookingCommand, requestHash: string): Promise<CreateBookingResult> {
    const existing: BookingRow | null = await bookingsRepository.findByIdempotencyKey(
      pool,
      command.userId,
      command.idempotencyKey,
    );
    if (!existing) {
      throw new AppError('BOOKING_IN_PROGRESS', 409, 'A booking with this idempotency key is being processed');
    }
    if (existing.request_hash !== requestHash) {
      throw new AppError(
        'IDEMPOTENCY_KEY_REUSED',
        422,
        'Idempotency-Key was already used with a different request body',
        { bookingId: existing.id },
      );
    }

    const booking = await loadDto(existing.id);
    switch (existing.status) {
      case 'CONFIRMED':
        return { booking, replayed: true };
      case 'PENDING':
        throw new AppError('BOOKING_IN_PROGRESS', 409, 'A booking with this idempotency key is being processed', {
          bookingId: existing.id,
        });
      case 'FAILED':
        throw existing.failure_reason === FailureReason.HoldExpired ? holdExpired(booking) : paymentFailed(booking);
      case 'EXPIRED':
        throw holdExpired(booking);
    }
  }

  return {
    async createBooking(command) {
      const requestHash = hashBookingRequest(command.body);
      const tiers = await resolveTiers(command.body);

      const hold = await holdTickets(command, requestHash, tiers);
      if (hold.kind === 'duplicate') return replay(command, requestHash);

      const result = await charge(hold.bookingId, hold.totalCents, command.body);

      if (!result.ok) {
        await release(hold.bookingId, FailureReason.PaymentDeclined, null);
        throw paymentFailed(await loadDto(hold.bookingId));
      }

      if (await confirm(hold.bookingId, hold.ticketCount, result.ref)) {
        return { booking: await loadDto(hold.bookingId), replayed: false };
      }

      await release(hold.bookingId, FailureReason.HoldExpired, result.ref);
      await payment.refund(result.ref);
      throw holdExpired(await loadDto(hold.bookingId));
    },

    async getBooking(userId, bookingId) {
      const details = await bookingsRepository.findById(pool, bookingId);
      if (!details || details.user_id !== userId) throw notFound('Booking', { bookingId });
      return toBookingDto(details);
    },
  };
}
