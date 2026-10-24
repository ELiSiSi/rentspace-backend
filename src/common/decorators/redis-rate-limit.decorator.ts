import { SetMetadata } from '@nestjs/common';

export const REDIS_RATE_LIMIT_POLICY = 'redis-rate-limit-policy';

export interface RedisRateLimitOptions {
  bucket: string;
  limit: number;
  windowSeconds: number;
  ipLimit?: number;
  keyByEmail?: boolean;
}

export function RedisRateLimit(options: RedisRateLimitOptions) {
  return SetMetadata(REDIS_RATE_LIMIT_POLICY, options);
}
