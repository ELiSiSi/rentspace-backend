/**
 * Unit tests — Rate-Limiting (Throttler) configuration
 *
 * Verifies that:
 *   1. POST /auth/register carries a tight per-route throttle (5 req / 60 s).
 *   2. POST /auth/login carries a per-route throttle (10 req / 60 s).
 *   3. The global ThrottlerGuard is registered in AppModule so every
 *      endpoint is protected by the default limit (1 000 req / 60 s).
 */
import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard } from '@nestjs/throttler';

import { AuthController } from '../../src/modules/auth/auth.controller';
import { AppModule } from '../../src/app.module';

// The key names emitted by @Throttle({ default: { limit, ttl } })
const THROTTLER_LIMIT_KEY = 'THROTTLER:LIMITdefault';
const THROTTLER_TTL_KEY   = 'THROTTLER:TTLdefault';

function getThrottle(
  proto: object,
  method: string,
): { limit: number; ttl: number } {
  const fn = (proto as Record<string, unknown>)[method] as object;
  return {
    limit: Reflect.getMetadata(THROTTLER_LIMIT_KEY, fn) as number,
    ttl:   Reflect.getMetadata(THROTTLER_TTL_KEY,   fn) as number,
  };
}

describe('Rate-limiting — per-route @Throttle decorators on AuthController', () => {
  it('POST /auth/register: max 5 requests per 60 s', () => {
    const { limit, ttl } = getThrottle(AuthController.prototype, 'register');
    expect(limit).toBe(5);
    expect(ttl).toBe(60_000);
  });

  it('POST /auth/login: max 10 requests per 60 s', () => {
    const { limit, ttl } = getThrottle(AuthController.prototype, 'login');
    expect(limit).toBe(10);
    expect(ttl).toBe(60_000);
  });
});

describe('Rate-limiting — global ThrottlerGuard in AppModule', () => {
  it('AppModule registers ThrottlerGuard as APP_GUARD so all routes are protected', () => {
    type ProviderDef = { provide: unknown; useClass: unknown };
    const providers: ProviderDef[] =
      (Reflect.getMetadata('providers', AppModule) as ProviderDef[]) ?? [];

    const found = providers.some(
      (p) => p?.provide === APP_GUARD && p?.useClass === ThrottlerGuard,
    );

    expect(found).toBe(true);
  });
});
