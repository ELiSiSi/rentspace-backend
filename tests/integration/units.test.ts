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

describe('Units integration', () => {
  let app: NestFastifyApplication;
  let prisma: PrismaService;
  let jwtService: JwtService;
  let configService: ConfigService;

  let host1Id: string;
  let host1Token: string;
  let host2Token: string;
  let guestId: string;
  let guestToken: string;
  let host1UnitId: string;

  const userIds: string[] = [];
  const propertyIds: string[] = [];
  const unitIds: string[] = [];
  const bookingIds: string[] = [];

  const startDate = '2027-06-01';
  const endDate = '2027-06-05';

  const createTestUser = async (role: UserRole) => {
    const user = await prisma.user.create({
      data: {
        email: `units-${role.toLowerCase()}-${randomUUID()}@test.dev`,
        fullName: `Units ${role} Tester`,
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

  const createPublishedProperty = async (
    hostId: string,
    suffix: string,
  ) => {
    const property = await prisma.property.create({
      data: {
        hostId,
        title: `Units Test Property ${suffix}`,
        city: 'Cairo',
        address: `Integration Test Address ${suffix}`,
        status: ListingStatus.PUBLISHED,
        units: {
          create: {
            name: 'Test Unit',
            maxGuests: 4,
            currency: 'EGP',
            cleaningFeeMinor: 0n,
          },
        },
      },
      include: { units: true },
    });

    propertyIds.push(property.id);
    unitIds.push(...property.units.map((unit) => unit.id));

    return property;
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

    const host1 = await createTestUser(UserRole.HOST);
    host1Id = host1.user.id;
    host1Token = host1.token;

    const host2 = await createTestUser(UserRole.HOST);
    host2Token = host2.token;

    const guest = await createTestUser(UserRole.GUEST);
    guestId = guest.user.id;
    guestToken = guest.token;

    const property = await createPublishedProperty(
      host1Id,
      randomUUID(),
    );
    host1UnitId = property.units[0].id;

    await createPublishedProperty(
      host2.user.id,
      randomUUID(),
    );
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

      if (unitIds.length > 0) {
        await prisma.availabilityBlock.deleteMany({
          where: { unitId: { in: unitIds } },
        });

        await prisma.nightlyPrice.deleteMany({
          where: { unitId: { in: unitIds } },
        });

        await prisma.quote.deleteMany({
          where: { unitId: { in: unitIds } },
        });
      }

      if (propertyIds.length > 0) {
        await prisma.unit.deleteMany({
          where: { propertyId: { in: propertyIds } },
        });

        await prisma.property.deleteMany({
          where: { id: { in: propertyIds } },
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

  it('allows a host to create a block and returns date-only strings', async () => {
    const response = await app.getHttpAdapter().getInstance().inject({
      method: 'POST',
      url: `/host/units/${host1UnitId}/blocks`,
      headers: {
        authorization: `Bearer ${host1Token}`,
      },
      payload: {
        startDate,
        endDate,
        reason: 'Maintenance',
      },
    });

    expect(response.statusCode).toBe(201);

    const body = response.json();

    expect(body.id).toBeTruthy();
    expect(body.unitId).toBe(host1UnitId);
    expect(body.startDate).toBe(startDate);
    expect(body.endDate).toBe(endDate);
    expect(body.reason).toBe('Maintenance');
  });

  it('creates and updates units only for the owning host', async () => {
    const created = await app.getHttpAdapter().getInstance().inject({
      method: 'POST',
      url: `/host/properties/${propertyIds[0]}/units`,
      headers: { authorization: `Bearer ${host1Token}` },
      payload: {
        name: 'Additional Unit',
        maxGuests: 3,
        currency: 'EGP',
        cleaningFeeMinor: '12500',
      },
    });

    expect(created.statusCode).toBe(201);
    expect(created.json().cleaningFeeMinor).toBe('12500');
    unitIds.push(created.json().id);

    const update = await app.getHttpAdapter().getInstance().inject({
      method: 'PATCH',
      url: `/host/units/${created.json().id}`,
      headers: { authorization: `Bearer ${host1Token}` },
      payload: { maxGuests: 5 },
    });

    expect(update.statusCode).toBe(200);
    expect(update.json().maxGuests).toBe(5);

    const otherHostUpdate = await app.getHttpAdapter()
      .getInstance()
      .inject({
        method: 'PATCH',
        url: `/host/units/${host1UnitId}`,
        headers: { authorization: `Bearer ${host2Token}` },
        payload: { maxGuests: 5 },
      });

    expect(otherHostUpdate.statusCode).toBe(404);

    const otherHostCreate = await app.getHttpAdapter()
      .getInstance()
      .inject({
        method: 'POST',
        url: `/host/properties/${propertyIds[0]}/units`,
        headers: { authorization: `Bearer ${host2Token}` },
        payload: {
          name: 'Unauthorized Unit',
          maxGuests: 2,
          currency: 'EGP',
          cleaningFeeMinor: '0',
        },
      });

    expect(otherHostCreate.statusCode).toBe(404);
  });

  it('upserts nightly prices for the owning host and rejects invalid requests', async () => {
    const url = `/host/units/${host1UnitId}/nightly-prices`;
    const first = await app.getHttpAdapter().getInstance().inject({
      method: 'PUT',
      url,
      headers: { authorization: `Bearer ${host1Token}` },
      payload: {
        prices: [
          { date: '2027-07-01', priceMinor: '10000' },
          { date: '2027-07-02', priceMinor: '11000' },
        ],
      },
    });

    expect(first.statusCode).toBe(200);
    expect(first.json().upsertedCount).toBe(2);

    const update = await app.getHttpAdapter().getInstance().inject({
      method: 'PUT',
      url,
      headers: { authorization: `Bearer ${host1Token}` },
      payload: {
        prices: [{ date: '2027-07-01', priceMinor: '12000' }],
      },
    });

    expect(update.statusCode).toBe(200);
    expect(
      await prisma.nightlyPrice.findUniqueOrThrow({
        where: {
          unitId_date: {
            unitId: host1UnitId,
            date: new Date('2027-07-01T00:00:00.000Z'),
          },
        },
      }),
    ).toMatchObject({ priceMinor: 12000n });

    const duplicateDate = await app.getHttpAdapter()
      .getInstance()
      .inject({
        method: 'PUT',
        url,
        headers: { authorization: `Bearer ${host1Token}` },
        payload: {
          prices: [
            { date: '2027-07-03', priceMinor: '10000' },
            { date: '2027-07-03', priceMinor: '11000' },
          ],
        },
      });

    expect(duplicateDate.statusCode).toBe(400);

    const otherHost = await app.getHttpAdapter()
      .getInstance()
      .inject({
        method: 'PUT',
        url,
        headers: { authorization: `Bearer ${host2Token}` },
        payload: {
          prices: [{ date: '2027-07-04', priceMinor: '10000' }],
        },
      });

    expect(otherHost.statusCode).toBe(404);
  });

  it('rejects overlapping availability blocks with 409', async () => {
    const response = await app.getHttpAdapter().getInstance().inject({
      method: 'POST',
      url: `/host/units/${host1UnitId}/blocks`,
      headers: {
        authorization: `Bearer ${host1Token}`,
      },
      payload: {
        startDate: '2027-06-03',
        endDate: '2027-06-07',
        reason: 'Overlapping block',
      },
    });

    expect(response.statusCode).toBe(409);
  });

  it('rejects a host trying to block another host unit with 404', async () => {
    const response = await app.getHttpAdapter().getInstance().inject({
      method: 'POST',
      url: `/host/units/${host1UnitId}/blocks`,
      headers: {
        authorization: `Bearer ${host2Token}`,
      },
      payload: {
        startDate: '2027-08-01',
        endDate: '2027-08-05',
      },
    });

    expect(response.statusCode).toBe(404);
    expect(response.json().message).toBe(
      'Unit not found or not owned by the current host',
    );
  });

  it('rejects a guest trying to block dates with 403', async () => {
    const response = await app.getHttpAdapter().getInstance().inject({
      method: 'POST',
      url: `/host/units/${host1UnitId}/blocks`,
      headers: {
        authorization: `Bearer ${guestToken}`,
      },
      payload: {
        startDate: '2027-09-01',
        endDate: '2027-09-05',
      },
    });

    expect(response.statusCode).toBe(403);
  });

  it('rejects unauthenticated block requests with 401', async () => {
    const response = await app.getHttpAdapter().getInstance().inject({
      method: 'POST',
      url: `/host/units/${host1UnitId}/blocks`,
      payload: {
        startDate: '2027-09-10',
        endDate: '2027-09-15',
      },
    });

    expect(response.statusCode).toBe(401);
  });

  it('does not allow a host to block dates occupied by an active booking', async () => {
    const booking = await prisma.booking.create({
      data: {
        guestId,
        unitId: host1UnitId,
        checkIn: new Date('2027-07-01T00:00:00.000Z'),
        checkOut: new Date('2027-07-05T00:00:00.000Z'),
        guestCount: 2,
        status: BookingStatus.CONFIRMED,
        nightlyTotalMinor: 10000n,
        cleaningFeeMinor: 0n,
        serviceFeeMinor: 0n,
        totalPriceMinor: 10000n,
        currency: 'EGP',
      },
    });

    bookingIds.push(booking.id);

    const response = await app.getHttpAdapter().getInstance().inject({
      method: 'POST',
      url: `/host/units/${host1UnitId}/blocks`,
      headers: {
        authorization: `Bearer ${host1Token}`,
      },
      payload: {
        startDate: '2027-07-02',
        endDate: '2027-07-04',
      },
    });

    expect(response.statusCode).toBe(409);
  });

  it('returns blocked ranges and nightly prices from unit availability', async () => {
    const prices = [
      ['2027-06-01', 10000n],
      ['2027-06-02', 11000n],
      ['2027-06-03', 12000n],
      ['2027-06-04', 13000n],
    ] as const;

    for (const [date, priceMinor] of prices) {
      await prisma.nightlyPrice.create({
        data: {
          unitId: host1UnitId,
          date: new Date(`${date}T00:00:00.000Z`),
          priceMinor,
        },
      });
    }

    const response = await app.getHttpAdapter().getInstance().inject({
      method: 'GET',
      url: `/units/${host1UnitId}/availability?startDate=${startDate}&endDate=${endDate}`,
    });

    expect(response.statusCode).toBe(200);

    const body = response.json();

    expect(body.unit.id).toBe(host1UnitId);
    expect(body.isAvailable).toBe(false);
    expect(body.pricingComplete).toBe(true);
    expect(body.nightlyPrices).toHaveLength(4);
    expect(body.nightlyPrices[0].date).toBe('2027-06-01');
    expect(body.nightlyPrices[0].priceMinor).toBe('10000');
    expect(
      body.blockedRanges.some(
        (range: { type: string }) => range.type === 'BLOCK',
      ),
    ).toBe(true);
  });

  it('rejects an invalid date range with 400', async () => {
    const response = await app.getHttpAdapter().getInstance().inject({
      method: 'GET',
      url: `/units/${host1UnitId}/availability?startDate=2027-06-10&endDate=2027-06-01`,
    });

    expect(response.statusCode).toBe(400);
  });
});
