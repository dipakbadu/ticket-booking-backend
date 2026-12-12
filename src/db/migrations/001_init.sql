CREATE TABLE events (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  venue       text NOT NULL,
  starts_at   timestamptz NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE ticket_tiers (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id        uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  code            text NOT NULL CHECK (code IN ('VIP', 'FRONT_ROW', 'GA')),
  name            text NOT NULL,
  price_cents     integer NOT NULL CHECK (price_cents > 0),
  total_quantity  integer NOT NULL CHECK (total_quantity >= 0),
  sort_order      smallint NOT NULL,
  UNIQUE (event_id, code)
);

CREATE TABLE bookings (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          text NOT NULL,
  event_id         uuid NOT NULL REFERENCES events(id),
  status           text NOT NULL CHECK (status IN ('PENDING', 'CONFIRMED', 'FAILED', 'EXPIRED')),
  total_cents      integer NOT NULL DEFAULT 0 CHECK (total_cents >= 0),
  idempotency_key  text NOT NULL,
  request_hash     text NOT NULL,
  failure_reason   text,
  payment_ref      text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, idempotency_key)
);

CREATE TABLE booking_items (
  booking_id        uuid NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  tier_id           uuid NOT NULL REFERENCES ticket_tiers(id),
  quantity          integer NOT NULL CHECK (quantity > 0),
  unit_price_cents  integer NOT NULL CHECK (unit_price_cents > 0),
  PRIMARY KEY (booking_id, tier_id)
);

CREATE TABLE tickets (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id    uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  tier_id     uuid NOT NULL REFERENCES ticket_tiers(id) ON DELETE CASCADE,
  seat_label  text NOT NULL,
  status      text NOT NULL DEFAULT 'AVAILABLE' CHECK (status IN ('AVAILABLE', 'HELD', 'SOLD')),
  booking_id  uuid REFERENCES bookings(id),
  held_until  timestamptz,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ticket_owner_matches_status CHECK ((status = 'AVAILABLE') = (booking_id IS NULL)),
  CONSTRAINT ticket_hold_expiry_only_when_held CHECK ((status = 'HELD') = (held_until IS NOT NULL)),
  UNIQUE (tier_id, seat_label)
);

CREATE INDEX tickets_available_by_tier ON tickets (tier_id) WHERE status = 'AVAILABLE';
CREATE INDEX tickets_by_booking ON tickets (booking_id) WHERE booking_id IS NOT NULL;
CREATE INDEX tickets_held_until ON tickets (held_until) WHERE status = 'HELD';
