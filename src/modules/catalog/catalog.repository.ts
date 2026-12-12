import type { Pool } from '../../db/pool.js';

export interface EventRow {
  id: string;
  name: string;
  venue: string;
  starts_at: Date;
}

export interface TierAvailabilityRow {
  id: string;
  code: 'VIP' | 'FRONT_ROW' | 'GA';
  name: string;
  price_cents: number;
  total_quantity: number;
  available: number;
}

export const catalogRepository = {
  async listEvents(pool: Pool): Promise<EventRow[]> {
    const { rows } = await pool.query<EventRow>(
      `SELECT id, name, venue, starts_at FROM events ORDER BY starts_at`,
    );
    return rows;
  },

  async findEvent(pool: Pool, eventId: string): Promise<EventRow | null> {
    const { rows } = await pool.query<EventRow>(
      `SELECT id, name, venue, starts_at FROM events WHERE id = $1`,
      [eventId],
    );
    return rows[0] ?? null;
  },

  async tierAvailability(pool: Pool, eventId: string): Promise<TierAvailabilityRow[]> {
    const { rows } = await pool.query<TierAvailabilityRow>(
      `SELECT t.id, t.code, t.name, t.price_cents, t.total_quantity,
              (SELECT count(*)::int FROM tickets k
                WHERE k.tier_id = t.id AND k.status = 'AVAILABLE') AS available
         FROM ticket_tiers t
        WHERE t.event_id = $1
        ORDER BY t.sort_order`,
      [eventId],
    );
    return rows;
  },
};
