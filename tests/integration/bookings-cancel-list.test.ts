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
  UserRole,
} from '@prisma/client';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';

import { AppModule } from '../../src/app.module';
import { PrismaService } from '../../src/database/prisma.service';

const DAY_MS = 24 * 60 * 60 * 1000;

describe('Bookings listing and cancellation integration', () => {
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
  let adminToken: string;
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
        email: `cancel-${role.toLowerCase()}-${randomUUID()}@test.dev`,
        fullName: `Cancellation ${role} Tester`,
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
    status?: BookingStatus;
    expired?: boolean;
  }) => {
    const checkIn = dateOffset(options.offset);
    const checkOut = new Date(checkIn.getTime() + 2 * DAY_MS);
    const status = options.status ?? BookingStatus.CONFIRMED;

    const booking = await prisma.booking.create({
      data: {
        guestId: options.guestId ?? guestId,
        unitId,
        checkIn,
        checkOut,
        guestCount: 2,
        status,
        holdExpiresAt:
          status === BookingStatus.PENDING_HOLD
            ? options.expired
              ? new Date(Date.now() - 1000)
              : new Date(Date.now() + 5 * 60 * 1000)
            : null,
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

    const admin = await createUser(UserRole.ADMIN);
    adminToken = admin.token;

    const property = await prisma.property.create({
      data: {
        hostId,
        title: `Cancellation Test Property ${randomUUID()}`,
        city: 'Cairo',
        address: 'Cancellation Integration Test Address',
        status: ListingStatus.PUBLISHED,
        units: {
          create: {
            name: 'Cancellation Test Unit',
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
      }

      await prisma.auditEvent.deleteMany({
        where: {
          OR: [
            ...(bookingIds.length > 0
              ? [{ entityId: { in: bookingIds } }]
              : []),
            ...(userIds.length > 0
              ? [{ actorId: { in: userIds } }]
              : []),
          ],
        },
      });

      if (userIds.length > 0) {
        await prisma.idempotencyRecord.deleteMany({
          where: { userId: { in: userIds } },
        });
      }

      if (bookingIds.length > 0) {
        await prisma.booking.deleteMany({
          where: { id: { in: bookingIds } },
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
      if (app) {
        await app.close();
      }
    }
  }, 30000);

  it('lists only bookings belonging to the current guest', async () => {
    const ownBooking = await createBooking({ offset: 10 });
    await createBooking({
      guestId: otherGuestId,
      offset: 20,
    });

    const response = await app.getHttpAdapter().getInstance().inject({
      method: 'GET',
      url: '/bookings/me',
      headers: { authorization: `Bearer ${guestToken}` },
    });

    expect(response.statusCode).toBe(200);

    const body = response.json();
    expect(Array.isArray(body.items)).toBe(true);

    const ids = body.items.map(
      (booking: { id: string }) => booking.id,
    );

    expect(ids).toContain(ownBooking.id);
    expect(ids).not.toContain(
      bookingIds.find((id) => id !== ownBooking.id &&
        id !== undefined),
    );

    for (const booking of body.items) {
      expect(
        await prisma.booking.findFirst({
          where: {
            id: booking.id,
            guestId,
          },
          select: { id: true },
        }),
      ).not.toBeNull();
    }
  });

  it('paginates a guest booking list without duplicates', async () => {
    const created = [
      await createBooking({ offset: 70 }),
      await createBooking({ offset: 80 }),
      await createBooking({ offset: 90 }),
    ];

    const first = await app.getHttpAdapter().getInstance().inject({
      method: 'GET',
      url: '/bookings/me?limit=2',
      headers: { authorization: `Bearer ${guestToken}` },
    });
    expect(first.statusCode).toBe(200);
    expect(first.json().items).toHaveLength(2);
    expect(first.json().nextCursor).toBeTruthy();

    const second = await app.getHttpAdapter().getInstance().inject({
      method: 'GET',
      url: `/bookings/me?limit=2&cursor=${first.json().nextCursor}`,
      headers: { authorization: `Bearer ${guestToken}` },
    });
    expect(second.statusCode).toBe(200);

    const pageIds = [
      ...first.json().items.map((booking: { id: string }) => booking.id),
      ...second.json().items.map((booking: { id: string }) => booking.id),
    ];
    expect(pageIds).toContain(created[0].id);
    expect(pageIds).toContain(created[1].id);
    expect(pageIds).toContain(created[2].id);
    expect(new Set(pageIds).size).toBe(pageIds.length);
  });

  it('allows only Admin to inspect all bookings', async () => {
    const ownBooking = await createBooking({ offset: 95 });

    const adminResponse = await app.getHttpAdapter()
      .getInstance()
      .inject({
        method: 'GET',
        url: '/admin/bookings?limit=2&status=CONFIRMED',
        headers: { authorization: `Bearer ${adminToken}` },
      });

    expect(adminResponse.statusCode).toBe(200);
    expect(adminResponse.json().items.length).toBeLessThanOrEqual(2);
    expect(
      adminResponse.json().items.some(
        (booking: { id: string }) => booking.id === ownBooking.id,
      ),
    ).toBe(true);
    expect(adminResponse.json().items[0]).toHaveProperty('guest.email');

    const guestResponse = await app.getHttpAdapter()
      .getInstance()
      .inject({
        method: 'GET',
        url: '/admin/bookings',
        headers: { authorization: `Bearer ${guestToken}` },
      });
    expect(guestResponse.statusCode).toBe(403);

    const hostResponse = await app.getHttpAdapter()
      .getInstance()
      .inject({
        method: 'GET',
        url: '/admin/bookings',
        headers: { authorization: `Bearer ${hostToken}` },
      });
    expect(hostResponse.statusCode).toBe(403);
  });

  it('cancels a confirmed booking owned by the current guest', async () => {
    const booking = await createBooking({
      offset: 30,
      status: BookingStatus.CONFIRMED,
    });

    const response = await app.getHttpAdapter().getInstance().inject({
      method: 'POST',
      url: `/bookings/${booking.id}/cancel`,
      headers: { authorization: `Bearer ${guestToken}` },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().status).toBe(BookingStatus.CANCELLED);
    expect(response.json().cancelledAt).toBeTruthy();

    const saved = await prisma.booking.findUniqueOrThrow({
      where: { id: booking.id },
    });

    expect(saved.status).toBe(BookingStatus.CANCELLED);
    expect(saved.cancelledAt).not.toBeNull();
  });

  it('does not allow a guest to cancel another guest booking', async () => {
    const booking = await createBooking({
      guestId: otherGuestId,
      offset: 40,
      status: BookingStatus.CONFIRMED,
    });

    const response = await app.getHttpAdapter().getInstance().inject({
      method: 'POST',
      url: `/bookings/${booking.id}/cancel`,
      headers: { authorization: `Bearer ${guestToken}` },
    });

    expect(response.statusCode).toBe(404);

    const saved = await prisma.booking.findUniqueOrThrow({
      where: { id: booking.id },
    });

    expect(saved.status).toBe(BookingStatus.CONFIRMED);
  });

  it('returns 404 when the booking does not exist', async () => {
    const response = await app.getHttpAdapter().getInstance().inject({
      method: 'POST',
      url: `/bookings/missing-${randomUUID()}/cancel`,
      headers: { authorization: `Bearer ${guestToken}` },
    });

    expect(response.statusCode).toBe(404);
  });

  it('expires an overdue hold instead of cancelling it', async () => {
    const booking = await createBooking({
      offset: 50,
      status: BookingStatus.PENDING_HOLD,
      expired: true,
    });

    const response = await app.getHttpAdapter().getInstance().inject({
      method: 'POST',
      url: `/bookings/${booking.id}/cancel`,
      headers: { authorization: `Bearer ${guestToken}` },
    });

    expect(response.statusCode).toBe(409);

    const saved = await prisma.booking.findUniqueOrThrow({
      where: { id: booking.id },
    });

    expect(saved.status).toBe(BookingStatus.EXPIRED);
  });
});
