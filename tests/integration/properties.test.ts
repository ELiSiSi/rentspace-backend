import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Test } from '@nestjs/testing';
import { ValidationPipe } from '@nestjs/common';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { UserRole, ListingStatus } from '@prisma/client';
import { hash } from 'bcryptjs';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { AppModule } from '../../src/app.module';
import { PrismaService } from '../../src/database/prisma.service';
import { RedisService } from '../../src/redis/redis.service';

describe('Properties integration', () => {
  let app: NestFastifyApplication;
  let prisma: PrismaService;
  let redisService: RedisService;
  let jwtService: JwtService;
  let configService: ConfigService;
  let host1Token: string;
  let host1Id: string;
  let host2Token: string;
  let guestToken: string;
  let adminToken: string;
  let testPropertyId: string;

  const userIdsToCleanup: string[] = [];

  const createTestUser = async (role: UserRole) => {
    const email = `test-${role.toLowerCase()}-${randomUUID()}@test.dev`;
    const passwordHash = await hash('StrongPassword123!', 10);

    const user = await prisma.user.create({
      data: {
        email,
        fullName: `${role} Tester`,
        passwordHash,
        role,
      },
    });

    userIdsToCleanup.push(user.id);

    const token = await jwtService.signAsync(
      { sub: user.id, email: user.email, role: user.role },
      {
        secret: configService.getOrThrow<string>('JWT_ACCESS_SECRET'),
        expiresIn: 900,
      },
    );

    return { user, token };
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
    redisService = app.get(RedisService);
    jwtService = app.get(JwtService);
    configService = app.get(ConfigService);

    await prisma.amenity.upsert({
      where: { slug: 'wifi' },
      update: { name: 'Wi-Fi' },
      create: { slug: 'wifi', name: 'Wi-Fi' },
    });

    const host1 = await createTestUser(UserRole.HOST);
    host1Id = host1.user.id;
    host1Token = host1.token;

    const host2 = await createTestUser(UserRole.HOST);
    host2Token = host2.token;

    const guest = await createTestUser(UserRole.GUEST);
    guestToken = guest.token;

    const admin = await createTestUser(UserRole.ADMIN);
    adminToken = admin.token;
  }, 25000);

  afterAll(async () => {
    try {
      if (testPropertyId) {
        await prisma.auditEvent.deleteMany({
          where: { entityId: testPropertyId },
        });

        await prisma.property.deleteMany({
          where: { id: testPropertyId },
        });
      }

      if (userIdsToCleanup.length > 0) {
        await prisma.user.deleteMany({
          where: { id: { in: userIdsToCleanup } },
        });
      }
    } finally {
      if (app) {
        await app.close();
      }
    }
  }, 25000);

  it('allows a HOST to create a property with DRAFT status', async () => {
    const res = await app.getHttpAdapter().getInstance().inject({
      method: 'POST',
      url: '/host/properties',
      headers: { authorization: `Bearer ${host1Token}` },
      payload: {
        title: 'Luxury Nile Villa',
        city: 'Cairo',
        address: 'Zamalek, Nile St.',
        description: 'Breathtaking view',
        imageUrls: ['https://images.example.test/nile-villa.jpg'],
        amenitySlugs: ['wifi'],
      },
    });

    expect(res.statusCode).toBe(201);

    const body = res.json();
    expect(body.id).toBeTruthy();
    expect(body.status).toBe(ListingStatus.DRAFT);
    expect(body.hostId).toBe(host1Id);
    expect(body.images).toHaveLength(1);
    expect(body.images[0].url).toBe(
      'https://images.example.test/nile-villa.jpg',
    );
    expect(body.amenities[0].amenity.slug).toBe('wifi');

    testPropertyId = body.id;
  });

  it('rejects a GUEST trying to create a property with 403', async () => {
    const res = await app.getHttpAdapter().getInstance().inject({
      method: 'POST',
      url: '/host/properties',
      headers: { authorization: `Bearer ${guestToken}` },
      payload: {
        title: 'Guest Attempt',
        city: 'Giza',
        address: 'Pyramids St.',
      },
    });

    expect(res.statusCode).toBe(403);
  });

  it('rejects unauthenticated property creation with 401', async () => {
    const res = await app.getHttpAdapter().getInstance().inject({
      method: 'POST',
      url: '/host/properties',
      payload: {
        title: 'No Auth Villa',
        city: 'Alexandria',
        address: 'Corniche',
      },
    });

    expect(res.statusCode).toBe(401);
  });

  it('allows the owner HOST to update their property', async () => {
    const res = await app.getHttpAdapter().getInstance().inject({
      method: 'PATCH',
      url: `/host/properties/${testPropertyId}`,
      headers: { authorization: `Bearer ${host1Token}` },
      payload: {
        title: 'Luxury Nile Villa - Updated',
      },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().title).toBe('Luxury Nile Villa - Updated');
  });

  it('prevents another HOST from updating the property', async () => {
    const res = await app.getHttpAdapter().getInstance().inject({
      method: 'PATCH',
      url: `/host/properties/${testPropertyId}`,
      headers: { authorization: `Bearer ${host2Token}` },
      payload: {
        title: 'Malicious Update',
      },
    });

    expect(res.statusCode).toBe(404);
  });

  it('lets the owner replace property images and amenities', async () => {
    const res = await app.getHttpAdapter().getInstance().inject({
      method: 'PATCH',
      url: `/host/properties/${testPropertyId}`,
      headers: { authorization: `Bearer ${host1Token}` },
      payload: {
        imageUrls: ['https://images.example.test/updated-villa.jpg'],
        amenitySlugs: [],
      },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().images).toHaveLength(1);
    expect(res.json().images[0].url).toBe(
      'https://images.example.test/updated-villa.jpg',
    );
    expect(res.json().amenities).toHaveLength(0);
  });

  it('rejects unknown amenity slugs without creating a property', async () => {
    const res = await app.getHttpAdapter().getInstance().inject({
      method: 'POST',
      url: '/host/properties',
      headers: { authorization: `Bearer ${host1Token}` },
      payload: {
        title: 'Unknown Amenity Test',
        city: 'Cairo',
        address: 'Test address',
        amenitySlugs: ['not-in-catalog'],
      },
    });

    expect(res.statusCode).toBe(400);
    expect(
      await prisma.property.count({
        where: { hostId: host1Id, title: 'Unknown Amenity Test' },
      }),
    ).toBe(0);
  });

  it('rejects non-admin users trying to publish a property with 403', async () => {
    const res = await app.getHttpAdapter().getInstance().inject({
      method: 'PATCH',
      url: `/admin/properties/${testPropertyId}/status`,
      headers: { authorization: `Bearer ${host1Token}` },
      payload: { status: 'PUBLISHED' },
    });

    expect(res.statusCode).toBe(403);
  });

  it('allows an ADMIN to publish the property and creates an AuditEvent', async () => {
    const res = await app.getHttpAdapter().getInstance().inject({
      method: 'PATCH',
      url: `/admin/properties/${testPropertyId}/status`,
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { status: 'PUBLISHED' },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe(ListingStatus.PUBLISHED);

    const audit = await prisma.auditEvent.findFirst({
      where: {
        entityId: testPropertyId,
        action: 'PROPERTY_PUBLISHED',
      },
    });

    expect(audit).toBeTruthy();
  });

  it('returns published properties through public GET /properties', async () => {
    const res = await app.getHttpAdapter().getInstance().inject({
      method: 'GET',
      url: '/properties?city=Cairo',
    });

    expect(res.statusCode).toBe(200);

    const body = res.json();
    expect(Array.isArray(body.items)).toBe(true);

    const found = body.items.find(
      (property: { id: string }) => property.id === testPropertyId,
    );

    expect(found).toBeTruthy();
    expect(found.status).toBe(ListingStatus.PUBLISHED);
  });

  it('returns a published property through public GET /properties/:id', async () => {
    const res = await app.getHttpAdapter().getInstance().inject({
      method: 'GET',
      url: `/properties/${testPropertyId}`,
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().id).toBe(testPropertyId);
    expect(res.json().status).toBe(ListingStatus.PUBLISHED);
  });

  it('uses Redis cache for repeated property searches', async () => {
    const city = `cache-${randomUUID()}`;
    const setSpy = vi.spyOn(redisService, 'setWithTtl');

    try {
      const url = `/properties?city=${encodeURIComponent(city)}&limit=7`;

      const first = await app.getHttpAdapter().getInstance().inject({
        method: 'GET',
        url,
      });

      const second = await app.getHttpAdapter().getInstance().inject({
        method: 'GET',
        url,
      });

      expect(first.statusCode).toBe(200);
      expect(second.statusCode).toBe(200);
      expect(second.json()).toEqual(first.json());
      expect(setSpy).toHaveBeenCalledTimes(1);
      expect(setSpy).toHaveBeenCalledWith(
        expect.stringContaining('properties:search:v'),
        expect.any(String),
        60,
      );
    } finally {
      setSpy.mockRestore();
    }
  });

  it('invalidates cached search results after a host updates a property', async () => {
    const updatedTitle = `Luxury Nile Villa - Cache ${randomUUID()}`;

    const update = await app.getHttpAdapter().getInstance().inject({
      method: 'PATCH',
      url: `/host/properties/${testPropertyId}`,
      headers: { authorization: `Bearer ${host1Token}` },
      payload: { title: updatedTitle },
    });

    expect(update.statusCode).toBe(200);

    const search = await app.getHttpAdapter().getInstance().inject({
      method: 'GET',
      url: '/properties?city=Cairo',
    });

    expect(search.statusCode).toBe(200);

    const found = search.json().items.find(
      (property: { id: string }) => property.id === testPropertyId,
    );

    expect(found).toBeTruthy();
    expect(found.title).toBe(updatedTitle);
  });
});
