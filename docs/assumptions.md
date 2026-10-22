# Booking and Pricing Assumptions

## 1. Nightly Pricing

- Each night must have an explicit `NightlyPrice` record.
- Missing prices for any requested night cause quote creation to fail.
- The system does not silently invent or default nightly prices.
- Check-in is inclusive and check-out is exclusive.

## 2. Quote Validity

- Quotes are created on the server.
- A quote expires 15 minutes after creation.
- Prices are stored as integer minor currency units using `BigInt`.
- Monetary values are serialized as strings in API responses to avoid precision loss.

## 3. Service Fee

- `BOOKING_SERVICE_FEE_BPS` configures the service fee in basis points.
- 100 basis points equal 1%.
- The configured value is applied to the nightly total plus the cleaning fee.
- A value of 500 represents a 5% service fee.
- A value of 0 disables the service fee.

## 4. Availability

- Availability blocks prevent quotes for overlapping date ranges.
- Active bookings prevent overlapping quotes for the same unit.
- Expired holds are transitioned to `EXPIRED` before availability is checked.
- PostgreSQL enforces the no-overlap constraint for active bookings.
- The database remains the source of truth for booking conflicts.

## 5. Important Boundary

- Quote creation calculates and snapshots a price.
- Creating a quote does not reserve the unit.
- Booking hold, payment, confirmation, cancellation, and idempotency require their own implementation and tests.
