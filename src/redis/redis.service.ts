import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

@Injectable()
export class RedisService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  private readonly client: Redis;

  constructor(private readonly config: ConfigService) {
    this.client = new Redis(
      this.config.getOrThrow<string>('REDIS_URL'),
      {
        lazyConnect: true,
        maxRetriesPerRequest: 1,
        connectTimeout: 1000,
        retryStrategy: (attempt) => Math.min(attempt * 500, 5000),
      },
    );

    this.client.on('ready', () => {
      this.logger.log('Redis connection is ready.');
    });
    this.client.on('end', () => {
      this.logger.warn('Redis connection ended.');
    });
    this.client.on('error', (error: Error) => {
      this.logger.warn(`Redis connection error: ${error.message}`);
    });
  }

  async onModuleInit(): Promise<void> {
    try {
      await this.client.connect();
    } catch (error) {
      this.logger.warn(
        'Redis is unavailable during startup; cache operations will use the database fallback.',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.client.status === 'ready') {
      await this.client.quit();
    } else {
      this.client.disconnect();
    }
  }

  async ping(): Promise<string> {
    return this.client.ping();
  }

  async get(key: string): Promise<string | null> {
    return this.client.get(key);
  }

  async setWithTtl(
    key: string,
    value: string,
    ttlSeconds: number,
  ): Promise<void> {
    await this.client.set(key, value, 'EX', ttlSeconds);
  }

  async increment(key: string): Promise<number> {
    return this.client.incr(key);
  }

  async incrementWithTtl(
    key: string,
    ttlSeconds: number,
  ): Promise<number> {
    if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds < 1) {
      throw new Error('ttlSeconds must be a positive integer.');
    }

    const script = [
      "local count = redis.call('INCR', KEYS[1])",
      "if count == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end",
      "return count",
    ].join('\n');

    const result = await this.client.eval(
      script,
      1,
      key,
      String(ttlSeconds),
    );

    return Number(result);
  }

  async setIfAbsent(
    key: string,
    value: string,
  ): Promise<boolean> {
    const result = await this.client.set(key, value, 'NX');
    return result === 'OK';
  }
}
