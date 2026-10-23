import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';
import { ValidationPipe } from '@nestjs/common';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { ListingStatus, UserRole } from '@prisma/client';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';

import { AppModule } from '../../src/app.module';
import { PrismaService } from '../../src/database/prisma.service';

describe('Quote pricing integration', () => {
  let app: NestFastifyApplication;
  let prisma: PrismaService;
  let unitId: string;
  let hostId: string;
  let guestId: string;
  let propertyId: string;
  let guestToken: string;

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
    const jwtService = app.get(JwtService);
    const configService = app.get(ConfigService);

    const [host, guest] = await Promise.all([
      prisma.user.create({
        data: {
          email: `quote-host-${randomUUID()}@test.dev`,
          fullName: 'Quote Host',
          passwordHash: 'integration-test-only',
          role: UserRole.HOST,
        },
      }),
      prisma.user.create({
        data: {
          email: `quote-guest-${randomUUID()}@test.dev`,
          fullName: 'Quote Guest',
          passwordHash: 'integration-test-only',
          role: UserRole.GUEST,
        },
      }),
    ]);

    hostId = host.id;
    guestId = guest.id;
    guestToken = await jwtService.signAsync(
      { sub: guest.id, email: guest.email, role: guest.role },
      {
        secret: configService.getOrThrow<string>('JWT_ACCESS_SECRET'),
        expiresIn: 900,
      },
    );

    const property = await prisma.property.create({
      data: {
        hostId,
        title: `Quote property ${randomUUID()}`,
        city: 'Cairo',
        address: 'Quote test address',
        status: ListingStatus.PUBLISHED,
        units: {
          create: {
            name: 'Quote unit',
            maxGuests: 3,
            currency: 'EGP',
            cleaningFeeMinor: 5000n,
          },
        },
      },
      include: { units: true },
    });
    propertyId = property.id;
    unitId = property.units[0].id;

    const nightlyPrices: Array<[string, bigint]> = [
      ['2027-07-01', 10000n],
      ['2027-07-02', 12000n],
      ['2027-07-03', 14000n],
      ['2027-07-04', 16000n],
      ['2027-07-05', 18000n],
    ];

    await prisma.nightlyPrice.createMany({
      data: nightlyPrices.map(([date, priceMinor]) => ({
        unitId,
        date: new Date(`${date}T00:00:00.000Z`),
        priceMinor,
      })),
    });
  }, 30000);

  afterAll(async () => {
    try {
      if (unitId) {
        await prisma.booking.deleteMany({ where: { unitId } });
        await prisma.quote.deleteMany({ where: { unitId } });
        await prisma.nightlyPrice.deleteMany({ where: { unitId } });
        await prisma.availabilityBlock.deleteMany({ where: { unitId } });
        await prisma.unit.deleteMany({ where: { id: unitId } });
      }
      if (propertyId) {
        await prisma.property.deleteMany({ where: { id: propertyId } });
      }
      if (guestId) {
        await prisma.idempotencyRecord.deleteMany({
          where: { userId: guestId },
        });
        await prisma.auditEvent.deleteMany({
          where: { actorId: guestId },
        });
      }
      if (hostId || guestId) {
        await prisma.user.deleteMany({
          where: { id: { in: [hostId, guestId].filter(Boolean) } },
        });
      }
    } finally {
      if (app) await app.close();
    }
  }, 30000);

  const quoteRequest = (payload: Record<string, unknown>) =>
    app.getHttpAdapter().getInstance().inject({
      method: 'POST',
      url: '/quotes',
      headers: { authorization: `Bearer ${guestToken}` },
      payload,
    });

  it('calculates a five-night quote from server prices and fees', async () => {
    const response = await quoteRequest({
      unitId,
      checkIn: '2027-07-01',
      checkOut: '2027-07-06',
      guestCount: 2,
    });

    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({
      nights: 5,
      nightlyTotalMinor: '70000',
      cleaningFeeMinor: '5000',
      totalPriceMinor: expect.any(String),
      currency: 'EGP',
    });
    expect(BigInt(response.json().totalPriceMinor)).toBeGreaterThan(75000n);
  });

  it('rejects a stay when even one nightly price is missing', async () => {
    await prisma.nightlyPrice.delete({
      where: {
        unitId_date: {
          unitId,
          date: new Date('2027-07-03T00:00:00.000Z'),
        },
      },
    });

    const response = await quoteRequest({
      unitId,
      checkIn: '2027-07-01',
      checkOut: '2027-07-06',
      guestCount: 2,
    });

    expect(response.statusCode).toBe(409);
  });

  it('rejects guest counts above unit capacity', async () => {
    const response = await quoteRequest({
      unitId,
      checkIn: '2027-07-01',
      checkOut: '2027-07-03',
      guestCount: 4,
    });

    expect(response.statusCode).toBe(400);
  });

  it('rejects client-supplied price fields', async () => {
    const response = await quoteRequest({
      unitId,
      checkIn: '2027-07-01',
      checkOut: '2027-07-03',
      guestCount: 2,
      totalPriceMinor: '1',
    });

    expect(response.statusCode).toBe(400);
  });
});
