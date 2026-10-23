# Booking State Machine

## Booking Statuses

| Status | Meaning |
|---|---|
| PENDING_HOLD | Temporary booking hold, valid for five minutes. |
| AWAITING_PAYMENT | Booking awaiting payment. |
| CONFIRMED | Booking successfully confirmed after mock payment. |
| EXPIRED | Booking hold expired before confirmation. |
| PAYMENT_FAILED | The mock payment failed; the hold is released and dates become available. |
| CANCELLED | Booking cancelled by its owner. |

## Booking Flow

```mermaid
stateDiagram-v2
    [*] --> PENDING_HOLD : Create booking hold
    PENDING_HOLD --> CONFIRMED : Payment succeeds before expiry
    PENDING_HOLD --> PAYMENT_FAILED : Mock payment returns FAILED
    PENDING_HOLD --> EXPIRED : Hold expires
    PENDING_HOLD --> CANCELLED : Owner cancels hold
    CONFIRMED --> CANCELLED : Owner cancels booking
```

## Quote and Hold Expiry

- Quotes expire after 15 minutes.
- Booking holds expire after five minutes.
- The expiry worker runs every 30 seconds.
- The worker processes expired holds in batches of up to 500.
- A failed mock payment changes the booking to PAYMENT_FAILED and clears
  holdExpiresAt in the same PostgreSQL transaction as the payment attempt,
  audit event, and idempotency response.
- Payment confirmation and payment failure are accepted only while the hold is
  still PENDING_HOLD and unexpired. The unit-level database lock serializes
  these operations with new holds and cancellation.
- The mock endpoint accepts outcome=SUCCEEDED or outcome=FAILED; omitted
  outcome defaults to SUCCEEDED. A simulated payment failure returns HTTP 200
  with paymentStatus=FAILED and booking status PAYMENT_FAILED because the mock
  request itself was processed successfully.

## Concurrency Protection

PostgreSQL enforces the `bookings_no_overlap_active` constraint to prevent overlapping active bookings for the same unit.

## Idempotency

- `POST /bookings/holds` requires an `Idempotency-Key` header.
- `POST /payments/mock/confirm` requires an `Idempotency-Key` header.
- Retrying the same request with the same key and payload returns its persisted
  result without creating a duplicate attempt.
- Reusing a key with a different booking or payment outcome is rejected.
- Expired holds return 409 and are not stored as successful idempotency results.

## Ownership and Cancellation

Guest-only endpoints require the GUEST role. Guests can only view and cancel
their own bookings. Hosts cannot access Guest booking or payment operations.
Administrators can inspect all bookings through the paginated, read-only
`GET /admin/bookings` endpoint.

## State Scope

`AWAITING_PAYMENT` remains a reserved state for an asynchronous payment
workflow; the current mock provider is synchronous and does not transition
through it. There is no external payment callback or real payment gateway.
