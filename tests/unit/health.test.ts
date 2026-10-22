import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { ServiceUnavailableException } from '@nestjs/common';

import { HealthService } from '../../src/modules/health/health.service';
import { PrismaService } from '../../src/database/prisma.service';
import { RedisService } from '../../src/redis/redis.service';

describe('HealthService', () => {
  let service: HealthService;

  let queryRaw: ReturnType<typeof vi.fn>;
  let ping: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    queryRaw = vi.fn().mockResolvedValue([{ result: 1 }]);
    ping = vi.fn().mockResolvedValue('PONG');

    service = new HealthService(
      { $queryRaw: queryRaw } as unknown as PrismaService,
      { ping } as unknown as RedisService,
    );
  });

  it('returns alive status without checking dependencies', () => {
    expect(service.live()).toMatchObject({
      status: 'alive',
    });

    expect(queryRaw).not.toHaveBeenCalled();
    expect(ping).not.toHaveBeenCalled();
  });

  it('returns ready when PostgreSQL and Redis are available', async () => {
    await expect(service.ready()).resolves.toMatchObject({
      status: 'ready',
      checks: {
        database: 'ok',
        redis: 'ok',
      },
    });
  });

  it('returns unavailable when PostgreSQL fails', async () => {
    queryRaw.mockRejectedValueOnce(new Error('Database unavailable'));

    await expect(service.ready()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('returns unavailable when Redis fails', async () => {
    ping.mockRejectedValueOnce(new Error('Redis unavailable'));

    await expect(service.ready()).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });
});
