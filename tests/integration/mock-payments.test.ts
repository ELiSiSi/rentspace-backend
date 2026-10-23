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
  PaymentAttemptStatus,
  UserRole,
} from '@prisma/client';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';

import { AppModule } from '../../src/app.module';
import { PrismaService } from '../../src/database/prisma.service';

const DAY_MS = 24 * 60 * 60 * 1000;

describe('Mock payments integration', () => {
  let app: NestFastifyApplication;
  let prisma: PrismaService;
  let jwtService: JwtService;
  let configService: ConfigService;

  let guestId: string;
  let guestToken: string;
  let otherGuestId: string;
  let otherGuestToken: string;
  let hostId: string;
  let hostToken: string;
  let unitId: string;
  let propertyId: string;

  const userIds: string[] = [];
  const bookingIds: string[] = [];

  const dateOffset = (days: number) => {
    const date = new Date();
    date.setUTCHours(0, 0, 0, 0);
    date.setUTCDate(date.getUTCDate() + days);
    return date;
  };

  const createUser = async (role: UserRole) => {
    const user = await prisma.user.create({
      data: {
        email: `payment-${role.toLowerCase()}-${randomUUID()}@test.dev`,
        fullName: `Payment ${role} Tester`,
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

  const createBooking = async (options: {
    guestId?: string;
    offset: number;
    expired?: boolean;
  }) => {
    const checkIn = dateOffset(options.offset);
    const checkOut = new Date(checkIn.getTime() + 2 * DAY_MS);

    const booking = await prisma.booking.create({
      data: {
        guestId: options.guestId ?? guestId,
        unitId,
        checkIn,
        checkOut,
        guestCount: 2,
        status: BookingStatus.PENDING_HOLD,
        holdExpiresAt: options.expired
          ? new Date(Date.now() - 1000)
          : new Date(Date.now() + 5 * 60 * 1000),
        nightlyTotalMinor: 20000n,
        cleaningFeeMinor: 3000n,
        serviceFeeMinor: 1150n,
        totalPriceMinor: 24150n,
        currency: 'EGP',
      },
    });

    bookingIds.push(booking.id);
    return booking;
  };

  const confirmRequest = (
    bookingId: string,
    key: string,
    token = guestToken,
  ) =>
    app.getHttpAdapter().getInstance().inject({
      method: 'POST',
      url: '/payments/mock/confirm',
      headers: {
        authorization: `Bearer ${token}`,
        'idempotency-key': key,
      },
      payload: { bookingId },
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
    otherGuestToken = otherGuest.token;

    const host = await createUser(UserRole.HOST);
    hostId = host.user.id;
    hostToken = host.token;

    const property = await prisma.property.create({
      data: {
        hostId,
        title: `Payment Test Property ${randomUUID()}`,
        city: 'Cairo',
        address: 'Payment Integration Test Address',
        status: ListingStatus.PUBLISHED,
        units: {
          create: {
            name: 'Payment Test Unit',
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
      if (bookingIds.length > 0) {
        await prisma.paymentAttempt.deleteMany({
          where: { bookingId: { in: bookingIds } },
        });

        await prisma.booking.deleteMany({
          where: { id: { in: bookingIds } },
        });
      }

      if (userIds.length > 0) {
        await prisma.idempotencyRecord.deleteMany({
          where: { userId: { in: userIds } },
        });

        await prisma.auditEvent.deleteMany({
          where: { actorId: { in: userIds } },
        });
      }

      if (propertyId) {
        await prisma.availabilityBlock.deleteMany({
          where: { unitId },
        });

        await prisma.nightlyPrice.deleteMany({
          where: { unitId },
        });

        await prisma.quote.deleteMany({
          where: { unitId },
        });

        await prisma.unit.deleteMany({
          where: { id: unitId },
        });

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

  it('confirms an active hold and records a successful mock payment', async () => {
    const booking = await createBooking({ offset: 10 });
    const response = await confirmRequest(
      booking.id,
      `payment-success-${randomUUID()}`,
    );

    expect(response.statusCode).toBe(200);
    expect(response.json().status).toBe(BookingStatus.CONFIRMED);
    expect(response.json().paymentStatus).toBe(
      PaymentAttemptStatus.SUCCEEDED,
    );
    expect(response.json().totalPriceMinor).toBe('24150');

    const saved = await prisma.booking.findUniqueOrThrow({
      where: { id: booking.id },
    });

    expect(saved.status).toBe(BookingStatus.CONFIRMED);
    expect(saved.confirmedAt).not.toBeNull();
    expect(saved.holdExpiresAt).toBeNull();

    const attempts = await prisma.paymentAttempt.findMany({
      where: { bookingId: booking.id },
    });

    expect(attempts).toHaveLength(1);
    expect(attempts[0].status).toBe(PaymentAttemptStatus.SUCCEEDED);
  });

  it('records mock payment failure, releases inventory and replays idempotently', async () => {
    const booking = await createBooking({ offset: 15 });
    const key = `payment-failure-${randomUUID()}`;
    const request = () =>
      app.getHttpAdapter().getInstance().inject({
        method: 'POST',
        url: '/payments/mock/confirm',
        headers: {
          authorization: `Bearer ${guestToken}`,
          'idempotency-key': key,
        },
        payload: {
          bookingId: booking.id,
          outcome: 'FAILED',
        },
      });

    const first = await request();
    const replay = await request();

    expect(first.statusCode).toBe(200);
    expect(first.json().status).toBe(BookingStatus.PAYMENT_FAILED);
    expect(first.json().paymentStatus).toBe(PaymentAttemptStatus.FAILED);
    expect(replay.json()).toEqual(first.json());

    const saved = await prisma.booking.findUniqueOrThrow({
      where: { id: booking.id },
    });
    expect(saved.status).toBe(BookingStatus.PAYMENT_FAILED);
    expect(saved.holdExpiresAt).toBeNull();

    const attempts = await prisma.paymentAttempt.findMany({
      where: { bookingId: booking.id },
    });
    expect(attempts).toHaveLength(1);
    expect(attempts[0].status).toBe(PaymentAttemptStatus.FAILED);

    const changedPayload = await app.getHttpAdapter()
      .getInstance()
      .inject({
        method: 'POST',
        url: '/payments/mock/confirm',
        headers: {
          authorization: `Bearer ${guestToken}`,
          'idempotency-key': key,
        },
        payload: {
          bookingId: booking.id,
          outcome: 'SUCCEEDED',
        },
      });
    expect(changedPayload.statusCode).toBe(409);

    const replacement = await prisma.booking.create({
      data: {
        guestId,
        unitId,
        checkIn: booking.checkIn,
        checkOut: booking.checkOut,
        guestCount: booking.guestCount,
        status: BookingStatus.CONFIRMED,
        nightlyTotalMinor: booking.nightlyTotalMinor,
        cleaningFeeMinor: booking.cleaningFeeMinor,
        serviceFeeMinor: booking.serviceFeeMinor,
        totalPriceMinor: booking.totalPriceMinor,
        currency: booking.currency,
      },
    });
    bookingIds.push(replacement.id);
  });

  it('expires an overdue hold and rejects payment with 409', async () => {
    const booking = await createBooking({
      offset: 20,
      expired: true,
    });

    const response = await confirmRequest(
      booking.id,
      `payment-expired-${randomUUID()}`,
    );

    expect(response.statusCode).toBe(409);

    const saved = await prisma.booking.findUniqueOrThrow({
      where: { id: booking.id },
    });

    expect(saved.status).toBe(BookingStatus.EXPIRED);

    const attempt = await prisma.paymentAttempt.findFirst({
      where: { bookingId: booking.id },
    });

    expect(attempt).not.toBeNull();
    expect(attempt!.status).toBe(PaymentAttemptStatus.FAILED);
  });

  it('replays the same successful response without creating another attempt', async () => {
    const booking = await createBooking({ offset: 30 });
    const key = `payment-retry-${randomUUID()}`;

    const first = await confirmRequest(booking.id, key);
    const second = await confirmRequest(booking.id, key);

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect(second.json()).toEqual(first.json());

    const attempts = await prisma.paymentAttempt.count({
      where: { bookingId: booking.id },
    });

    expect(attempts).toBe(1);
  });

  it('rejects reusing the same key for a different booking', async () => {
    const firstBooking = await createBooking({ offset: 40 });
    const secondBooking = await createBooking({ offset: 50 });
    const key = `payment-key-reuse-${randomUUID()}`;

    const first = await confirmRequest(firstBooking.id, key);
    const second = await confirmRequest(secondBooking.id, key);

    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(409);

    const secondSaved = await prisma.booking.findUniqueOrThrow({
      where: { id: secondBooking.id },
    });

    expect(secondSaved.status).toBe(BookingStatus.PENDING_HOLD);
  });

  it('does not let a guest confirm another guest booking', async () => {
    const booking = await createBooking({ offset: 60 });

    const response = await confirmRequest(
      booking.id,
      `payment-owner-${randomUUID()}`,
      otherGuestToken,
    );

    expect(response.statusCode).toBe(404);

    const saved = await prisma.booking.findUniqueOrThrow({
      where: { id: booking.id },
    });

    expect(saved.status).toBe(BookingStatus.PENDING_HOLD);

    const attempts = await prisma.paymentAttempt.count({
      where: { bookingId: booking.id },
    });

    expect(attempts).toBe(0);
  });

  it('rejects non-Guest roles from the mock payment flow', async () => {
    const booking = await createBooking({ offset: 65 });
    const response = await confirmRequest(
      booking.id,
      `payment-host-role-${randomUUID()}`,
      hostToken,
    );

    expect(response.statusCode).toBe(403);

    const saved = await prisma.booking.findUniqueOrThrow({
      where: { id: booking.id },
    });
    expect(saved.status).toBe(BookingStatus.PENDING_HOLD);
  });

  it('returns 404 for a booking that does not exist', async () => {
    const response = await confirmRequest(
      `missing-${randomUUID()}`,
      `payment-missing-${randomUUID()}`,
    );

    expect(response.statusCode).toBe(404);
  });
});
