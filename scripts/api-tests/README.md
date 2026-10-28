# Rehletna Stay API Tests (PowerShell)

This folder contains modular PowerShell smoke/integration tests for the **Rehletna Stay Backend**. It is based on the API routes in this repository (for example, `/auth/login`, `/properties`, `/quotes`, `/bookings/holds`). These routes are **not** prefixed with `/api/v1` in the current OpenAPI contract.

## Files

- `Config.ps1` — set the target URL in one place.
- `_helpers.ps1` — shared HTTP client, assertions, temporary accounts, date helpers, and summary.
- `01-auth.ps1` — auth validation, registration, duplicate registration, login, wrong password, and `/users/me`.
- `02-properties.ps1` — property search, city filter, pagination, details, and not-found cases.
- `03-host-inventory.ps1` — availability reads; optional host property/unit creation, unit updates, nightly prices, blocks, and invalid payloads.
- `04-bookings.ps1` — quote validation, idempotent holds, mock payment success/failure, booking list, cross-user isolation, and cancellation.
- `05-authorization.ps1` — unauthenticated requests and Guest/Host/Admin role boundaries.
- `06-health.ps1` — `/health/live` and `/health/ready`.
- `07-openapi.ps1` — confirms the published Swagger JSON contains the 21 documented API paths.
- `08-concurrency.ps1` — optional concurrent booking-hold race test.
- `Run-All.ps1` — runs all modules in one process so tokens and IDs can be shared between tests.

## 1. Set the server URL

Edit `Config.ps1` and change this single line:

```powershell
BaseUrl = 'http://localhost:3000'
```

Examples:

```powershell
BaseUrl = 'http://localhost:3000'
# or
BaseUrl = 'https://your-deployment.vercel.app'
```

Use the origin/base URL only (no `/docs` and no endpoint path). The server must expose the same routes as the repository OpenAPI contract.

## 2. Safe default run

Run from the repository root in Windows PowerShell 5.1+ or PowerShell 7+:

```powershell
.\scripts\api-tests\Run-All.ps1
```

The default run checks health, public property read APIs, invalid auth payloads/credentials, auth guards, and OpenAPI. Tests that create users/properties/bookings are skipped.

Run an individual module like the examples in the project requirements:

```powershell
.\scripts\api-tests\01-auth.ps1
.\scripts\api-tests\02-properties.ps1
.\scripts\api-tests\06-health.ps1
```

## 3. Mutating tests (creates persistent test data)

Only run these against a disposable local/test/staging database. They can create guest accounts, properties, units, quotes, holds, payment attempts, blocks and bookings. The API currently has no cleanup endpoint for every test record.

For host inventory tests, set the host credentials that correspond to the seeded host. They can be provided via `API_TEST_HOST_EMAIL` / `API_TEST_HOST_PASSWORD`, or `SEED_HOST_EMAIL` / `SEED_HOST_PASSWORD` in the current PowerShell process:

```powershell
$env:API_TEST_HOST_EMAIL = 'your-seeded-host@example.test'
$env:API_TEST_HOST_PASSWORD = 'your-seeded-host-password'
```

If the app seed is already configured, use the exact same values as `SEED_HOST_EMAIL` and `SEED_HOST_PASSWORD`; PowerShell does not automatically import variables from `.env`.

Then run:

```powershell
.\scripts\api-tests\Run-All.ps1 -IncludeMutatingTests
```

For optional Admin checks, set `API_TEST_ADMIN_EMAIL` and `API_TEST_ADMIN_PASSWORD` to an existing Admin account. Admin is not created by the standard seed script, so those tests are skipped when credentials are absent.

Before mutating tests run against a non-local URL, the script asks you to type the exact target hostname. This is a guardrail, not proof that the target is disposable.

## 4. Concurrency test

The concurrency test creates two quotes for the same unit/dates, sends hold requests at nearly the same time, and expects only one booking hold to win. It then attempts a mock failed payment for the winning hold to release the dates. It changes database state; use only on an isolated test database.

```powershell
.\scripts\api-tests\Run-All.ps1 -IncludeMutatingTests -IncludeConcurrency
```

## 5. Result codes

- `PASS` — expected response/condition observed.
- `FAIL` — actual result differs from expectation; inspect the returned status and body printed in the message.
- `SKIP` — test intentionally skipped because a fixture, credential or mutating-test switch is missing.

The script exits with code `0` if all executed tests pass, `1` if any test fails, and `2` when tests are cancelled or the switches are used incorrectly.

## Important limits

This is a reusable API-level smoke/integration suite, not a formal proof of every code branch or every production condition. Tests depending on seeded data require the configured seeded property/unit to exist and be publicly bookable. Check all `FAIL` results and the target data before treating a run as successful. The tests have been assembled from the repository routes and schemas, but have **not** been executed against your running server from this environment.

## Concurrency stress-test notes

- The same-unit 100-request test creates quotes through `POST /quotes`. This endpoint is limited to 60 requests per minute, so the test deliberately waits 61 seconds before quote preparation and pauses again when quote preparation reaches its pacing threshold.
- The separate 100-different-units test creates unique fixtures in the dedicated `rehletna_stay_test` database, then sends all 100 `POST /bookings/holds` requests through HTTP using distinct idempotency keys.
- The different-units test expects 100 HTTP 201 responses and zero HTTP 409 conflicts, followed by a PostgreSQL check for 100 active bookings across 100 distinct units.
- The different-units test waits 61 seconds before sending its hold requests to avoid overlapping the preceding hold-rate-limit window.
- Fixtures use a unique run identifier. Cleanup removes only rows created for that run. If requests remain in flight after timeout, cleanup is skipped to avoid deleting data while requests may still be processing.
- Before running mutating tests, verify that the running API process itself uses `rehletna_stay_test`. Setting `DATABASE_URL` in the test PowerShell session does not change or verify the API process configuration.
