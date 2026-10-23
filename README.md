# Rehletna Stay Backend

Backend assessment project for property discovery, availability,
price quotation, temporary holds, mock payments, and booking confirmation.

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

## Local setup

Copy the environment example:

PowerShell:
Copy-Item .env.example .env

Install dependencies:

pnpm install

Generate Prisma Client:

pnpm prisma:generate

Start PostgreSQL and Redis:

docker compose up -d postgres redis

Apply development migrations:

pnpm db:migrate

Create development seed data:

pnpm db:seed

Start the application:

pnpm dev

## Docker setup

Build and start the application with its dependencies:

docker compose up --build

## API documentation

Swagger UI:
http://localhost:3000/docs

## Health endpoints

GET /health/live
GET /health/ready

## Scripts

- `pnpm dev`
- `pnpm build`
- `pnpm start:prod`
- `pnpm test`
- `pnpm test:watch`
- `pnpm test:cov`
- `pnpm test:integration`
- `pnpm test:concurrency`
- `pnpm prisma:generate`
- `pnpm db:migrate`
- `pnpm db:seed`

## Security

Never commit `.env`, real credentials, production database access,
or customer data.

PostgreSQL is the authoritative source for booking integrity.
Redis must never be the sole guarantee against overlapping bookings.

## Performance & Load Testing

### Large Dataset

The load-test seed scripts generate:

- `scripts/seed-large-properties.ts`: 100,000 published properties.
- `scripts/seed-large-bookings.ts`: 100,000 units and 100,000 confirmed bookings.

Run from the project root:

    pnpm exec tsx ./scripts/seed-large-properties.ts
    pnpm exec tsx ./scripts/seed-large-bookings.ts

### Running k6

The load test covers property search and unit availability.

On this Windows Docker Desktop setup, use the IPv6 endpoint:

    New-Item -ItemType Directory -Force .\profiling | Out-Null

    & "C:\Program Files\k6\k6.exe" run `
      --summary-export .\profiling\booking-summary-low-load.json `
      --out json=.\profiling\booking-raw-low-load.json `
      .\load-tests\booking.js

### Measured Results

The successful reduced-load run used up to 10 virtual users for approximately 50 seconds.

| Metric | Measured Result |
|---|---:|
| HTTP requests | 882 |
| Throughput | 17.47 requests/second |
| HTTP request failures | 0.00% |
| Successful checks | 1323/1323 |
| Property search p95 | 32.86 ms |
| Unit availability p95 | 16.69 ms |
| Overall HTTP duration p95 | 31.70 ms |

These measurements describe the recorded reduced-load test and do not guarantee production performance.

See `profiling/README.md` for details and result files.

### Memory Profiling

Memory usage under a request returning 100,000 bookings has not yet been measured. The optional `/bookings/me` test requires a valid token for the seeded guest.

Idle container memory readings are not a substitute for memory profiling under load.
