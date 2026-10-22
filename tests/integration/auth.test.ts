import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';
import { ValidationPipe } from '@nestjs/common';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { AppModule } from '../../src/app.module';
import { PrismaService } from '../../src/database/prisma.service';

describe('Authentication integration', () => {
  let app: NestFastifyApplication;
  let prisma: PrismaService;

  const email = `auth-integration-${randomUUID()}@test.dev`;
  const password = 'StrongPassword123!';
  const fullName = 'Auth Integration Test';
  let accessToken: string;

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
  }, 20000);

  afterAll(async () => {
    try {
      if (prisma) {
        await prisma.user.deleteMany({ where: { email } });
      }
    } finally {
      if (app) {
        await app.close();
      }
    }
  }, 20000);

  it('registers a guest and returns an access token', async () => {
    const response = await app.getHttpAdapter().getInstance().inject({
      method: 'POST',
      url: '/auth/register',
      payload: { email, password, fullName },
    });

    expect(response.statusCode).toBe(201);

    const body = response.json() as {
      accessToken: string;
      tokenType: string;
      user: {
        email: string;
        fullName: string;
        role: string;
        passwordHash?: string;
      };
    };

    expect(body.accessToken).toBeTruthy();
    expect(body.tokenType).toBe('Bearer');
    expect(body.user.email).toBe(email);
    expect(body.user.fullName).toBe(fullName);
    expect(body.user.role).toBe('GUEST');
    expect(body.user).not.toHaveProperty('passwordHash');

    accessToken = body.accessToken;
  });

  it('rejects registration with an existing email', async () => {
    const response = await app.getHttpAdapter().getInstance().inject({
      method: 'POST',
      url: '/auth/register',
      payload: { email, password, fullName },
    });

    expect(response.statusCode).toBe(409);
  });

  it('logs in with valid credentials', async () => {
    const response = await app.getHttpAdapter().getInstance().inject({
      method: 'POST',
      url: '/auth/login',
      payload: { email, password },
    });

    expect(response.statusCode).toBe(200);

    const body = response.json() as {
      accessToken: string;
      user: { email: string };
    };

    expect(body.accessToken).toBeTruthy();
    expect(body.user.email).toBe(email);
  });

  it('rejects an incorrect password', async () => {
    const response = await app.getHttpAdapter().getInstance().inject({
      method: 'POST',
      url: '/auth/login',
      payload: {
        email,
        password: 'IncorrectPassword123!',
      },
    });

    expect(response.statusCode).toBe(401);
  });

  it('rejects invalid registration input', async () => {
    const response = await app.getHttpAdapter().getInstance().inject({
      method: 'POST',
      url: '/auth/register',
      payload: {
        email: 'invalid-email',
        password: 'short',
        fullName: '',
      },
    });

    expect(response.statusCode).toBe(400);
  });

  it('rejects a password exceeding 72 UTF-8 bytes', async () => {
    const response = await app.getHttpAdapter().getInstance().inject({
      method: 'POST',
      url: '/auth/register',
      payload: {
        email: `long-${randomUUID()}@test.dev`,
        password: 'A'.repeat(73),
        fullName: 'Long Password User',
      },
    });

    expect(response.statusCode).toBe(400);
  });

  it('returns the current user profile with a valid token', async () => {
    const response = await app.getHttpAdapter().getInstance().inject({
      method: 'GET',
      url: '/users/me',
      headers: { authorization: `Bearer ${accessToken}` },
    });

    expect(response.statusCode).toBe(200);

    const body = response.json();
    expect(body.email).toBe(email);
    expect(body.fullName).toBe(fullName);
  });

  it('rejects access to /users/me without a token', async () => {
    const response = await app.getHttpAdapter().getInstance().inject({
      method: 'GET',
      url: '/users/me',
    });

    expect(response.statusCode).toBe(401);
  });
});
