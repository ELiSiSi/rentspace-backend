import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

import { RedisService } from '../../src/redis/redis.service';

describe('RedisService startup recovery', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('does not prevent application startup when the initial connection fails', async () => {
    const connect = vi
      .spyOn(Redis.prototype, 'connect')
      .mockRejectedValue(new Error('Redis unavailable'));
    const service = new RedisService(
      new ConfigService({ REDIS_URL: 'redis://127.0.0.1:6379' }),
    );

    await expect(service.onModuleInit()).resolves.toBeUndefined();
    expect(connect).toHaveBeenCalledOnce();

    await service.onModuleDestroy();
  });
});
