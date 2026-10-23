# Entity Relationship Diagram (ERD)

This diagram documents the 13 models defined in `prisma/schema.prisma`.

```mermaid
erDiagram
    User ||--o{ Property : hosts
    Property ||--o{ Unit : contains
    Property ||--o{ PropertyImage : has
    Property ||--o{ PropertyAmenity : assigns
    Amenity ||--o{ PropertyAmenity : assigned_to
    Unit ||--o{ AvailabilityBlock : has
    User o|--o{ AvailabilityBlock : creates
    Unit ||--o{ NightlyPrice : prices
    User ||--o{ Quote : requests
    Unit ||--o{ Quote : quoted_for
    User ||--o{ Booking : books
    Unit ||--o{ Booking : reserved_for
    Quote o|--o| Booking : creates
    Booking ||--o{ PaymentAttempt : has
    User ||--o{ IdempotencyRecord : owns
    User o|--o{ AuditEvent : performs

    User {
        String id PK
        String email UK
        String passwordHash
        String fullName
        UserRole role
    }

    Property {
        String id PK
        String hostId FK
        String title
        String city
        String address
        ListingStatus status
    }

    Unit {
        String id PK
        String propertyId FK
        String name
        Int maxGuests
        String currency
        BigInt cleaningFeeMinor
        Boolean isActive
    }

    Amenity {
        String id PK
        String name UK
        String slug UK
    }

    PropertyAmenity {
        String propertyId PK,FK
        String amenityId PK,FK
    }

    PropertyImage {
        String id PK
        String propertyId FK
        String url
        String altText
        Int sortOrder
    }

    AvailabilityBlock {
        String id PK
        String unitId FK
        String createdById FK
        DateTime startDate
        DateTime endDate
    }

    NightlyPrice {
        String id PK
        String unitId FK
        DateTime date
        BigInt priceMinor
    }

    Quote {
        String id PK
        String userId FK
        String unitId FK
        DateTime checkIn
        DateTime checkOut
        BigInt totalPriceMinor
        QuoteStatus status
        DateTime expiresAt
    }

    Booking {
        String id PK
        String guestId FK
        String unitId FK
        String quoteId FK,UK
        BookingStatus status
        DateTime checkIn
        DateTime checkOut
        BigInt totalPriceMinor
        DateTime holdExpiresAt
    }

    PaymentAttempt {
        String id PK
        String bookingId FK
        PaymentAttemptStatus status
        BigInt amountMinor
        String currency
        String providerReference UK
    }

    IdempotencyRecord {
        String id PK
        String userId FK
        String operation
        String key
        String requestHash
        Int responseStatus
    }

    AuditEvent {
        String id PK
        String actorId FK
        String action
        String entityType
        String entityId
        Json metadata
    }
```

## Important Database Constraints

- User email is unique.
- Amenity name and slug are unique.
- PropertyAmenity uses a composite primary key: `propertyId, amenityId`.
- NightlyPrice is unique for each `unitId, date`.
- Booking quote ID is unique when provided.
- Idempotency records are unique for `userId, operation, key`.
- Payment attempts are unique for `bookingId, idempotencyKey`.
- PostgreSQL exclusion constraint `bookings_no_overlap_active` prevents overlapping active reservations for the same unit.
- Money values use `BigInt` and minor currency units.