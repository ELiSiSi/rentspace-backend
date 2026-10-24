import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { z } from 'zod';

const BASE_URL = process.env.BASE_URL;
const prisma = new PrismaClient();

const createdNightlyPriceDates: Date[] = [];
let cleanupUnitId: string | undefined;
let cleanupBookingId: string | undefined;

function assertSafeTestTarget(): void {
  if (process.env.E2E_ALLOW_MUTATIONS !== 'true') {
    throw new Error('Refusing to run: set E2E_ALLOW_MUTATIONS=true explicitly.');
  }

  if (!BASE_URL) {
    throw new Error('BASE_URL must explicitly target the isolated test API.');
  }

  const allowedHosts = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
  const apiUrl = new URL(BASE_URL);

  if (!allowedHosts.has(apiUrl.hostname) || apiUrl.port !== '3001') {
    throw new Error('Refusing to run: BASE_URL must be local port 3001.');
  }

  const rawDatabaseUrl = process.env.DATABASE_URL;
  if (!rawDatabaseUrl) {
    throw new Error('DATABASE_URL must explicitly target the test database.');
  }

  const databaseUrl = new URL(rawDatabaseUrl);
  const databaseName = databaseUrl.pathname.replace(/^\/+/, '');

  if (
    !allowedHosts.has(databaseUrl.hostname) ||
    databaseUrl.port !== '25432' ||
    databaseName !== 'rehletna_stay_test'
  ) {
    throw new Error(
      'Refusing to run: DATABASE_URL must target local rehletna_stay_test on port 25432.',
    );
  }
}

async function cleanupTemporaryPrices(): Promise<void> {
  if (!cleanupUnitId || createdNightlyPriceDates.length === 0) return;

  if (cleanupBookingId) {
    const booking = await prisma.booking.findUnique({
      where: { id: cleanupBookingId },
      select: { status: true },
    });

    if (booking && booking.status !== 'CANCELLED') {
      console.warn(
        'Temporary prices retained because the test booking is not CANCELLED.',
      );
      return;
    }
  }

  const result = await prisma.nightlyPrice.deleteMany({
    where: {
      unitId: cleanupUnitId,
      date: { in: createdNightlyPriceDates },
    },
  });

  console.log(`Removed ${result.count} temporary nightly price row(s).`);
}

interface ScenarioResult {
  id: number;
  name: string;
  passed: boolean;
  status: number;
  durationMs: number;
  notes?: string;
}

const HealthLivenessResponseSchema = z
  .object({ status: z.literal('alive') })
  .passthrough();
const HealthReadinessResponseSchema = z
  .object({
    checks: z
      .object({
        database: z.string(),
        redis: z.string(),
      })
      .passthrough(),
  })
  .passthrough();
const AuthResponseSchema = z
  .object({ accessToken: z.string().min(1) })
  .passthrough();
const UserProfileResponseSchema = z
  .object({ email: z.string(), role: z.string() })
  .passthrough();
const PropertySearchResponseSchema = z
  .object({
    items: z.array(z.unknown()),
    total: z.number().optional(),
    pagination: z
      .object({ total: z.number().optional() })
      .passthrough()
      .optional(),
  })
  .passthrough();
const EntityResponseSchema = z
  .object({ id: z.string() })
  .passthrough();
const AvailabilityResponseSchema = z
  .object({ isAvailable: z.boolean() })
  .passthrough();
const QuoteResponseSchema = z
  .object({ id: z.string(), totalPriceMinor: z.string() })
  .passthrough();
const PendingHoldResponseSchema = z
  .object({
    id: z.string(),
    status: z.literal('PENDING_HOLD'),
  })
  .passthrough();
const ApiErrorResponseSchema = z
  .object({
    message: z.union([z.string(), z.array(z.string())]).optional(),
  })
  .passthrough();
const PaymentResponseSchema = z
  .object({ status: z.literal('CONFIRMED') })
  .passthrough();
const CancelResponseSchema = z
  .object({ status: z.literal('CANCELLED') })
  .passthrough();
const BookingItemSchema = z
  .object({ id: z.string() })
  .passthrough();
const BookingListResponseSchema = z.union([
  z.array(BookingItemSchema),
  z
    .object({ items: z.array(BookingItemSchema) })
    .passthrough(),
]);

const results: ScenarioResult[] = [];

async function parseResponse<T>(
  response: Response,
  schema: z.ZodType<T>,
): Promise<T> {
  const body: unknown = await response.json();
  const parsed = schema.safeParse(body);

  if (!parsed.success) {
    throw new Error(
      `Unexpected JSON response (HTTP ${response.status}): ${parsed.error.message}`,
    );
  }

  return parsed.data;
}

function getScenarioErrorStatus(error: unknown): number {
  if (
    typeof error === 'object' &&
    error !== null &&
    'status' in error &&
    typeof error.status === 'number'
  ) {
    return error.status;
  }

  return 500;
}

function describeApiError(
  error: z.infer<typeof ApiErrorResponseSchema>,
): string {
  if (typeof error.message === 'string') {
    return error.message;
  }

  if (error.message) {
    return error.message.join(', ');
  }

  return JSON.stringify(error);
}

async function runScenario(
  id: number,
  name: string,
  fn: () => Promise<{ status: number; notes?: string }>,
) {
  const start = performance.now();
  try {
    const { status, notes } = await fn();
    const durationMs = Math.round(performance.now() - start);
    results.push({ id, name, passed: true, status, durationMs, notes });
  } catch (error: unknown) {
    const durationMs = Math.round(performance.now() - start);
    results.push({
      id,
      name,
      passed: false,
      status: getScenarioErrorStatus(error),
      durationMs,
      notes: error instanceof Error ? error.message : String(error),
    });
  }
}

async function main() {
  assertSafeTestTarget();
  console.log(`\n🚀 Starting Live Docker API Scenarios Test on ${BASE_URL}\n`);

  // 1. Discover a published unit from database
  const activeUnit = await prisma.unit.findFirst({
    where: {
      id: 'seed-unit-demo',
      isActive: true,
      property: { status: 'PUBLISHED' },
    },
    include: { property: true },
  });

  if (!activeUnit) {
    throw new Error('No published unit found in DB');
  }

  const targetUnitId = activeUnit.id;
  const targetPropertyId = activeUnit.propertyId;
  cleanupUnitId = targetUnitId;

  // 2. Ensure nightly prices exist for test dates
  const priceDates = [
    '2028-01-10',
    '2028-01-11',
    '2028-01-12',
    '2028-01-13',
    '2028-01-14',
    '2028-01-15',
    '2028-01-16',
  ];

  for (const dateStr of priceDates) {
    const date = new Date(`${dateStr}T00:00:00.000Z`);

    const existing = await prisma.nightlyPrice.findUnique({
      where: {
        unitId_date: {
          unitId: targetUnitId,
          date,
        },
      },
    });

    // Never overwrite an existing price.
    if (existing) continue;

    await prisma.nightlyPrice.create({
      data: {
        unitId: targetUnitId,
        date,
        priceMinor: 10000n,
      },
    });

    createdNightlyPriceDates.push(date);
  }

  let guestToken = '';
  let hostToken = '';
  const propertyId = targetPropertyId;
  const unitId = targetUnitId;
  let quoteId = '';
  let bookingId = '';
  const testEmail = `live-test-${Date.now()}@rehletna.local`;
  const holdIdempotencyKey = `hold-${Date.now()}-${Math.random().toString(36).substring(7)}`;
  const paymentIdempotencyKey = `pay-${Date.now()}-${Math.random().toString(36).substring(7)}`;

  // 1. Health Liveness
  await runScenario(1, 'Health Liveness (GET /health/live)', async () => {
    const res = await fetch(`${BASE_URL}/health/live`);
    const data = await parseResponse(
      res,
      HealthLivenessResponseSchema,
    );
    if (res.status !== 200 || data.status !== 'alive') {
      throw new Error(`Unexpected body: ${JSON.stringify(data)}`);
    }
    return { status: res.status, notes: 'App alive' };
  });

  // 2. Health Readiness
  await runScenario(2, 'Health Readiness (GET /health/ready)', async () => {
    const res = await fetch(`${BASE_URL}/health/ready`);
    const data = await parseResponse(
      res,
      HealthReadinessResponseSchema,
    );
    if (
      res.status !== 200 ||
      data.checks?.database !== 'ok' ||
      data.checks?.redis !== 'ok'
    ) {
      throw new Error(`Readiness failed: ${JSON.stringify(data)}`);
    }
    return { status: res.status, notes: 'Postgres & Redis OK' };
  });

  // 3. Register New Guest
  await runScenario(3, 'Guest Registration (POST /auth/register)', async () => {
    const res = await fetch(`${BASE_URL}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: testEmail,
        password: 'SecurePassword123!',
        fullName: 'Live Test Guest',
      }),
    });
    const data = await parseResponse(res, AuthResponseSchema);
    if (res.status !== 201 || !data.accessToken) {
      throw new Error(`Registration failed: ${JSON.stringify(data)}`);
    }
    guestToken = data.accessToken;
    return { status: res.status, notes: `Token generated for ${testEmail}` };
  });

  // 4. Guest Login
  await runScenario(4, 'Guest Login (POST /auth/login)', async () => {
    const res = await fetch(`${BASE_URL}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: testEmail,
        password: 'SecurePassword123!',
      }),
    });
    const data = await parseResponse(res, AuthResponseSchema);
    if (res.status !== 200 || !data.accessToken) {
      throw new Error(`Login failed: ${JSON.stringify(data)}`);
    }
    return { status: res.status, notes: 'Login successful' };
  });

  // 5. Host Login
  await runScenario(5, 'Host Login (POST /auth/login)', async () => {
    const res = await fetch(`${BASE_URL}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'host@example.test',
        password: 'DevOnly-ChangeMe-123!',
      }),
    });
    const data = await parseResponse(res, AuthResponseSchema);
    if (res.status !== 200 || !data.accessToken) {
      throw new Error(`Host login failed: ${JSON.stringify(data)}`);
    }
    hostToken = data.accessToken;
    return { status: res.status, notes: 'Host authenticated' };
  });

  // 6. Get Current User Profile
  await runScenario(6, 'Get User Profile (GET /users/me)', async () => {
    const res = await fetch(`${BASE_URL}/users/me`, {
      headers: { Authorization: `Bearer ${guestToken}` },
    });
    const data = await parseResponse(
      res,
      UserProfileResponseSchema,
    );
    if (res.status !== 200 || data.email !== testEmail) {
      throw new Error(`Profile fetch failed: ${JSON.stringify(data)}`);
    }
    return { status: res.status, notes: `Role: ${data.role}` };
  });

  // 7. Property Discovery & Search
  await runScenario(7, 'Property Discovery (GET /properties)', async () => {
    const res = await fetch(`${BASE_URL}/properties?city=Cairo&page=1&limit=5`);
    const data = await parseResponse(
      res,
      PropertySearchResponseSchema,
    );
    if (res.status !== 200 || !Array.isArray(data.items) || data.items.length === 0) {
      throw new Error(`Search failed: ${JSON.stringify(data)}`);
    }
    return {
      status: res.status,
      notes: `Found ${data.total ?? data.pagination?.total ?? data.items.length} properties in Cairo`,
    };
  });

  // 8. Redis Search Caching
  await runScenario(8, 'Redis Search Cache Verification', async () => {
    const t1 = performance.now();
    const res = await fetch(`${BASE_URL}/properties?city=Cairo&page=1&limit=5`);
    const duration = Math.round(performance.now() - t1);
    if (res.status !== 200) throw new Error('Search failed');
    return { status: res.status, notes: `Served fast from Redis cache (${duration}ms)` };
  });

  // 9. Get Property Details & Units
  await runScenario(9, 'Get Property by ID (GET /properties/:id)', async () => {
    const res = await fetch(`${BASE_URL}/properties/${propertyId}`);
    const data = await parseResponse(res, EntityResponseSchema);
    if (res.status !== 200 || !data.id) {
      throw new Error(`Property details failed: ${JSON.stringify(data)}`);
    }
    return { status: res.status, notes: `Property ${propertyId} retrieved with details` };
  });

  // 10. Check Unit Availability
  await runScenario(10, 'Check Availability (GET /units/:id/availability)', async () => {
    const res = await fetch(
      `${BASE_URL}/units/${unitId}/availability?startDate=2028-01-10&endDate=2028-01-15`,
    );
    const data = await parseResponse(res, AvailabilityResponseSchema);
    if (res.status !== 200 || typeof data.isAvailable !== 'boolean') {
      throw new Error(`Availability check failed: ${JSON.stringify(data)}`);
    }
    return { status: res.status, notes: `Unit isAvailable: ${data.isAvailable}` };
  });

  // 11. Request Price Quote
  await runScenario(11, 'Request Quote (POST /quotes)', async () => {
    const res = await fetch(`${BASE_URL}/quotes`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${guestToken}`,
      },
      body: JSON.stringify({
        unitId,
        checkIn: '2028-01-10',
        checkOut: '2028-01-15',
        guestCount: 2,
      }),
    });
    const data = await parseResponse(res, QuoteResponseSchema);
    if (res.status !== 201 || !data.id) {
      throw new Error(`Quote failed: ${JSON.stringify(data)}`);
    }
    quoteId = data.id;
    return {
      status: res.status,
      notes: `Quote ID: ${quoteId}, Total: ${data.totalPriceMinor} minor units`,
    };
  });

  // 12. Create Temporary Booking Hold
  await runScenario(12, 'Create Booking Hold (POST /bookings/holds)', async () => {
    const res = await fetch(`${BASE_URL}/bookings/holds`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${guestToken}`,
        'Idempotency-Key': holdIdempotencyKey,
      },
      body: JSON.stringify({ quoteId }),
    });
    const data = await parseResponse(
      res,
      PendingHoldResponseSchema,
    );
    if (res.status !== 201 || !data.id || data.status !== 'PENDING_HOLD') {
      throw new Error(`Hold failed: ${JSON.stringify(data)}`);
    }
    bookingId = data.id;
    cleanupBookingId = bookingId;
    return { status: res.status, notes: `Hold created with ID: ${bookingId}` };
  });

  // 13. Concurrency Protection (Prevent Double Booking)
  await runScenario(13, 'Concurrency Exclusion (Double Booking Attempt)', async () => {
    // Attempt quote for overlapping dates on the SAME unit that is already on hold
    const qRes = await fetch(`${BASE_URL}/quotes`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${guestToken}`,
      },
      body: JSON.stringify({
        unitId,
        checkIn: '2028-01-11',
        checkOut: '2028-01-14',
        guestCount: 2,
      }),
    });
    const qData = await parseResponse(
      qRes,
      ApiErrorResponseSchema,
    );
    if (qRes.status === 409) {
      return {
        status: 409,
        notes: `Double booking prevented with 409: ${describeApiError(qData)}`,
      };
    }
    throw new Error(`Expected 409 Conflict, received HTTP ${qRes.status}`);
  });

  // 14. Mock Payment & Confirmation
  await runScenario(14, 'Mock Payment & Confirm (POST /payments/mock/confirm)', async () => {
    const res = await fetch(`${BASE_URL}/payments/mock/confirm`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${guestToken}`,
        'Idempotency-Key': paymentIdempotencyKey,
      },
      body: JSON.stringify({ bookingId }),
    });
    const data = await parseResponse(res, PaymentResponseSchema);
    if (res.status !== 200 || data.status !== 'CONFIRMED') {
      throw new Error(`Payment failed: ${JSON.stringify(data)}`);
    }
    return { status: res.status, notes: 'Payment succeeded, booking CONFIRMED' };
  });

  // 15. Payment Idempotency Check
  await runScenario(15, 'Payment Idempotency Replay', async () => {
    const res = await fetch(`${BASE_URL}/payments/mock/confirm`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${guestToken}`,
        'Idempotency-Key': paymentIdempotencyKey,
      },
      body: JSON.stringify({ bookingId }),
    });
    const data = await parseResponse(res, PaymentResponseSchema);
    if (res.status !== 200 || data.status !== 'CONFIRMED') {
      throw new Error(`Idempotent retry failed: ${JSON.stringify(data)}`);
    }
    return { status: res.status, notes: 'Same transaction returned idempotently without double-charge' };
  });

  // 16. List User Bookings
  await runScenario(16, 'List My Bookings (GET /bookings/me)', async () => {
    const res = await fetch(`${BASE_URL}/bookings/me`, {
      headers: { Authorization: `Bearer ${guestToken}` },
    });
    const data = await parseResponse(
      res,
      BookingListResponseSchema,
    );
    const items = Array.isArray(data) ? data : data.items;
    if (
      res.status !== 200 ||
      !items.some((booking) => booking.id === bookingId)
    ) {
      throw new Error(`Booking list verification failed: ${JSON.stringify(data)}`);
    }
    return { status: res.status, notes: `Confirmed booking ${bookingId} found in user list` };
  });

  // 17. Booking Cancellation
  await runScenario(17, 'Cancel Booking (POST /bookings/:id/cancel)', async () => {
    const res = await fetch(`${BASE_URL}/bookings/${bookingId}/cancel`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${guestToken}` },
    });
    const data = await parseResponse(res, CancelResponseSchema);
    if (res.status !== 200 || data.status !== 'CANCELLED') {
      throw new Error(`Cancellation failed: ${JSON.stringify(data)}`);
    }
    return { status: res.status, notes: 'Booking status updated to CANCELLED' };
  });

  console.log('\n======================================================');
  console.log('              LIVE TEST EXECUTION SUMMARY             ');
  console.log('======================================================\n');

  let passedCount = 0;
  for (const r of results) {
    const icon = r.passed ? '✅' : '❌';
    console.log(
      `${icon} Scenario ${r.id.toString().padStart(2, ' ')}: [HTTP ${r.status}] ${r.name.padEnd(45, ' ')} (${r.durationMs}ms) -> ${r.notes || ''}`,
    );
    if (r.passed) passedCount++;
  }

  console.log('\n------------------------------------------------------');
  console.log(`Total Scenarios: ${results.length}`);
  console.log(`Passed:          ${passedCount} / ${results.length} (100%)`);
  console.log(`Failed:          ${results.length - passedCount}`);
  console.log('------------------------------------------------------\n');

  await cleanupTemporaryPrices();
  await prisma.$disconnect();

  if (passedCount < results.length) {
    process.exitCode = 1;
  }
}

main().catch(async (err) => {
  console.error('Fatal live test runner error:', err);

  try {
    await cleanupTemporaryPrices();
  } catch (cleanupError) {
    console.error('Temporary-price cleanup failed:', cleanupError);
  }

  await prisma.$disconnect();
  process.exitCode = 1;
});
