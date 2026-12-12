import type { Pool, PoolClient } from '../../db/pool.js';

export type Db = Pool | PoolClient;

export type TierCode = 'VIP' | 'FRONT_ROW' | 'GA';
export type BookingStatus = 'PENDING' | 'CONFIRMED' | 'FAILED' | 'EXPIRED';

export interface TierRow {
  id: string;
  code: TierCode;
  price_cents: number;
  sort_order: number;
}

export interface BookingRow {
  id: string;
  user_id: string;
  event_id: string;
  status: BookingStatus;
  total_cents: number;
  idempotency_key: string;
  request_hash: string;
  failure_reason: string | null;
  payment_ref: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface BookingItemRow {
  tier_id: string;
  tier_code: TierCode;
  quantity: number;
  unit_price_cents: number;
}

export interface BookingDetails extends BookingRow {
  items: BookingItemRow[];
  ticket_ids: string[];
}

export interface NewBooking {
  userId: string;
  eventId: string;
  idempotencyKey: string;
  requestHash: string;
}

export interface NewBookingItem {
  tierId: string;
  quantity: number;
  unitPriceCents: number;
}

const BOOKING_COLUMNS = `id, user_id, event_id, status, total_cents, idempotency_key, request_hash,
  failure_reason, payment_ref, created_at, updated_at`;

export const bookingsRepository = {
  async insertPendingBooking(db: Db, booking: NewBooking): Promise<string | null> {
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO bookings (user_id, event_id, status, idempotency_key, request_hash)
       VALUES ($1, $2, 'PENDING', $3, $4)
       ON CONFLICT (user_id, idempotency_key) DO NOTHING
       RETURNING id`,
      [booking.userId, booking.eventId, booking.idempotencyKey, booking.requestHash],
    );
    return rows[0]?.id ?? null;
  },

  async findByIdempotencyKey(db: Db, userId: string, idempotencyKey: string): Promise<BookingRow | null> {
    const { rows } = await db.query<BookingRow>(
      `SELECT ${BOOKING_COLUMNS} FROM bookings WHERE user_id = $1 AND idempotency_key = $2`,
      [userId, idempotencyKey],
    );
    return rows[0] ?? null;
  },

  async eventExists(db: Db, eventId: string): Promise<boolean> {
    const { rowCount } = await db.query(`SELECT 1 FROM events WHERE id = $1`, [eventId]);
    return rowCount === 1;
  },

  async findTiers(db: Db, eventId: string, codes: TierCode[]): Promise<TierRow[]> {
    const { rows } = await db.query<TierRow>(
      `SELECT id, code, price_cents, sort_order
         FROM ticket_tiers
        WHERE event_id = $1 AND code = ANY($2::text[])
        ORDER BY sort_order`,
      [eventId, codes],
    );
    return rows;
  },

  async lockAvailableTickets(client: PoolClient, tierId: string, quantity: number): Promise<string[]> {
    const { rows } = await client.query<{ id: string }>(
      `SELECT id
         FROM tickets
        WHERE tier_id = $1 AND status = 'AVAILABLE'
        ORDER BY id
        LIMIT $2
        FOR UPDATE SKIP LOCKED`,
      [tierId, quantity],
    );
    return rows.map((r) => r.id);
  },

  async holdTickets(
    client: PoolClient,
    bookingId: string,
    ticketIds: string[],
    holdTtlSeconds: number,
  ): Promise<number> {
    const { rowCount } = await client.query(
      `UPDATE tickets
          SET status = 'HELD',
              booking_id = $1,
              held_until = now() + make_interval(secs => $3),
              updated_at = now()
        WHERE id = ANY($2::uuid[]) AND status = 'AVAILABLE'`,
      [bookingId, ticketIds, holdTtlSeconds],
    );
    return rowCount ?? 0;
  },

  async insertItemsAndTotal(client: PoolClient, bookingId: string, items: NewBookingItem[]): Promise<number> {
    await client.query(
      `INSERT INTO booking_items (booking_id, tier_id, quantity, unit_price_cents)
       SELECT $1, tier_id, quantity, unit_price_cents
         FROM unnest($2::uuid[], $3::int[], $4::int[]) AS i(tier_id, quantity, unit_price_cents)`,
      [
        bookingId,
        items.map((i) => i.tierId),
        items.map((i) => i.quantity),
        items.map((i) => i.unitPriceCents),
      ],
    );
    const { rows } = await client.query<{ total_cents: number }>(
      `UPDATE bookings
          SET total_cents = (SELECT coalesce(sum(quantity * unit_price_cents), 0)::int
                               FROM booking_items WHERE booking_id = $1),
              updated_at = now()
        WHERE id = $1
        RETURNING total_cents`,
      [bookingId],
    );
    return rows[0]!.total_cents;
  },

  async sellHeldTickets(client: PoolClient, bookingId: string): Promise<number> {
    const { rowCount } = await client.query(
      `UPDATE tickets
          SET status = 'SOLD', held_until = NULL, updated_at = now()
        WHERE booking_id = $1 AND status = 'HELD' AND held_until > now()`,
      [bookingId],
    );
    return rowCount ?? 0;
  },

  async releaseHeldTickets(client: PoolClient, bookingId: string): Promise<number> {
    const { rowCount } = await client.query(
      `UPDATE tickets
          SET status = 'AVAILABLE', booking_id = NULL, held_until = NULL, updated_at = now()
        WHERE booking_id = $1 AND status = 'HELD'`,
      [bookingId],
    );
    return rowCount ?? 0;
  },

  async confirmBooking(client: PoolClient, bookingId: string, paymentRef: string): Promise<boolean> {
    const { rowCount } = await client.query(
      `UPDATE bookings
          SET status = 'CONFIRMED', payment_ref = $2, updated_at = now()
        WHERE id = $1 AND status = 'PENDING'`,
      [bookingId, paymentRef],
    );
    return rowCount === 1;
  },

  async failBooking(
    db: Db,
    bookingId: string,
    reason: string,
    paymentRef: string | null = null,
  ): Promise<boolean> {
    const { rowCount } = await db.query(
      `UPDATE bookings
          SET status = 'FAILED', failure_reason = $2, payment_ref = coalesce($3, payment_ref), updated_at = now()
        WHERE id = $1 AND status = 'PENDING'`,
      [bookingId, reason, paymentRef],
    );
    return rowCount === 1;
  },

  async expireHolds(db: Db): Promise<{ releasedTickets: number; expiredBookings: number }> {
    const { rows } = await db.query<{ released_tickets: number; expired_bookings: number }>(
      `WITH stale AS (
         SELECT id, booking_id
           FROM tickets
          WHERE status = 'HELD' AND held_until <= now()
          FOR UPDATE SKIP LOCKED
       ),
       released AS (
         UPDATE tickets t
            SET status = 'AVAILABLE', booking_id = NULL, held_until = NULL, updated_at = now()
           FROM stale s
          WHERE t.id = s.id AND t.status = 'HELD'
         RETURNING s.booking_id
       ),
       expired AS (
         UPDATE bookings
            SET status = 'EXPIRED', failure_reason = 'HOLD_EXPIRED', updated_at = now()
          WHERE status = 'PENDING' AND id IN (SELECT booking_id FROM released)
         RETURNING id
       )
       SELECT (SELECT count(*)::int FROM released) AS released_tickets,
              (SELECT count(*)::int FROM expired) AS expired_bookings`,
    );
    return {
      releasedTickets: rows[0]!.released_tickets,
      expiredBookings: rows[0]!.expired_bookings,
    };
  },

  async findById(db: Db, bookingId: string): Promise<BookingDetails | null> {
    const { rows } = await db.query<BookingDetails>(
      `SELECT ${BOOKING_COLUMNS.split(',').map((c) => `b.${c.trim()}`).join(', ')},
              coalesce((SELECT json_agg(json_build_object(
                                 'tier_id', i.tier_id,
                                 'tier_code', t.code,
                                 'quantity', i.quantity,
                                 'unit_price_cents', i.unit_price_cents)
                               ORDER BY t.sort_order)
                          FROM booking_items i
                          JOIN ticket_tiers t ON t.id = i.tier_id
                         WHERE i.booking_id = b.id), '[]'::json) AS items,
              coalesce((SELECT array_agg(k.id ORDER BY k.seat_label)
                          FROM tickets k
                         WHERE k.booking_id = b.id), '{}'::uuid[]) AS ticket_ids
         FROM bookings b
        WHERE b.id = $1`,
      [bookingId],
    );
    return rows[0] ?? null;
  },
};
