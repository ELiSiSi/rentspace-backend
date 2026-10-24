# Failure and Recovery Notes

## 1. Redis Failure

Redis is used for property-search caching and readiness checks.

If Redis fails during a property search, the service attempts to continue by fetching results from PostgreSQL. Cache read or write failures should not prevent the search from succeeding.

If Redis is unavailable during application startup, NestJS logs a warning and
continues starting. Redis retries the connection with bounded backoff. Search
cache operations fall back to PostgreSQL; `/health/ready` remains HTTP 503
until both PostgreSQL and Redis respond successfully.

This recovery path was verified locally: after Redis was stopped and the app
restarted, `/health/live` returned HTTP 200, `/health/ready` returned HTTP 503
with PostgreSQL `ok` and Redis `down`, and property search still returned HTTP
200. Starting Redis restored `/health/ready` to HTTP 200 without another app
restart.

### Recovery

1. Check Redis:

   ```powershell
   docker compose ps
   docker compose logs redis --tail 100
   docker compose exec redis redis-cli ping
   ```

2. The expected Redis response is PONG.
3. Check the application logs:

   ```powershell
   docker compose logs app --tail 100
   ```

4. Redis reconnects automatically. If needed, restart only the application
   after Redis becomes healthy:

   ```powershell
   docker compose up -d app
   ```

5. Verify readiness:

   ```powershell
   curl.exe -i http://localhost:3000/health/ready
   ```

## 2. PostgreSQL Failure During Payment

PostgreSQL is the source of truth for bookings, payment attempts, and idempotency records.

If a database transaction fails before commit, changes within that transaction are rolled back. A client must not assume payment confirmation succeeded just because it sent the request.

The current payment implementation uses a synchronous mock provider, not a real external payment gateway.

### Recovery

1. Check PostgreSQL:

   ```powershell
   docker compose ps
   docker compose logs postgres --tail 100
   ```

2. Restore database availability.
3. Check application readiness and logs.
4. Before retrying a payment request, verify the booking state when the previous response was unclear.
5. Retry the same logical request with the same Idempotency-Key and payload. Do not automatically switch to a new key after a timeout.

A real payment provider would require reconciliation for cases where the provider succeeds but the application cannot persist its result.

## 3. Booking Hold Expiry Worker

The hold-expiry worker runs every 30 seconds and processes up to 500 expired booking holds per execution.

It selects bookings that are still PENDING_HOLD and whose expiry time has passed. It updates them to EXPIRED and records audit events.

The database remains authoritative for booking state.

### Worker Recovery

If an execution fails, inspect the application logs and database health:

```powershell
docker compose logs app --tail 200
docker compose logs postgres --tail 100
```

After the cause is resolved, subsequent scheduled executions can process holds that remain eligible for expiry.

In Docker Compose, the worker runs as a separate `worker` service. The API has
the expiry worker disabled, so scaling API replicas does not unintentionally
scale the scheduler. The worker cannot execute while its container is stopped.

## 4. Health Checks

- GET /health/live checks whether the application is alive.
- GET /health/ready checks PostgreSQL and Redis readiness.

A running container alone does not prove the application is ready.

## 5. Safe Docker Recovery

Inspect service status and logs first:

```powershell
docker compose ps -a
docker compose logs app --tail 100
docker compose logs postgres --tail 100
docker compose logs redis --tail 100
```

To rebuild and restart the services while preserving their volumes:

```powershell
docker compose up --build -d
```

Warning: Avoid docker compose down -v during routine troubleshooting. The -v option removes Compose-managed volumes and may delete local database data.

## 6. Known Operational Limits

- Search remains available during Redis outages, but readiness is not healthy
  until Redis reconnects.
- If cache invalidation fails, old search results may remain until their TTL expires.
- The mock payment endpoint is not a substitute for production payment-provider reconciliation.
- The booking list is cursor-paginated; clients must follow `nextCursor` to
  retrieve subsequent pages.
- A mock payment failure transitions the booking to PAYMENT_FAILED and
  releases the hold. This is test behavior, not a real provider integration.
- Large-data seeds, load tests, and profiling results must be executed and measured separately; successful application startup does not prove performance under load.
