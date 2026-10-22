import {
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';

import { PrismaService } from '../../database/prisma.service';
import { RedisService } from '../../redis/redis.service';

@Injectable()
export class HealthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  live() {
    return {
      status: 'alive',
      timestamp: new Date().toISOString(),
    };
  }

  async ready() {
    const [database, redis] = await Promise.all([
      this.prisma.$queryRaw`SELECT 1`
        .then(() => 'ok' as const)
        .catch(() => 'down' as const),

      this.redis.ping()
        .then(() => 'ok' as const)
        .catch(() => 'down' as const),
    ]);

    const checks = { database, redis };

    if (database !== 'ok' || redis !== 'ok') {
      throw new ServiceUnavailableException({
        status: 'not_ready',
        checks,
      });
    }

    return {
      status: 'ready',
      checks,
      timestamp: new Date().toISOString(),
    };
  }
}
