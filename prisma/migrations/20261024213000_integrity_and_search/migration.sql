-- Database-level invariants protect data even when it is written outside the HTTP API.
ALTER TABLE "units"
  ADD CONSTRAINT "units_maxGuests_positive" CHECK ("maxGuests" > 0),
  ADD CONSTRAINT "units_cleaningFeeMinor_nonnegative" CHECK ("cleaningFeeMinor" >= 0);

ALTER TABLE "availability_blocks"
  ADD CONSTRAINT "availability_blocks_valid_date_range"
  CHECK ("startDate" < "endDate");

ALTER TABLE "nightly_prices"
  ADD CONSTRAINT "nightly_prices_priceMinor_nonnegative"
  CHECK ("priceMinor" >= 0);

ALTER TABLE "quotes"
  ADD CONSTRAINT "quotes_valid_date_range" CHECK ("checkIn" < "checkOut"),
  ADD CONSTRAINT "quotes_guestCount_positive" CHECK ("guestCount" > 0),
  ADD CONSTRAINT "quotes_money_nonnegative"
  CHECK (
    "nightlyTotalMinor" >= 0
    AND "cleaningFeeMinor" >= 0
    AND "serviceFeeMinor" >= 0
    AND "totalPriceMinor" >= 0
  );

ALTER TABLE "bookings"
  ADD CONSTRAINT "bookings_valid_date_range" CHECK ("checkIn" < "checkOut"),
  ADD CONSTRAINT "bookings_guestCount_positive" CHECK ("guestCount" > 0),
  ADD CONSTRAINT "bookings_money_nonnegative"
  CHECK (
    "nightlyTotalMinor" >= 0
    AND "cleaningFeeMinor" >= 0
    AND "serviceFeeMinor" >= 0
    AND "totalPriceMinor" >= 0
  );

ALTER TABLE "payment_attempts"
  ADD CONSTRAINT "payment_attempts_amountMinor_nonnegative"
  CHECK ("amountMinor" >= 0);

-- ILIKE/contains city searches need a trigram index; the existing B-tree index
-- remains useful for exact and sorted queries.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX "properties_city_trgm_idx"
  ON "properties" USING gin ("city" gin_trgm_ops);
