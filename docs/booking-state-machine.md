# Booking State Machine

## Booking Statuses

| Status | Meaning |
|---|---|
| PENDING_HOLD | Temporary booking hold, valid for five minutes. |
| AWAITING_PAYMENT | Booking awaiting payment. |
| CONFIRMED | Booking successfully confirmed after mock payment. |
| EXPIRED | Booking hold expired before confirmation. |
| PAYMENT_FAILED | Payment failure status defined in the schema. |
| CANCELLED | Booking cancelled by its owner. |

## Booking Flow

```mermaid
stateDiagram-v2
    [*] --> PENDING_HOLD : Create booking hold
    PENDING_HOLD --> CONFIRMED : Payment succeeds before expiry
    PENDING_HOLD --> EXPIRED : Hold expires
    PENDING_HOLD --> CANCELLED : Owner cancels hold
    CONFIRMED --> CANCELLED : Owner cancels booking
```

## Quote and Hold Expiry

- Quotes expire after 15 minutes.
- Booking holds expire after five minutes.
- The expiry worker runs every 30 seconds.
- The worker processes expired holds in batches of up to 500.

## Concurrency Protection

PostgreSQL enforces the `bookings_no_overlap_active` constraint to prevent overlapping active bookings for the same unit.

## Idempotency

- `POST /bookings/holds` requires an `Idempotency-Key` header.
- `POST /payments/mock/confirm` requires an `Idempotency-Key` header.
- Retrying the same request with the same key should not create a duplicate operation.
- Reusing a key with a different payload must be rejected.

## Ownership and Cancellation

Users can only view and cancel their own bookings through authenticated endpoints.

## Implementation Note

`AWAITING_PAYMENT` and `PAYMENT_FAILED` exist in the database schema. The current API does not expose a separate asynchronous payment callback or a dedicated mock-payment failure endpoint.
