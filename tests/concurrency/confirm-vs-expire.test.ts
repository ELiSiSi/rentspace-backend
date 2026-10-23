import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
import { HoldExpiryWorker } from '../../src/modules/bookings/hold-expiry.worker';

describe('Concurrency: confirm vs expiry vs new hold', () => {
  let app: NestFastifyApplication;
  let prisma: PrismaService;
  let worker: HoldExpiryWorker;
  let token: string;

  let guestId: string;
  let hostId: string;
  let propertyId: string;
  let unitId: string;
  let oldBookingId: string;
  let quoteId: string;

  const bookingIds: string[] = [];
  const userIds: string[] = [];

  const checkIn = new Date('2027-12-10T00:00:00.000Z');
  const checkOut = new Date('2027-12-12T00:00:00.000Z');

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
    worker = app.get(HoldExpiryWorker);

    const jwtService = app.get(JwtService);
    const configService = app.get(ConfigService);

    const guest = await prisma.user.create({
      data: {
        email: `race-guest-${randomUUID()}@test.dev`,
        fullName: 'Race Test Guest',
        passwordHash: 'integration-test-only',
        role: UserRole.GUEST,
      },
    });
    guestId = guest.id;
    userIds.push(guest.id);

    const host = await prisma.user.create({
      data: {
        email: `race-host-${randomUUID()}@test.dev`,
        fullName: 'Race Test Host',
        passwordHash: 'integration-test-only',
        role: UserRole.HOST,
      },
    });
    hostId = host.id;
    userIds.push(host.id);

    token = await jwtService.signAsync(
      { sub: guest.id, email: guest.email, role: guest.role },
      {
        secret: configService.getOrThrow<string>('JWT_ACCESS_SECRET'),
        expiresIn: 900,
      },
    );

    const property = await prisma.property.create({
      data: {
        hostId,
        title: `Race Test Property ${randomUUID()}`,
        city: 'Cairo',
        address: 'Race Test Address',
        status: ListingStatus.PUBLISHED,
        units: {
          create: {
            name: 'Race Test Unit',
            maxGuests: 4,
            currency: 'EGP',
            cleaningFeeMinor: 0n,
          },
        },
      },
      include: { units: true },
    });

    propertyId = property.id;
    unitId = property.units[0].id;

    const oldBooking = await prisma.booking.create({
      data: {
        guestId,
        unitId,
        checkIn,
        checkOut,
        guestCount: 2,
        status: BookingStatus.PENDING_HOLD,
        holdExpiresAt: new Date(Date.now() - 1000),
        nightlyTotalMinor: 20000n,
        cleaningFeeMinor: 0n,
        serviceFeeMinor: 0n,
        totalPriceMinor: 20000n,
        currency: 'EGP',
      },
    });

    oldBookingId = oldBooking.id;
    bookingIds.push(oldBooking.id);

    const quote = await prisma.quote.create({
      data: {
        userId: guestId,
        unitId,
        checkIn,
        checkOut,
        guestCount: 2,
        nightlyTotalMinor: 20000n,
        cleaningFeeMinor: 0n,
        serviceFeeMinor: 0n,
        totalPriceMinor: 20000n,
        currency: 'EGP',
        status: QuoteStatus.OPEN,
        expiresAt: new Date(Date.now() + 15 * 60 * 1000),
      },
    });

    quoteId = quote.id;
  }, 30000);

  afterAll(async () => {
    try {
      if (bookingIds.length > 0) {
        await prisma.paymentAttempt.deleteMany({
          where: { bookingId: { in: bookingIds } },
        });

        await prisma.auditEvent.deleteMany({
          where: { entityId: { in: bookingIds } },
        });

        await prisma.booking.deleteMany({
          where: { id: { in: bookingIds } },
        });
      }

      if (userIds.length > 0) {
        await prisma.idempotencyRecord.deleteMany({
          where: { userId: { in: userIds } },
        });
      }

      if (unitId) {
        await prisma.quote.deleteMany({ where: { unitId } });
        await prisma.availabilityBlock.deleteMany({ where: { unitId } });
        await prisma.nightlyPrice.deleteMany({ where: { unitId } });
        await prisma.unit.deleteMany({ where: { id: unitId } });
      }

      if (propertyId) {
        await prisma.property.deleteMany({ where: { id: propertyId } });
      }

      if (userIds.length > 0) {
        await prisma.auditEvent.deleteMany({
          where: { actorId: { in: userIds } },
        });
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

  it('expires the old hold before allowing a new hold; payment cannot confirm it', async () => {
    const confirmKey = `race-confirm-${randomUUID()}`;
    const holdKey = `race-hold-${randomUUID()}`;

    const confirmationPromise = app.getHttpAdapter().getInstance().inject({
      method: 'POST',
      url: '/payments/mock/confirm',
      headers: {
        authorization: `Bearer ${token}`,
        'idempotency-key': confirmKey,
      },
      payload: { bookingId: oldBookingId },
    });

    const newHoldPromise = app.getHttpAdapter().getInstance().inject({
      method: 'POST',
      url: '/bookings/holds',
      headers: {
        authorization: `Bearer ${token}`,
        'idempotency-key': holdKey,
      },
      payload: { quoteId },
    });

    const results = await Promise.allSettled([
      confirmationPromise,
      newHoldPromise,
      worker.expireExpiredHolds(),
    ]);

    const confirmation = results[0];
    const newHold = results[1];

    expect(confirmation.status).toBe('fulfilled');
    expect(newHold.status).toBe('fulfilled');

    if (
      confirmation.status !== 'fulfilled' ||
      newHold.status !== 'fulfilled'
    ) {
      throw new Error('One of the concurrent HTTP requests failed.');
    }

    expect(confirmation.value.statusCode).toBe(409);
    expect(newHold.value.statusCode).toBe(201);

    const newHoldBody = newHold.value.json();
    bookingIds.push(newHoldBody.id);

    const [oldBooking, newBooking] = await Promise.all([
      prisma.booking.findUniqueOrThrow({
        where: { id: oldBookingId },
      }),
      prisma.booking.findUniqueOrThrow({
        where: { id: newHoldBody.id },
      }),
    ]);

    expect(oldBooking.status).toBe(BookingStatus.EXPIRED);
    expect(newBooking.status).toBe(BookingStatus.PENDING_HOLD);

    const successfulPayments = await prisma.paymentAttempt.count({
      where: {
        bookingId: oldBookingId,
        status: 'SUCCEEDED',
      },
    });
    expect(successfulPayments).toBe(0);

    const activeOverlappingBookings = await prisma.booking.count({
      where: {
        unitId,
        checkIn: { lt: checkOut },
        checkOut: { gt: checkIn },
        status: {
          in: [
            BookingStatus.PENDING_HOLD,
            BookingStatus.AWAITING_PAYMENT,
            BookingStatus.CONFIRMED,
          ],
        },
      },
    });

    expect(activeOverlappingBookings).toBe(1);
  }, 30000);
});
