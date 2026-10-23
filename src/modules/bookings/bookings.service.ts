import { createHash } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  BookingStatus,
  ListingStatus,
  PaymentAttemptStatus,
  Prisma,
  QuoteStatus,
} from '@prisma/client';

import { PrismaService } from '../../database/prisma.service';
import { CreateQuoteDto } from './dto/create-quote.dto';
import { CreateHoldDto } from './dto/create-hold.dto';
import { ConfirmMockPaymentDto } from './dto/confirm-mock-payment.dto';
import {
  AdminBookingQueryDto,
  BookingListQueryDto,
} from './dto/booking-list-query.dto';

const DAY_MS = 24 * 60 * 60 * 1000;
const QUOTE_TTL_MS = 15 * 60 * 1000;
const HOLD_TTL_MS = 5 * 60 * 1000;
const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

const HOLD_OPERATION = 'CREATE_BOOKING_HOLD';

@Injectable()
export class BookingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly configService: ConfigService,
  ) {}

  async createQuote(userId: string, dto: CreateQuoteDto) {
    const checkIn = this.parseDate(dto.checkIn, 'checkIn');
    const checkOut = this.parseDate(dto.checkOut, 'checkOut');

    if (checkOut.getTime() <= checkIn.getTime()) {
      throw new BadRequestException(
        'checkOut must be later than checkIn',
      );
    }

    if (checkIn.getTime() < this.startOfToday().getTime()) {
      throw new BadRequestException(
        'checkIn cannot be in the past',
      );
    }

    const nights =
      (checkOut.getTime() - checkIn.getTime()) / DAY_MS;

    if (!Number.isInteger(nights) || nights < 1 || nights > 365) {
      throw new BadRequestException(
        'Stay must be between 1 and 365 nights',
      );
    }

    const unit = await this.prisma.unit.findFirst({
      where: {
        id: dto.unitId,
        isActive: true,
        property: { status: ListingStatus.PUBLISHED },
      },
      select: {
        id: true,
        maxGuests: true,
        currency: true,
        cleaningFeeMinor: true,
      },
    });

    if (!unit) {
      throw new NotFoundException('Available unit not found');
    }

    if (dto.guestCount > unit.maxGuests) {
      throw new BadRequestException(
        'Guest count exceeds the unit capacity',
      );
    }

    const now = new Date();

    await this.prisma.booking.updateMany({
      where: {
        unitId: unit.id,
        status: BookingStatus.PENDING_HOLD,
        holdExpiresAt: { lte: now },
        checkIn: { lt: checkOut },
        checkOut: { gt: checkIn },
      },
      data: { status: BookingStatus.EXPIRED },
    });

    const [blocks, bookings, nightlyPrices] = await Promise.all([
      this.prisma.availabilityBlock.findMany({
        where: {
          unitId: unit.id,
          startDate: { lt: checkOut },
          endDate: { gt: checkIn },
        },
        select: { id: true },
        take: 1,
      }),
      this.prisma.booking.findMany({
        where: {
          unitId: unit.id,
          checkIn: { lt: checkOut },
          checkOut: { gt: checkIn },
          OR: [
            { status: BookingStatus.CONFIRMED },
            { status: BookingStatus.AWAITING_PAYMENT },
            {
              status: BookingStatus.PENDING_HOLD,
              holdExpiresAt: { gt: now },
            },
          ],
        },
        select: { id: true },
        take: 1,
      }),
      this.prisma.nightlyPrice.findMany({
        where: {
          unitId: unit.id,
          date: { gte: checkIn, lt: checkOut },
        },
        orderBy: { date: 'asc' },
        select: { date: true, priceMinor: true },
      }),
    ]);

    if (blocks.length > 0 || bookings.length > 0) {
      throw new ConflictException(
        'The unit is not available for the requested dates',
      );
    }

    if (nightlyPrices.length !== nights) {
      throw new ConflictException(
        'Nightly prices are missing for one or more requested dates',
      );
    }

    let nightlyTotalMinor = 0n;

    for (let index = 0; index < nights; index++) {
      const expectedDate = checkIn.getTime() + index * DAY_MS;
      const actualDate = nightlyPrices[index]?.date.getTime();

      if (actualDate !== expectedDate) {
        throw new ConflictException(
          'Nightly prices are missing for one or more requested dates',
        );
      }

      if (nightlyPrices[index].priceMinor < 0n) {
        throw new ConflictException(
          'Invalid nightly price configuration',
        );
      }

      nightlyTotalMinor += nightlyPrices[index].priceMinor;
    }

    const rawFeeBps = this.configService.get<string | number>(
      'BOOKING_SERVICE_FEE_BPS',
      0,
    );
    const feeBps = Number(rawFeeBps);

    if (!Number.isInteger(feeBps) || feeBps < 0 || feeBps > 10000) {
      throw new BadRequestException(
        'BOOKING_SERVICE_FEE_BPS must be between 0 and 10000',
      );
    }

    const cleaningFeeMinor = unit.cleaningFeeMinor;
    const serviceFeeMinor =
      ((nightlyTotalMinor + cleaningFeeMinor) * BigInt(feeBps)) /
      10000n;
    const totalPriceMinor =
      nightlyTotalMinor + cleaningFeeMinor + serviceFeeMinor;

    const quote = await this.prisma.quote.create({
      data: {
        userId,
        unitId: unit.id,
        checkIn,
        checkOut,
        guestCount: dto.guestCount,
        nightlyTotalMinor,
        cleaningFeeMinor,
        serviceFeeMinor,
        totalPriceMinor,
        currency: unit.currency,
        status: QuoteStatus.OPEN,
        expiresAt: new Date(Date.now() + QUOTE_TTL_MS),
      },
    });

    return {
      id: quote.id,
      unitId: quote.unitId,
      checkIn: dto.checkIn,
      checkOut: dto.checkOut,
      guestCount: quote.guestCount,
      nights,
      nightlyTotalMinor: quote.nightlyTotalMinor.toString(),
      cleaningFeeMinor: quote.cleaningFeeMinor.toString(),
      serviceFeeMinor: quote.serviceFeeMinor.toString(),
      totalPriceMinor: quote.totalPriceMinor.toString(),
      currency: quote.currency,
      status: quote.status,
      expiresAt: quote.expiresAt.toISOString(),
    };
  }

  async createHold(
    userId: string,
    dto: CreateHoldDto,
    rawIdempotencyKey: string | undefined,
  ) {
    const key = rawIdempotencyKey?.trim();

    if (!key || key.length > 255) {
      throw new BadRequestException(
        'A valid Idempotency-Key header is required',
      );
    }

    const operation = HOLD_OPERATION;
    const requestHash = createHash('sha256')
      .update(JSON.stringify(dto))
      .digest('hex');

    const existing = await this.prisma.idempotencyRecord.findUnique({
      where: {
        userId_operation_key: { userId, operation, key },
      },
    });

    if (existing && existing.expiresAt && existing.expiresAt > new Date()) {
      return this.replayIdempotency(existing, requestHash);
    }

    try {
      return await this.prisma.$transaction(async (tx) => {
        const now = new Date();

        await tx.idempotencyRecord.deleteMany({
          where: {
            userId,
            operation,
            key,
            expiresAt: { lte: now },
          },
        });

        await tx.idempotencyRecord.create({
          data: {
            userId,
            operation,
            key,
            requestHash,
            expiresAt: new Date(now.getTime() + IDEMPOTENCY_TTL_MS),
          },
        });

        // First lookup prevents revealing a quote owned by another user.
        const initialQuote = await tx.quote.findFirst({
          where: {
            id: dto.quoteId,
            userId,
          },
          select: {
            id: true,
            unitId: true,
          },
        });

        if (!initialQuote) {
          throw new NotFoundException('Quote not found');
        }

        // Serialize hold creation and date blocking for this unit.
        const lockedUnits = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id"
          FROM "units"
          WHERE "id" = ${initialQuote.unitId}
          FOR UPDATE
        `;

        if (lockedUnits.length === 0) {
          throw new NotFoundException('Unit not found');
        }

        // Re-read after locking, so competing requests cannot consume
        // the same quote based on stale state.
        const quote = await tx.quote.findFirst({
          where: {
            id: dto.quoteId,
            userId,
          },
          include: {
            unit: {
              include: {
                property: {
                  select: { status: true },
                },
              },
            },
          },
        });

        if (!quote) {
          throw new NotFoundException('Quote not found');
        }

        const transactionNow = new Date();

        if (
          quote.status !== QuoteStatus.OPEN ||
          quote.usedAt !== null ||
          quote.expiresAt <= transactionNow
        ) {
          throw new ConflictException(
            'Quote is expired or has already been used',
          );
        }

        if (
          !quote.unit.isActive ||
          quote.unit.property.status !== ListingStatus.PUBLISHED
        ) {
          throw new ConflictException(
            'The unit is no longer available for booking',
          );
        }

        if (quote.guestCount > quote.unit.maxGuests) {
          throw new ConflictException(
            'Guest count exceeds the unit capacity',
          );
        }

        await tx.booking.updateMany({
          where: {
            unitId: quote.unitId,
            status: BookingStatus.PENDING_HOLD,
            holdExpiresAt: { lte: transactionNow },
            checkIn: { lt: quote.checkOut },
            checkOut: { gt: quote.checkIn },
          },
          data: { status: BookingStatus.EXPIRED },
        });

        const [block, activeBooking] = await Promise.all([
          tx.availabilityBlock.findFirst({
            where: {
              unitId: quote.unitId,
              startDate: { lt: quote.checkOut },
              endDate: { gt: quote.checkIn },
            },
            select: { id: true },
          }),
          tx.booking.findFirst({
            where: {
              unitId: quote.unitId,
              checkIn: { lt: quote.checkOut },
              checkOut: { gt: quote.checkIn },
              OR: [
                { status: BookingStatus.CONFIRMED },
                { status: BookingStatus.AWAITING_PAYMENT },
                {
                  status: BookingStatus.PENDING_HOLD,
                  holdExpiresAt: { gt: transactionNow },
                },
              ],
            },
            select: { id: true },
          }),
        ]);

        if (block || activeBooking) {
          throw new ConflictException(
            'The unit is not available for the requested dates',
          );
        }

        // Conditional update consumes the quote only once.
        const consumed = await tx.quote.updateMany({
          where: {
            id: quote.id,
            userId,
            status: QuoteStatus.OPEN,
            usedAt: null,
            expiresAt: { gt: transactionNow },
          },
          data: {
            status: QuoteStatus.USED,
            usedAt: transactionNow,
          },
        });

        if (consumed.count !== 1) {
          throw new ConflictException(
            'Quote is expired or has already been used',
          );
        }

        const holdExpiresAt = new Date(
          transactionNow.getTime() + HOLD_TTL_MS,
        );

        const booking = await tx.booking.create({
          data: {
            guestId: userId,
            unitId: quote.unitId,
            quoteId: quote.id,
            checkIn: quote.checkIn,
            checkOut: quote.checkOut,
            guestCount: quote.guestCount,
            status: BookingStatus.PENDING_HOLD,
            holdExpiresAt,
            nightlyTotalMinor: quote.nightlyTotalMinor,
            cleaningFeeMinor: quote.cleaningFeeMinor,
            serviceFeeMinor: quote.serviceFeeMinor,
            totalPriceMinor: quote.totalPriceMinor,
            currency: quote.currency,
          },
        });

        const response = {
          id: booking.id,
          quoteId: quote.id,
          unitId: booking.unitId,
          checkIn: this.formatDate(booking.checkIn),
          checkOut: this.formatDate(booking.checkOut),
          guestCount: booking.guestCount,
          status: booking.status,
          holdExpiresAt: holdExpiresAt.toISOString(),
          nightlyTotalMinor: booking.nightlyTotalMinor.toString(),
          cleaningFeeMinor: booking.cleaningFeeMinor.toString(),
          serviceFeeMinor: booking.serviceFeeMinor.toString(),
          totalPriceMinor: booking.totalPriceMinor.toString(),
          currency: booking.currency,
          createdAt: booking.createdAt.toISOString(),
        };

        await tx.auditEvent.create({
          data: {
            actorId: userId,
            action: 'BOOKING_HOLD_CREATED',
            entityType: 'BOOKING',
            entityId: booking.id,
            metadata: {
              quoteId: quote.id,
              holdExpiresAt: holdExpiresAt.toISOString(),
            },
          },
        });

        await tx.idempotencyRecord.update({
          where: {
            userId_operation_key: { userId, operation, key },
          },
          data: {
            responseStatus: 201,
            responseBody: response as Prisma.InputJsonValue,
          },
        });

        return response;
      });
    } catch (error) {
      if (this.isBookingConflictError(error)) {
        throw new ConflictException(
          'The unit is not available for the requested dates',
        );
      }

      if (this.isPrismaErrorCode(error, 'P2002')) {
        // A concurrent request may have committed the same idempotency key.
        const record = await this.prisma.idempotencyRecord.findUnique({
          where: {
            userId_operation_key: { userId, operation, key },
          },
        });

        if (record) {
          return this.replayIdempotency(record, requestHash);
        }

        throw new ConflictException(
          'The quote has already been used or a booking conflict occurred',
        );
      }

      throw error;
    }
  }

  async confirmMockPayment(
    userId: string,
    dto: ConfirmMockPaymentDto,
    rawIdempotencyKey: string | undefined,
  ) {
    const key = rawIdempotencyKey?.trim();

    if (!key || key.length > 255) {
      throw new BadRequestException(
        'A valid Idempotency-Key header is required',
      );
    }

    const operation = 'CONFIRM_MOCK_PAYMENT';
    const requestHash = createHash('sha256')
      .update(JSON.stringify(dto))
      .digest('hex');

    const existing = await this.prisma.idempotencyRecord.findUnique({
      where: {
        userId_operation_key: { userId, operation, key },
      },
    });

    if (existing && existing.expiresAt && existing.expiresAt > new Date()) {
      return this.replayIdempotency(existing, requestHash);
    }

    try {
      const outcome = await this.prisma.$transaction(async (tx) => {
        const now = new Date();

        await tx.idempotencyRecord.deleteMany({
          where: {
            userId,
            operation,
            key,
            expiresAt: { lte: now },
          },
        });

        await tx.idempotencyRecord.create({
          data: {
            userId,
            operation,
            key,
            requestHash,
            expiresAt: new Date(now.getTime() + IDEMPOTENCY_TTL_MS),
          },
        });

        const initialBooking = await tx.booking.findFirst({
          where: {
            id: dto.bookingId,
            guestId: userId,
          },
          select: {
            id: true,
            unitId: true,
          },
        });

        if (!initialBooking) {
          throw new NotFoundException('Booking not found');
        }

        // Use the same unit-level lock as hold creation and date blocking.
        const lockedUnits = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id"
          FROM "units"
          WHERE "id" = ${initialBooking.unitId}
          FOR UPDATE
        `;

        if (lockedUnits.length === 0) {
          throw new NotFoundException('Booking not found');
        }

        const booking = await tx.booking.findFirst({
          where: {
            id: dto.bookingId,
            guestId: userId,
          },
        });

        if (!booking) {
          throw new NotFoundException('Booking not found');
        }

        const checkedAt = new Date();
        const holdExpired =
          booking.status === BookingStatus.EXPIRED ||
          (
            booking.status === BookingStatus.PENDING_HOLD &&
            booking.holdExpiresAt !== null &&
            booking.holdExpiresAt <= checkedAt
          );

        if (holdExpired) {
          await tx.booking.updateMany({
            where: {
              id: booking.id,
              guestId: userId,
              status: BookingStatus.PENDING_HOLD,
              holdExpiresAt: { lte: checkedAt },
            },
            data: {
              status: BookingStatus.EXPIRED,
            },
          });

          const priorAttempt = await tx.paymentAttempt.findUnique({
            where: {
              bookingId_idempotencyKey: {
                bookingId: booking.id,
                idempotencyKey: key,
              },
            },
          });

          if (priorAttempt) {
            await tx.paymentAttempt.update({
              where: { id: priorAttempt.id },
              data: {
                status: PaymentAttemptStatus.FAILED,
                result: {
                  provider: 'mock',
                  outcome: 'FAILED',
                  reason: 'HOLD_EXPIRED',
                },
              },
            });
          } else {
            await tx.paymentAttempt.create({
              data: {
                bookingId: booking.id,
                status: PaymentAttemptStatus.FAILED,
                amountMinor: booking.totalPriceMinor,
                currency: booking.currency,
                idempotencyKey: key,
                result: {
                  provider: 'mock',
                  outcome: 'FAILED',
                  reason: 'HOLD_EXPIRED',
                },
              },
            });
          }

          // Do not persist a success-shaped idempotency response for expiry.
          await tx.idempotencyRecord.delete({
            where: {
              userId_operation_key: { userId, operation, key },
            },
          });

          return { expired: true as const };
        }

        if (
          booking.status !== BookingStatus.PENDING_HOLD ||
          booking.holdExpiresAt === null
        ) {
          throw new ConflictException(
            'Booking is not an active pending hold',
          );
        }

        const attempt = await tx.paymentAttempt.create({
          data: {
            bookingId: booking.id,
            status: PaymentAttemptStatus.INITIATED,
            amountMinor: booking.totalPriceMinor,
            currency: booking.currency,
            idempotencyKey: key,
            result: {
              provider: 'mock',
              outcome: 'INITIATED',
            },
          },
        });

        if (dto.outcome === 'FAILED') {
          const failedAt = new Date();
          const failedBooking = await tx.booking.updateMany({
            where: {
              id: booking.id,
              guestId: userId,
              status: BookingStatus.PENDING_HOLD,
              holdExpiresAt: { gt: failedAt },
            },
            data: {
              status: BookingStatus.PAYMENT_FAILED,
              holdExpiresAt: null,
            },
          });

          if (failedBooking.count !== 1) {
            throw new ConflictException(
              'Booking state changed before payment failure was recorded',
            );
          }

          await tx.paymentAttempt.update({
            where: { id: attempt.id },
            data: {
              status: PaymentAttemptStatus.FAILED,
              result: {
                provider: 'mock',
                outcome: 'FAILED',
                reason: 'MOCK_PAYMENT_DECLINED',
              },
            },
          });

          const response = {
            bookingId: booking.id,
            status: BookingStatus.PAYMENT_FAILED,
            paymentAttemptId: attempt.id,
            paymentStatus: PaymentAttemptStatus.FAILED,
            totalPriceMinor: booking.totalPriceMinor.toString(),
            currency: booking.currency,
            failedAt: failedAt.toISOString(),
          };

          await tx.auditEvent.create({
            data: {
              actorId: userId,
              action: 'MOCK_PAYMENT_FAILED',
              entityType: 'BOOKING',
              entityId: booking.id,
              metadata: {
                paymentAttemptId: attempt.id,
                amountMinor: booking.totalPriceMinor.toString(),
                currency: booking.currency,
              },
            },
          });

          await tx.idempotencyRecord.update({
            where: {
              userId_operation_key: { userId, operation, key },
            },
            data: {
              responseStatus: 200,
              responseBody: response as Prisma.InputJsonValue,
            },
          });

          return {
            expired: false as const,
            response,
          };
        }

        // Evaluate hold expiry again immediately before confirmation.
        const confirmAt = new Date();

        const changed = await tx.booking.updateMany({
          where: {
            id: booking.id,
            guestId: userId,
            status: BookingStatus.PENDING_HOLD,
            holdExpiresAt: { gt: confirmAt },
          },
          data: {
            status: BookingStatus.CONFIRMED,
            confirmedAt: confirmAt,
            holdExpiresAt: null,
          },
        });

        if (changed.count !== 1) {
          const latest = await tx.booking.findUnique({
            where: { id: booking.id },
          });

          const expiredDuringPayment =
            latest?.status === BookingStatus.EXPIRED ||
            (
              latest?.status === BookingStatus.PENDING_HOLD &&
              latest.holdExpiresAt !== null &&
              latest.holdExpiresAt <= new Date()
            );

          if (expiredDuringPayment) {
            await tx.booking.updateMany({
              where: {
                id: booking.id,
                guestId: userId,
                status: BookingStatus.PENDING_HOLD,
                holdExpiresAt: { lte: new Date() },
              },
              data: { status: BookingStatus.EXPIRED },
            });

            await tx.paymentAttempt.update({
              where: { id: attempt.id },
              data: {
                status: PaymentAttemptStatus.FAILED,
                result: {
                  provider: 'mock',
                  outcome: 'FAILED',
                  reason: 'HOLD_EXPIRED',
                },
              },
            });

            await tx.idempotencyRecord.delete({
              where: {
                userId_operation_key: { userId, operation, key },
              },
            });

            return { expired: true as const };
          }

          throw new ConflictException(
            'Booking state changed before payment confirmation',
          );
        }

        await tx.paymentAttempt.update({
          where: { id: attempt.id },
          data: {
            status: PaymentAttemptStatus.SUCCEEDED,
            providerReference:
              `mock-${booking.id}-${createHash('sha256')
                .update(key)
                .digest('hex')
                .slice(0, 32)}`,
            result: {
              provider: 'mock',
              outcome: 'SUCCEEDED',
            },
          },
        });

        const response = {
          bookingId: booking.id,
          status: BookingStatus.CONFIRMED,
          paymentAttemptId: attempt.id,
          paymentStatus: PaymentAttemptStatus.SUCCEEDED,
          totalPriceMinor: booking.totalPriceMinor.toString(),
          currency: booking.currency,
          confirmedAt: confirmAt.toISOString(),
        };

        await tx.auditEvent.create({
          data: {
            actorId: userId,
            action: 'MOCK_PAYMENT_CONFIRMED',
            entityType: 'BOOKING',
            entityId: booking.id,
            metadata: {
              paymentAttemptId: attempt.id,
              amountMinor: booking.totalPriceMinor.toString(),
              currency: booking.currency,
            },
          },
        });

        await tx.idempotencyRecord.update({
          where: {
            userId_operation_key: { userId, operation, key },
          },
          data: {
            responseStatus: 200,
            responseBody: response as Prisma.InputJsonValue,
          },
        });

        return {
          expired: false as const,
          response,
        };
      });

      if (outcome.expired) {
        throw new ConflictException(
          'The booking hold expired before payment confirmation',
        );
      }

      return outcome.response;
    } catch (error) {
      if (this.isBookingConflictError(error)) {
        throw new ConflictException(
          'The booking could not be confirmed because its state changed or its dates conflict',
        );
      }

      if (this.isPrismaErrorCode(error, 'P2002')) {
        const record = await this.prisma.idempotencyRecord.findUnique({
          where: {
            userId_operation_key: { userId, operation, key },
          },
        });

        if (record) {
          return this.replayIdempotency(record, requestHash);
        }

        throw new ConflictException(
          'The payment request conflicts with an existing payment attempt',
        );
      }

      throw error;
    }
  }

  async listMine(
    userId: string,
    query: BookingListQueryDto = {},
  ) {
    const limit = query.limit ?? 50;
    const bookings = await this.prisma.booking.findMany({
      where: { guestId: userId },
      orderBy: [
        { createdAt: 'desc' },
        { id: 'desc' },
      ],
      take: limit + 1,
      ...(query.cursor
        ? { cursor: { id: query.cursor }, skip: 1 }
        : {}),
      include: {
        unit: {
          select: {
            id: true,
            name: true,
            property: {
              select: {
                id: true,
                title: true,
                city: true,
              },
            },
          },
        },
        paymentAttempts: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: {
            id: true,
            status: true,
            amountMinor: true,
            currency: true,
            providerReference: true,
            createdAt: true,
          },
        },
      },
    });
    const hasMore = bookings.length > limit;
    const page = hasMore ? bookings.slice(0, limit) : bookings;

    return {
      items: page.map((booking) => {
        const payment = booking.paymentAttempts[0];

        return {
          id: booking.id,
          unitId: booking.unitId,
          unit: booking.unit,
          quoteId: booking.quoteId,
          checkIn: this.formatDate(booking.checkIn),
          checkOut: this.formatDate(booking.checkOut),
          guestCount: booking.guestCount,
          status: booking.status,
          holdExpiresAt: booking.holdExpiresAt?.toISOString() ?? null,
          nightlyTotalMinor: booking.nightlyTotalMinor.toString(),
          cleaningFeeMinor: booking.cleaningFeeMinor.toString(),
          serviceFeeMinor: booking.serviceFeeMinor.toString(),
          totalPriceMinor: booking.totalPriceMinor.toString(),
          currency: booking.currency,
          confirmedAt: booking.confirmedAt?.toISOString() ?? null,
          cancelledAt: booking.cancelledAt?.toISOString() ?? null,
          createdAt: booking.createdAt.toISOString(),
          updatedAt: booking.updatedAt.toISOString(),
          latestPayment: payment
            ? {
                id: payment.id,
                status: payment.status,
                amountMinor: payment.amountMinor.toString(),
                currency: payment.currency,
                providerReference: payment.providerReference,
                createdAt: payment.createdAt.toISOString(),
              }
            : null,
        };
      }),
      nextCursor: hasMore ? page.at(-1)?.id ?? null : null,
    };
  }

  async listForAdmin(query: AdminBookingQueryDto = {}) {
    const limit = query.limit ?? 50;
    const bookings = await this.prisma.booking.findMany({
      where: query.status ? { status: query.status } : undefined,
      orderBy: [
        { createdAt: 'desc' },
        { id: 'desc' },
      ],
      take: limit + 1,
      ...(query.cursor
        ? { cursor: { id: query.cursor }, skip: 1 }
        : {}),
      include: {
        guest: {
          select: {
            id: true,
            email: true,
            fullName: true,
          },
        },
        unit: {
          select: {
            id: true,
            name: true,
            property: {
              select: {
                id: true,
                title: true,
                city: true,
              },
            },
          },
        },
      },
    });

    const hasMore = bookings.length > limit;
    const page = hasMore ? bookings.slice(0, limit) : bookings;

    return {
      items: page.map((booking) => ({
        id: booking.id,
        guest: booking.guest,
        unitId: booking.unitId,
        unit: booking.unit,
        checkIn: this.formatDate(booking.checkIn),
        checkOut: this.formatDate(booking.checkOut),
        guestCount: booking.guestCount,
        status: booking.status,
        holdExpiresAt: booking.holdExpiresAt?.toISOString() ?? null,
        nightlyTotalMinor: booking.nightlyTotalMinor.toString(),
        cleaningFeeMinor: booking.cleaningFeeMinor.toString(),
        serviceFeeMinor: booking.serviceFeeMinor.toString(),
        totalPriceMinor: booking.totalPriceMinor.toString(),
        currency: booking.currency,
        confirmedAt: booking.confirmedAt?.toISOString() ?? null,
        cancelledAt: booking.cancelledAt?.toISOString() ?? null,
        createdAt: booking.createdAt.toISOString(),
        updatedAt: booking.updatedAt.toISOString(),
      })),
      nextCursor: hasMore ? page.at(-1)?.id ?? null : null,
    };
  }

  async cancel(userId: string, bookingId: string) {
    const initialBooking = await this.prisma.booking.findFirst({
      where: {
        id: bookingId,
        guestId: userId,
      },
      select: {
        id: true,
        unitId: true,
      },
    });

    if (!initialBooking) {
      throw new NotFoundException('Booking not found');
    }

    const outcome = await this.prisma.$transaction(async (tx) => {
      const lockedUnits = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id"
        FROM "units"
        WHERE "id" = ${initialBooking.unitId}
        FOR UPDATE
      `;

      if (lockedUnits.length === 0) {
        throw new NotFoundException('Booking not found');
      }

      const booking = await tx.booking.findFirst({
        where: {
          id: bookingId,
          guestId: userId,
        },
      });

      if (!booking) {
        throw new NotFoundException('Booking not found');
      }

      if (
        booking.status !== BookingStatus.PENDING_HOLD &&
        booking.status !== BookingStatus.CONFIRMED
      ) {
        throw new ConflictException(
          'Booking cannot be cancelled in its current state',
        );
      }

      const now = new Date();

      if (booking.status === BookingStatus.PENDING_HOLD) {
        if (!booking.holdExpiresAt) {
          throw new ConflictException(
            'Booking hold has no valid expiration time',
          );
        }

        if (booking.holdExpiresAt <= now) {
          const expired = await tx.booking.updateMany({
            where: {
              id: booking.id,
              guestId: userId,
              status: BookingStatus.PENDING_HOLD,
              holdExpiresAt: { lte: now },
            },
            data: {
              status: BookingStatus.EXPIRED,
            },
          });

          if (expired.count === 1) {
            await tx.auditEvent.create({
              data: {
                actorId: userId,
                action: 'BOOKING_HOLD_EXPIRED',
                entityType: 'BOOKING',
                entityId: booking.id,
                metadata: { reason: 'HOLD_EXPIRED_DURING_CANCELLATION' },
              },
            });
          }

          return { kind: 'expired' as const };
        }
      }

      const changed = await tx.booking.updateMany({
        where: {
          id: booking.id,
          guestId: userId,
          status: booking.status,
          ...(booking.status === BookingStatus.PENDING_HOLD
            ? { holdExpiresAt: { gt: now } }
            : {}),
        },
        data: {
          status: BookingStatus.CANCELLED,
          cancelledAt: now,
          holdExpiresAt: null,
        },
      });

      if (changed.count !== 1) {
        const latest = await tx.booking.findUnique({
          where: { id: booking.id },
        });

        if (
          latest?.status === BookingStatus.PENDING_HOLD &&
          latest.holdExpiresAt !== null &&
          latest.holdExpiresAt <= new Date()
        ) {
          await tx.booking.updateMany({
            where: {
              id: booking.id,
              guestId: userId,
              status: BookingStatus.PENDING_HOLD,
              holdExpiresAt: { lte: new Date() },
            },
            data: {
              status: BookingStatus.EXPIRED,
            },
          });

          return { kind: 'expired' as const };
        }

        throw new ConflictException(
          'Booking state changed; cancellation was not applied',
        );
      }

      await tx.auditEvent.create({
        data: {
          actorId: userId,
          action: 'BOOKING_CANCELLED',
          entityType: 'BOOKING',
          entityId: booking.id,
          metadata: {
            previousStatus: booking.status,
          },
        },
      });

      const cancelled = await tx.booking.findUniqueOrThrow({
        where: { id: booking.id },
      });

      return {
        kind: 'cancelled' as const,
        booking: {
          id: cancelled.id,
          status: cancelled.status,
          checkIn: this.formatDate(cancelled.checkIn),
          checkOut: this.formatDate(cancelled.checkOut),
          cancelledAt: cancelled.cancelledAt?.toISOString() ?? null,
          totalPriceMinor: cancelled.totalPriceMinor.toString(),
          currency: cancelled.currency,
        },
      };
    });

    if (outcome.kind === 'expired') {
      throw new ConflictException(
        'Booking hold expired before cancellation could be applied',
      );
    }

    return outcome.booking;
  }

  private replayIdempotency(
    record: {
      requestHash: string;
      responseBody: Prisma.JsonValue | null;
    },
    requestHash: string,
  ): Prisma.JsonValue {
    if (record.requestHash !== requestHash) {
      throw new ConflictException(
        'Idempotency-Key was already used with a different request',
      );
    }

    if (record.responseBody === null) {
      throw new ConflictException(
        'No stored response exists for this Idempotency-Key',
      );
    }

    return record.responseBody;
  }

  private isPrismaErrorCode(
    error: unknown,
    code: string,
  ): boolean {
    return (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === code
    );
  }

  private isBookingConflictError(error: unknown): boolean {
    if (
      this.isPrismaErrorCode(error, 'P2004') ||
      this.isPrismaErrorCode(error, 'P2034')
    ) {
      return true;
    }

    const message =
      error instanceof Error ? error.message : String(error);

    const meta =
      typeof error === 'object' && error !== null && 'meta' in error
        ? JSON.stringify(error.meta)
        : '';

    return /23P01|bookings_no_overlap_active|exclusion constraint/i.test(
      `${message} ${meta}`,
    );
  }

  private parseDate(value: string, field: string): Date {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      throw new BadRequestException(
        `${field} must use YYYY-MM-DD format`,
      );
    }

    const date = new Date(`${value}T00:00:00.000Z`);

    if (
      Number.isNaN(date.getTime()) ||
      date.toISOString().slice(0, 10) !== value
    ) {
      throw new BadRequestException(
        `${field} is not a valid calendar date`,
      );
    }

    return date;
  }

  private formatDate(date: Date): string {
    return date.toISOString().slice(0, 10);
  }

  private startOfToday(): Date {
    const now = new Date();

    return new Date(
      Date.UTC(
        now.getUTCFullYear(),
        now.getUTCMonth(),
        now.getUTCDate(),
      ),
    );
  }
}
