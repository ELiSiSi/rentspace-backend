![CI](https://github.com/ELiSiSi/rentspace-backend/actions/workflows/ci.yml/badge.svg)

# Rehletna Stay Backend

Property discovery, availability and booking backend: search available stays, quote a price, hold a booking temporarily, take a mock payment, confirm.

Built in November 2026 as the take-home assessment for Rehletna, where I interned as a backend developer.

## Stack

- Node.js 24
- TypeScript
- NestJS 11
- Fastify 5
- PostgreSQL
- Prisma ORM 6
- Redis
- Vitest
- Swagger / OpenAPI
- Docker Compose

## Local Setup

### 1. Configure Environment

Copy the environment example using PowerShell:

```powershell
Copy-Item .env.example .env
```

Configure the required values in `.env` for your local environment.

### 2. Install Dependencies

```powershell
pnpm install
```

### 3. Generate Prisma Client

```powershell
pnpm prisma:generate
```

### 4. Start PostgreSQL and Redis

```powershell
docker compose up -d postgres redis
```

### 5. Apply Migrations and Seed Data

```powershell
pnpm db:migrate
pnpm db:seed
```

### 6. Start the Application

```powershell
pnpm dev
```

## Docker Setup

Build and start the application and its dependencies:

```powershell
docker compose up --build
```

## API Documentation

Swagger UI: [http://localhost:3000/docs](http://localhost:3000/docs)

OpenAPI specification files:

- `docs/openapi.json` — exported from the running Swagger specification.
- `docs/openapi.yaml` — manually maintained API specification.

The JSON and YAML specifications document the same API paths and HTTP methods.

## Host Inventory and Booking Access

- Hosts can create and update units only under properties they own.
- Hosts can create or replace nightly prices using integer minor currency amounts; a request can contain at most 365 dates.
- Property create/update accepts optional `imageUrls` and `amenitySlugs`. Amenity slugs must exist in the seeded amenity catalog.
- Quote, hold, payment, guest booking-list, and cancellation routes require the `GUEST` role. Hosts cannot perform Guest booking operations.
- Administrators can inspect bookings through `GET /admin/bookings`, with an optional status filter.
- `GET /bookings/me` and `GET /admin/bookings` are cursor-paginated:

  ```text
  GET /bookings/me?limit=50
  GET /bookings/me?limit=50&cursor=<nextCursor>
  ```

 The default page size is 50 and the maximum is 100. Responses include `nextCursor`, which is `null` when there are no further results.
- `POST /payments/mock/confirm` accepts `outcome: "SUCCEEDED"` or `outcome: "FAILED"`; omitting `outcome` uses the successful mock result. A failed attempt is recorded atomically, transitions the booking to `PAYMENT_FAILED`, and releases its inventory.

## Health Endpoints

| Method | Endpoint | Purpose |
|---|---|---|
| GET | `/health/live` | Check whether the application is alive |
| GET | `/health/ready` | Check application readiness and dependencies |

## Available Scripts

| Command | Purpose |
|---|---|
| `pnpm dev` | Start the development server |
| `pnpm build` | Build the application |
| `pnpm start:prod` | Start the production build |
| `pnpm test` | Run the automated Vitest suite |
| `pnpm test:watch` | Run tests in watch mode |
| `pnpm test:cov` | Run tests with coverage |
| `pnpm test:integration` | Run integration tests |
| `pnpm test:concurrency` | Run concurrency tests |
| `pnpm typecheck` | Run TypeScript type checking |
| `pnpm prisma:generate` | Generate Prisma Client |
| `pnpm db:migrate` | Apply development migrations |
| `pnpm db:seed` | Create development seed data |

The extended API assessment suite can be run from PowerShell with:

```powershell
./scripts/api-tests/Run-All.ps1 -IncludeMutatingTests -IncludeConcurrency
```

## Security and Booking Integrity

- Never commit `.env`, real credentials, production database access, or customer data.
- `JWT_ACCESS_SECRET` is mandatory for Docker; use a unique, high-entropy value.
- `JWT_ACCESS_TTL` accepts a duration from 60 seconds to 24 hours (for example, `15m`).
- PostgreSQL is the authoritative source for booking integrity. Redis is not the sole guarantee against overlapping bookings.
- Database constraints protect against overlapping active reservations and PostgreSQL `CHECK` constraints protect positive guest/date ranges and non-negative money values.
- The mock payment flow is intended for assessment and testing, not real payment processing.

### Redis-backed Rate Limiting

The application uses a Redis-backed guard with atomic counters and TTLs, so configured limits are shared across API instances rather than kept only in each process's memory. The guard fails closed with HTTP `503` when Redis is unavailable for a protected route; requests exceeding a configured limit receive HTTP `429`.

| Endpoint | Limit |
|---|---|
| `POST /auth/register` | 5 requests per client IP per 60 seconds |
| `POST /auth/login` | 10 requests per email and 30 requests per client IP per 60 seconds |
| `POST /quotes` | 60 requests per client IP per 60 seconds |
| `POST /bookings/holds` | 200 requests per client IP per 60 seconds |
| `POST /payments/mock/confirm` | 50 requests per client IP per 60 seconds |

Client IP detection uses the framework-provided request IP. Configure trusted proxies explicitly when deploying behind a proxy; do not blindly trust an incoming `X-Forwarded-For` header.

## Performance and Load Testing

### Large Dataset

The load-test seed scripts generate:

- `scripts/seed-large-properties.ts`: 100,000 published properties.
- `scripts/seed-large-bookings.ts`: 100,000 units and 100,000 confirmed bookings.

Run these commands from the project root:

```powershell
pnpm exec tsx ./scripts/seed-large-properties.ts
pnpm exec tsx ./scripts/seed-large-bookings.ts
```

These scripts are intended for local performance testing. Run them only against a dedicated local/test database, not a production database.

### Running k6

The load test covers property search and unit availability.

On the tested Windows Docker Desktop setup, use the IPv6 endpoint:

```powershell
New-Item -ItemType Directory -Force .\profiling | Out-Null

$env:BASE_URL = "http://[::1]:3000"

& "C:\Program Files\k6\k6.exe" run `
  --summary-export .\profiling\booking-summary-low-load.json `
  --out json=.\profiling\booking-raw-low-load.json `
  .\load-tests\booking.js
```

The raw k6 output files are generated locally and should not be committed unless specifically required.

### Reduced-Load Results

The recorded reduced-load test used up to 10 virtual users for approximately 50 seconds.

| Metric | Measured Result |
|---|---:|
| HTTP requests | 882 |
| Throughput | 17.47 requests/second |
| HTTP request failures | 0.00% |
| Successful checks | 1323/1323 |
| Property search P95 | 32.86 ms |
| Unit availability P95 | 16.69 ms |
| Overall HTTP duration P95 | 31.70 ms |

These measurements describe one recorded local test and do not guarantee production performance.

### Paginated Booking Retrieval: 100,000 Bookings

The booking list was traversed sequentially using `limit=100` and each `nextCursor` until all 100,000 seeded bookings had been read (1,000 pages). Docker application-container memory was sampled during the traversal.

Generate a short-lived local test token:

```powershell
$env:AUTH_TOKEN = (pnpm exec tsx ./scripts/generate-load-test-token.ts).Trim()
```

Measured results:

| Metric | Measured Result |
|---|---:|
| Bookings returned | 100,000 |
| Pages / page size | 1,000 / 100 |
| Total sequential traversal time | 19.27 seconds |
| Page latency P50 / P95 / maximum | 16.79 / 22.03 / 68.63 ms |
| Total response payload across all pages | 60,066,987 bytes (~60.07 MB) |
| Average / largest page payload | 60,067 / 60,069 bytes |
| Application-container memory samples | 18 |
| Application-container sampled baseline / peak | 133.7 / 292.6 MiB |

The previous unpaginated baseline took 7.44 seconds and returned approximately 60 MB in one response, with 941.2 MiB as the peak sampled application-container memory. The paginated traversal transfers a similar aggregate payload but limits each response to at most 100 bookings. Memory is sampled Docker container memory, not an instrumented Node.js heap profile.

See `profiling/README.md` for the recorded results. The existing `profiling/booking-memory-samples.csv` contains historical samples from the unpaginated baseline, not the paginated traversal above.

## Verification Results

Recorded local verification results (October 24, 2026):

- `pnpm typecheck`: passed (`tsc --noEmit`).
- `pnpm test`: passed, 81 tests across 13 files.
- `pnpm build`: passed (`nest build`).
- API assessment suite with mutating and concurrency tests enabled: 107 passed, 0 failed, 0 skipped.
- Redis rate-limit canary: two API instances shared the Redis counter; the 11th test login attempt returned HTTP `429` after the first 10 attempts returned authentication failures.
- A Docker cold-start and health-readiness check passed in a previous local run; repeat it after rebuilding from the commit being submitted to verify the exact submitted checkout.

**Release verification note:** the 107-test API run targeted `http://[::1]:3001`. Before using it as final evidence for a submission, rebuild/restart that API from the exact commit being submitted and rerun the suite so the tested process cannot be an older image.

## Repository

GitHub: [ELiSiSi/rehletna-stay-backend](https://github.com/ELiSiSi/rehletna-stay-backend)
