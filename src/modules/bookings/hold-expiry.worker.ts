import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../../database/prisma.service';

const BATCH_SIZE = 500;

interface ExpiredHold {
  id: string;
  guestId: string;
}

@Injectable()
export class HoldExpiryWorker {
  private readonly logger = new Logger(HoldExpiryWorker.name);

  constructor(private readonly prisma: PrismaService) {}

  @Cron('*/30 * * * * *')
  async expireExpiredHolds(): Promise<void> {
    try {
      const expiredCount = await this.prisma.$transaction(
        async (tx) => {
          const expired = await tx.$queryRaw<ExpiredHold[]>`
            WITH candidates AS (
              SELECT "id"
              FROM "bookings"
              WHERE
                "status"::text = 'PENDING_HOLD'
                AND "holdExpiresAt" IS NOT NULL
                AND "holdExpiresAt" <= NOW()
              ORDER BY "holdExpiresAt" ASC
              LIMIT ${BATCH_SIZE}
              FOR UPDATE SKIP LOCKED
            ),
            expired_holds AS (
              UPDATE "bookings" AS booking
              SET
                "status" = 'EXPIRED',
                "holdExpiresAt" = NULL,
                "updatedAt" = NOW()
              FROM candidates
              WHERE
                booking."id" = candidates."id"
                AND booking."status"::text = 'PENDING_HOLD'
                AND booking."holdExpiresAt" <= NOW()
              RETURNING booking."id", booking."guestId"
            )
            SELECT "id", "guestId"
            FROM expired_holds
          `;

          if (expired.length > 0) {
            await tx.auditEvent.createMany({
              data: expired.map((booking) => ({
                actorId: null,
                action: 'BOOKING_HOLD_EXPIRED',
                entityType: 'BOOKING',
                entityId: booking.id,
                metadata: {
                  source: 'hold-expiry-worker',
                  guestId: booking.guestId,
                },
              })),
            });
          }

          return expired.length;
        },
        { timeout: 15000 },
      );

      if (expiredCount > 0) {
        this.logger.log(
          `Expired ${expiredCount} booking hold(s).`,
        );
      }
    } catch (error) {
      this.logger.error(
        'Failed to expire booking holds',
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
