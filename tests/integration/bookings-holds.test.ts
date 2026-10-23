import { randomUUID } from 'node:crypto';
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
} from 'vitest';
import { Test } from '@nestjs/testing';
import { ValidationPipe } from '@nestjs/common';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import {
  BookingStatus,
  ListingStatus,
  QuoteStatus,
  UserRole,
} from '@prisma/client';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';

import { AppModule } from '../../src/app.module';
import { PrismaService } from '../../src/database/prisma.service';

describe('Booking holds integration', () => {
  let app: NestFastifyApplication;
  let prisma: PrismaService;
  let jwtService: JwtService;
  let configService: ConfigService;

  let guestId: string;
  let guestToken: string;
  let otherGuestId: string;
  let hostId: string;
  let unitId: string;
  let propertyId: string;

  const userIds: string[] = [];

  const createUser = async (role: UserRole) => {
    const user = await prisma.user.create({
      data: {
        email: `hold-${role.toLowerCase()}-${randomUUID()}@test.dev`,
        fullName: `Hold ${role} Test`,
        passwordHash: 'integration-test-only',
        role,
      },
    });

    userIds.push(user.id);

    const token = await jwtService.signAsync(
      {
        sub: user.id,
        email: user.email,
        role: user.role,
      },
      {
        secret: configService.getOrThrow<string>(
          'JWT_ACCESS_SECRET',
        ),
        expiresIn: 900,
      },
    );

    return { user, token };
  };

  const createQuote = async (
    userId: string,
    checkIn: string,
    checkOut: string,
    expiresAt = new Date(Date.now() + 10 * 60 * 1000),
  ) => {
    return prisma.quote.create({
      data: {
        userId,
        unitId,
        checkIn: new Date(`${checkIn}T00:00:00.000Z`),
        checkOut: new Date(`${checkOut}T00:00:00.000Z`),
        guestCount: 2,
        nightlyTotalMinor: 20000n,
        cleaningFeeMinor: 3000n,
        serviceFeeMinor: 1150n,
        totalPriceMinor: 24150n,
        currency: 'EGP',
        status: QuoteStatus.OPEN,
        expiresAt,
      },
    });
  };

  const requestHold = (
    quoteId: string,
    key: string,
    token = guestToken,
  ) =>
    app.getHttpAdapter().getInstance().inject({
      method: 'POST',
      url: '/bookings/holds',
      headers: {
        authorization: `Bearer ${token}`,
        'idempotency-key': key,
      },
      payload: { quoteId },
    });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication<NestFastifyApplication>(
      new FastifyAdapter(),
    );

    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );

    await app.init();
    await app.getHttpAdapter().getInstance().ready();

    prisma = app.get(PrismaService);
    jwtService = app.get(JwtService);
    configService = app.get(ConfigService);

    const guest = await createUser(UserRole.GUEST);
    guestId = guest.user.id;
    guestToken = guest.token;

    const otherGuest = await createUser(UserRole.GUEST);
    otherGuestId = otherGuest.user.id;

    const host = await createUser(UserRole.HOST);
    hostId = host.user.id;

    const property = await prisma.property.create({
      data: {
        hostId,
        title: `Hold Test Property ${randomUUID()}`,
        city: 'Cairo',
        address: 'Hold Integration Test Address',
        status: ListingStatus.PUBLISHED,
        units: {
          create: {
            name: 'Hold Test Unit',
            maxGuests: 4,
            currency: 'EGP',
            cleaningFeeMinor: 3000n,
          },
        },
      },
      include: { units: true },
    });

    propertyId = property.id;
    unitId = property.units[0].id;
  }, 30000);

  afterAll(async () => {
    try {
      if (unitId) {
        const bookings = await prisma.booking.findMany({
          where: { unitId },
          select: { id: true },
        });

        const bookingIds = bookings.map((booking) => booking.id);

        if (bookingIds.length > 0) {
          await prisma.paymentAttempt.deleteMany({
            where: { bookingId: { in: bookingIds } },
          });
        }

        if (userIds.length > 0) {
          await prisma.auditEvent.deleteMany({
            where: {
              actorId: { in: userIds },
              action: 'BOOKING_HOLD_CREATED',
            },
          });

          await prisma.idempotencyRecord.deleteMany({
            where: { userId: { in: userIds } },
          });
        }

        await prisma.booking.deleteMany({
          where: { unitId },
        });

        await prisma.quote.deleteMany({
          where: { unitId },
        });

        await prisma.availabilityBlock.deleteMany({
          where: { unitId },
        });

        await prisma.nightlyPrice.deleteMany({
          where: { unitId },
        });

        await prisma.unit.deleteMany({
          where: { id: unitId },
        });
      }

      if (propertyId) {
        await prisma.property.deleteMany({
          where: { id: propertyId },
        });
      }

      if (userIds.length > 0) {
        await prisma.user.deleteMany({
          where: { id: { in: userIds } },
        });
      }
    } finally {
      if (app) {
        await app.close();
      }
    }
  }, 30000);

  it('creates a five-minute hold using the saved quote price', async () => {
    const quote = await createQuote(
      guestId,
      '2027-11-01',
      '2027-11-03',
    );

    const before = Date.now();
    const response = await requestHold(
      quote.id,
      `hold-create-${randomUUID()}`,
    );
    const after = Date.now();

    expect(response.statusCode).toBe(201);

    const body = response.json();

    expect(body.quoteId).toBe(quote.id);
    expect(body.status).toBe(BookingStatus.PENDING_HOLD);
    expect(body.totalPriceMinor).toBe('24150');

    const expiry = new Date(body.holdExpiresAt).getTime();

    expect(expiry).toBeGreaterThanOrEqual(
      before + 5 * 60 * 1000,
    );
    expect(expiry).toBeLessThanOrEqual(
      after + 5 * 60 * 1000,
    );

    const savedQuote = await prisma.quote.findUniqueOrThrow({
      where: { id: quote.id },
    });

    expect(savedQuote.status).toBe(QuoteStatus.USED);
    expect(savedQuote.usedAt).not.toBeNull();
  });

  it('returns the same booking when the same request is retried', async () => {
    const quote = await createQuote(
      guestId,
      '2027-11-05',
      '2027-11-07',
    );
    const key = `hold-retry-${randomUUID()}`;

    const first = await requestHold(quote.id, key);
    const second = await requestHold(quote.id, key);

    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(201);
    expect(second.json().id).toBe(first.json().id);

    const count = await prisma.booking.count({
      where: { quoteId: quote.id },
    });

    expect(count).toBe(1);
  });

  it('rejects reusing an idempotency key with different payload', async () => {
    const quote1 = await createQuote(
      guestId,
      '2027-11-09',
      '2027-11-11',
    );
    const quote2 = await createQuote(
      guestId,
      '2027-11-12',
      '2027-11-14',
    );
    const key = `hold-payload-${randomUUID()}`;

    const first = await requestHold(quote1.id, key);
    const second = await requestHold(quote2.id, key);

    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(409);
  });

  it('does not disclose a quote belonging to another guest', async () => {
    const quote = await createQuote(
      otherGuestId,
      '2027-11-16',
      '2027-11-18',
    );

    const response = await requestHold(
      quote.id,
      `hold-owner-${randomUUID()}`,
    );

    expect(response.statusCode).toBe(404);

    const savedQuote = await prisma.quote.findUniqueOrThrow({
      where: { id: quote.id },
    });

    expect(savedQuote.status).toBe(QuoteStatus.OPEN);
  });

  it('rejects an expired quote', async () => {
    const quote = await createQuote(
      guestId,
      '2027-11-20',
      '2027-11-22',
      new Date(Date.now() - 1000),
    );

    const response = await requestHold(
      quote.id,
      `hold-expired-${randomUUID()}`,
    );

    expect(response.statusCode).toBe(409);

    const count = await prisma.booking.count({
      where: { quoteId: quote.id },
    });

    expect(count).toBe(0);
  });

  it('rejects a hold when the requested dates are already booked', async () => {
    const quote = await createQuote(
      guestId,
      '2027-11-24',
      '2027-11-26',
    );

    await prisma.booking.create({
      data: {
        guestId,
        unitId,
        checkIn: quote.checkIn,
        checkOut: quote.checkOut,
        guestCount: 2,
        status: BookingStatus.CONFIRMED,
        nightlyTotalMinor: 20000n,
        cleaningFeeMinor: 3000n,
        serviceFeeMinor: 1150n,
        totalPriceMinor: 24150n,
        currency: 'EGP',
      },
    });

    const response = await requestHold(
      quote.id,
      `hold-conflict-${randomUUID()}`,
    );

    expect(response.statusCode).toBe(409);
  });

  it('allows only one of two concurrent overlapping holds', async () => {
    const quote1 = await createQuote(
      guestId,
      '2027-11-28',
      '2027-11-30',
    );
    const quote2 = await createQuote(
      guestId,
      '2027-11-28',
      '2027-11-30',
    );

    const results = await Promise.all([
      requestHold(quote1.id, `hold-race-a-${randomUUID()}`),
      requestHold(quote2.id, `hold-race-b-${randomUUID()}`),
    ]);

    const success = results.filter(
      (result) => result.statusCode === 201,
    );
    const conflicts = results.filter(
      (result) => result.statusCode === 409,
    );

    expect(success).toHaveLength(1);
    expect(conflicts).toHaveLength(1);

    const activeBookings = await prisma.booking.count({
      where: {
        unitId,
        status: {
          in: [
            BookingStatus.PENDING_HOLD,
            BookingStatus.AWAITING_PAYMENT,
            BookingStatus.CONFIRMED,
          ],
        },
        checkIn: { lt: new Date('2027-11-30T00:00:00.000Z') },
        checkOut: { gt: new Date('2027-11-28T00:00:00.000Z') },
      },
    });

    expect(activeBookings).toBe(1);
  });
});
