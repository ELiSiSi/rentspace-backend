import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { createHash } from 'node:crypto';
import { RedisService } from '../../redis/redis.service';
import {
  REDIS_RATE_LIMIT_POLICY,
  RedisRateLimitOptions,
} from '../decorators/redis-rate-limit.decorator';

interface RateLimitRequest {
  ip?: string;
  socket?: { remoteAddress?: string };
  body?: unknown;
}

@Injectable()
export class RedisRateLimitGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly redis: RedisService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const policy =
      this.reflector.getAllAndOverride<RedisRateLimitOptions>(
        REDIS_RATE_LIMIT_POLICY,
        [context.getHandler(), context.getClass()],
      );

    if (!policy) return true;

    const request =
      context.switchToHttp().getRequest<RateLimitRequest>();

    // Do not trust X-Forwarded-For directly. Fastify's request.ip
    // is used; configure trusted proxies explicitly if required.
    const ip = (
      request.ip ||
      request.socket?.remoteAddress ||
      'unknown'
    ).slice(0, 128);

    const identities: Array<{
      kind: string;
      value: string;
      limit: number;
    }> = [
      {
        kind: 'ip',
        value: ip,
        limit: policy.ipLimit ?? policy.limit,
      },
    ];

    if (policy.keyByEmail) {
      const body =
        typeof request.body === 'object' && request.body !== null
          ? (request.body as Record<string, unknown>)
          : {};

      const email = body.email;

      if (typeof email === 'string' && email.length <= 254) {
        identities.push({
          kind: 'email',
          value: email.trim().toLowerCase(),
          limit: policy.limit,
        });
      }
    }

    let counters: Array<{ count: number; limit: number }>;

    try {
      counters = await Promise.all(
        identities.map(async (identity) => {
          const digest = createHash('sha256')
            .update(`${identity.kind}:${identity.value}`)
            .digest('hex');

          const key = `rate-limit:v1:${policy.bucket}:${digest}`;

          const count = await this.redis.incrementWithTtl(
            key,
            policy.windowSeconds,
          );

          return { count, limit: identity.limit };
        }),
      );
    } catch {
      // Fail closed for endpoints protected by this guard.
      throw new ServiceUnavailableException(
        'Rate limiting service is temporarily unavailable.',
      );
    }

    if (counters.some(({ count, limit }) => count > limit)) {
      throw new HttpException(
        'Too many requests. Please try again later.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    return true;
  }
}
