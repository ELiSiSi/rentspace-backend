-- Prevent overlapping active reservations for the same unit.
CREATE EXTENSION IF NOT EXISTS btree_gist;

ALTER TABLE "bookings"
  ADD CONSTRAINT "bookings_no_overlap_active"
  EXCLUDE USING gist (
    "unitId" WITH =,
    daterange("checkIn", "checkOut", '[)') WITH &&
  )
  WHERE (
    "status" IN (
      'PENDING_HOLD',
      'AWAITING_PAYMENT',
      'CONFIRMED'
    )
  );
