import { randomUUID } from 'node:crypto';
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
} from 'vitest';
import { Test } from '@nestjs/testing';
import {
  BookingStatus,
  ListingStatus,
  UserRole,
} from '@prisma/client';
import { AppModule } from '../../src/app.module';
import { PrismaService } from '../../src/database/prisma.service';
import { HoldExpiryWorker } from '../../src/modules/bookings/hold-expiry.worker';

const DAY_MS = 24 * 60 * 60 * 1000;

describe('Hold expiry worker integration', () => {
  let moduleRef: Awaited<ReturnType<typeof Test.createTestingModule>> extends never
    ? never
    : any;
  let prisma: PrismaService;
  let worker: HoldExpiryWorker;

  let guestId: string;
  let hostId: string;
  let propertyId: string;
  let unitId: string;

  let expiredBookingId: string;
  let activeBookingId: string;

  const userIds: string[] = [];
  const bookingIds: string[] = [];

  const dateOffset = (days: number) => {
    const date = new Date();
    date.setUTCHours(0, 0, 0, 0);
    date.setUTCDate(date.getUTCDate() + days);
    return date;
  };

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    await moduleRef.init();

    prisma = moduleRef.get(PrismaService);
    worker = moduleRef.get(HoldExpiryWorker);

    const guest = await prisma.user.create({
      data: {
        email: `expiry-guest-${randomUUID()}@test.dev`,
        fullName: 'Expiry Test Guest',
        passwordHash: 'integration-test-only',
        role: UserRole.GUEST,
      },
    });

    guestId = guest.id;
    userIds.push(guest.id);

    const host = await prisma.user.create({
      data: {
        email: `expiry-host-${randomUUID()}@test.dev`,
        fullName: 'Expiry Test Host',
        passwordHash: 'integration-test-only',
        role: UserRole.HOST,
      },
    });

    hostId = host.id;
    userIds.push(host.id);

    const property = await prisma.property.create({
      data: {
        hostId,
        title: `Expiry Test Property ${randomUUID()}`,
        city: 'Cairo',
        address: 'Expiry Worker Test Address',
        status: ListingStatus.PUBLISHED,
        units: {
          create: {
            name: 'Expiry Test Unit',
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

    const expired = await prisma.booking.create({
      data: {
        guestId,
        unitId,
        checkIn: dateOffset(30),
        checkOut: dateOffset(32),
        guestCount: 2,
        status: BookingStatus.PENDING_HOLD,
        holdExpiresAt: new Date(Date.now() - 60_000),
        nightlyTotalMinor: 20000n,
        cleaningFeeMinor: 0n,
        serviceFeeMinor: 0n,
        totalPriceMinor: 20000n,
        currency: 'EGP',
      },
    });

    expiredBookingId = expired.id;
    bookingIds.push(expired.id);

    const active = await prisma.booking.create({
      data: {
        guestId,
        unitId,
        checkIn: dateOffset(40),
        checkOut: dateOffset(42),
        guestCount: 2,
        status: BookingStatus.PENDING_HOLD,
        holdExpiresAt: new Date(Date.now() + 5 * 60 * 1000),
        nightlyTotalMinor: 20000n,
        cleaningFeeMinor: 0n,
        serviceFeeMinor: 0n,
        totalPriceMinor: 20000n,
        currency: 'EGP',
      },
    });

    activeBookingId = active.id;
    bookingIds.push(active.id);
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

        await prisma.auditEvent.deleteMany({
          where: { actorId: { in: userIds } },
        });
      }

      if (unitId) {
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
      if (moduleRef) {
        await moduleRef.close();
      }
    }
  }, 30000);

  it('expires overdue holds and preserves holds that are still valid', async () => {
    await worker.expireExpiredHolds();

    const expired = await prisma.booking.findUniqueOrThrow({
      where: { id: expiredBookingId },
    });

    const active = await prisma.booking.findUniqueOrThrow({
      where: { id: activeBookingId },
    });

    expect(expired.status).toBe(BookingStatus.EXPIRED);
    expect(expired.holdExpiresAt).toBeNull();

    expect(active.status).toBe(BookingStatus.PENDING_HOLD);
    expect(active.holdExpiresAt!.getTime()).toBeGreaterThan(Date.now());

    const auditCount = await prisma.auditEvent.count({
      where: {
        entityId: expiredBookingId,
        action: 'BOOKING_HOLD_EXPIRED',
      },
    });

    expect(auditCount).toBe(1);
  });

  it('is idempotent when the worker runs again', async () => {
    await worker.expireExpiredHolds();
    await worker.expireExpiredHolds();

    const expired = await prisma.booking.findUniqueOrThrow({
      where: { id: expiredBookingId },
    });

    expect(expired.status).toBe(BookingStatus.EXPIRED);

    const auditCount = await prisma.auditEvent.count({
      where: {
        entityId: expiredBookingId,
        action: 'BOOKING_HOLD_EXPIRED',
      },
    });

    expect(auditCount).toBe(1);
  });
});
