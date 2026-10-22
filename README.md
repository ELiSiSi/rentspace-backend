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
