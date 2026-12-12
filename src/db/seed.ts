import { fileURLToPath } from 'node:url';
import { createPool, withTransaction, type Pool } from './pool.js';

export interface TierSeed {
  code: 'VIP' | 'FRONT_ROW' | 'GA';
  name: string;
  priceCents: number;
  quantity: number;
  sortOrder: number;
}

export const DEFAULT_TIERS: TierSeed[] = [
  { code: 'VIP', name: 'VIP', priceCents: 10_000, quantity: 50, sortOrder: 1 },
  { code: 'FRONT_ROW', name: 'Front Row', priceCents: 5_000, quantity: 100, sortOrder: 2 },
  { code: 'GA', name: 'General Admission', priceCents: 1_000, quantity: 1_000, sortOrder: 3 },
];

export async function seedEvent(
  pool: Pool,
  opts: { name?: string; venue?: string; startsAt?: Date; tiers?: TierSeed[] } = {},
): Promise<string> {
  const tiers = opts.tiers ?? DEFAULT_TIERS;
  return withTransaction(pool, async (client) => {
    const event = await client.query<{ id: string }>(
      `INSERT INTO events (name, venue, starts_at) VALUES ($1, $2, $3) RETURNING id`,
      [
        opts.name ?? 'Summer Sound Festival',
        opts.venue ?? 'Riverside Arena',
        opts.startsAt ?? new Date(Date.now() + 30 * 24 * 3600 * 1000),
      ],
    );
    const eventId = event.rows[0]!.id;

    for (const t of tiers) {
      const tier = await client.query<{ id: string }>(
        `INSERT INTO ticket_tiers (event_id, code, name, price_cents, total_quantity, sort_order)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [eventId, t.code, t.name, t.priceCents, t.quantity, t.sortOrder],
      );
      await client.query(
        `INSERT INTO tickets (event_id, tier_id, seat_label)
         SELECT $1, $2, $3 || '-' || lpad(n::text, 4, '0')
         FROM generate_series(1, $4::int) AS n`,
        [eventId, tier.rows[0]!.id, t.code, t.quantity],
      );
    }
    return eventId;
  });
}

const isMain = process.argv[1] === fileURLToPath(import.meta.url);
if (isMain) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is required');
  const pool = createPool(url, 2);
  seedEvent(pool)
    .then((id) => console.log(`seeded event ${id}`))
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    })
    .finally(() => pool.end());
}
