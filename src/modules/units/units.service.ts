import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  BookingStatus,
  ListingStatus,
} from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { CreateBlockDto } from './dto/create-block.dto';
import { AvailabilityQueryDto } from './dto/availability-query.dto';

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_RANGE_DAYS = 365;

@Injectable()
export class UnitsService {
  constructor(private readonly prisma: PrismaService) {}

  async createBlockForHost(
    hostId: string,
    unitId: string,
    dto: CreateBlockDto,
  ) {
    const startDate = this.parseDate(dto.startDate, 'startDate');
    const endDate = this.parseDate(dto.endDate, 'endDate');
    this.validateRange(startDate, endDate);

    return this.prisma.$transaction(async (tx) => {
      // Serialize unit-level mutations that use the same row lock.
      const lockedUnits = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id"
        FROM "units"
        WHERE "id" = ${unitId}
        FOR UPDATE
      `;

      if (lockedUnits.length === 0) {
        throw new NotFoundException(
          'Unit not found or not owned by the current host',
        );
      }

      const unit = await tx.unit.findUnique({
        where: { id: unitId },
        include: {
          property: {
            select: { hostId: true },
          },
        },
      });

      if (!unit || unit.property.hostId !== hostId) {
        throw new NotFoundException(
          'Unit not found or not owned by the current host',
        );
      }

      const now = new Date();

      // Release expired holds before checking for conflicting bookings.
      await tx.booking.updateMany({
        where: {
          unitId,
          status: BookingStatus.PENDING_HOLD,
          holdExpiresAt: { lte: now },
          checkIn: { lt: endDate },
          checkOut: { gt: startDate },
        },
        data: { status: BookingStatus.EXPIRED },
      });

      const [overlappingBlock, overlappingBooking] =
        await Promise.all([
          tx.availabilityBlock.findFirst({
            where: {
              unitId,
              startDate: { lt: endDate },
              endDate: { gt: startDate },
            },
            select: { id: true },
          }),
          tx.booking.findFirst({
            where: {
              unitId,
              checkIn: { lt: endDate },
              checkOut: { gt: startDate },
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
          }),
        ]);

      if (overlappingBooking) {
        throw new ConflictException(
          'Cannot block dates that have an active booking',
        );
      }

      if (overlappingBlock) {
        throw new ConflictException(
          'An overlapping availability block already exists',
        );
      }

      const block = await tx.availabilityBlock.create({
        data: {
          unitId,
          createdById: hostId,
          startDate,
          endDate,
          reason: dto.reason,
        },
      });

      return {
        id: block.id,
        unitId: block.unitId,
        startDate: this.formatDate(block.startDate),
        endDate: this.formatDate(block.endDate),
        reason: block.reason,
        createdAt: block.createdAt,
      };
    });
  }

  async getAvailability(
    unitId: string,
    query: AvailabilityQueryDto,
  ) {
    const startDate = this.parseDate(
      query.startDate,
      'startDate',
    );
    const endDate = this.parseDate(
      query.endDate,
      'endDate',
    );
    this.validateRange(startDate, endDate);

    return this.prisma.$transaction(async (tx) => {
      const unit = await tx.unit.findFirst({
        where: {
          id: unitId,
          isActive: true,
          property: {
            status: ListingStatus.PUBLISHED,
          },
        },
        select: {
          id: true,
          name: true,
          maxGuests: true,
          currency: true,
        },
      });

      if (!unit) {
        throw new NotFoundException(
          'Published active unit not found',
        );
      }

      const now = new Date();

      // Expired holds must not continue to block availability.
      await tx.booking.updateMany({
        where: {
          unitId,
          status: BookingStatus.PENDING_HOLD,
          holdExpiresAt: { lte: now },
          checkIn: { lt: endDate },
          checkOut: { gt: startDate },
        },
        data: { status: BookingStatus.EXPIRED },
      });

      const [blocks, bookings, prices] = await Promise.all([
        tx.availabilityBlock.findMany({
          where: {
            unitId,
            startDate: { lt: endDate },
            endDate: { gt: startDate },
          },
          select: {
            startDate: true,
            endDate: true,
            reason: true,
          },
          orderBy: { startDate: 'asc' },
        }),
        tx.booking.findMany({
          where: {
            unitId,
            checkIn: { lt: endDate },
            checkOut: { gt: startDate },
            OR: [
              { status: BookingStatus.CONFIRMED },
              { status: BookingStatus.AWAITING_PAYMENT },
              {
                status: BookingStatus.PENDING_HOLD,
                holdExpiresAt: { gt: now },
              },
            ],
          },
          select: {
            checkIn: true,
            checkOut: true,
            status: true,
          },
          orderBy: { checkIn: 'asc' },
        }),
        tx.nightlyPrice.findMany({
          where: {
            unitId,
            date: {
              gte: startDate,
              lt: endDate,
            },
          },
          select: {
            date: true,
            priceMinor: true,
          },
          orderBy: { date: 'asc' },
        }),
      ]);

      const blockedRanges = [
        ...blocks.map((block) => ({
          type: 'BLOCK',
          startDate: this.formatDate(block.startDate),
          endDate: this.formatDate(block.endDate),
          reason: block.reason,
        })),
        ...bookings.map((booking) => ({
          type: 'BOOKING',
          startDate: this.formatDate(booking.checkIn),
          endDate: this.formatDate(booking.checkOut),
          status: booking.status,
          reason: null,
        })),
      ].sort((a, b) =>
        a.startDate.localeCompare(b.startDate),
      );

      const nights =
        (endDate.getTime() - startDate.getTime()) / DAY_MS;

      return {
        unit: {
          id: unit.id,
          name: unit.name,
          maxGuests: unit.maxGuests,
          currency: unit.currency,
        },
        range: {
          startDate: query.startDate,
          endDate: query.endDate,
          endDateExclusive: true,
        },
        isAvailable: blockedRanges.length === 0,
        blockedRanges,
        nightlyPrices: prices.map((price) => ({
          date: this.formatDate(price.date),
          priceMinor: price.priceMinor.toString(),
          currency: unit.currency,
        })),
        pricingComplete: prices.length === nights,
      };
    });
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

  private validateRange(
    startDate: Date,
    endDate: Date,
  ): void {
    const duration = endDate.getTime() - startDate.getTime();
    const days = duration / DAY_MS;

    if (duration <= 0) {
      throw new BadRequestException(
        'endDate must be later than startDate',
      );
    }

    if (!Number.isInteger(days) || days > MAX_RANGE_DAYS) {
      throw new BadRequestException(
        `Date range must not exceed ${MAX_RANGE_DAYS} days`,
      );
    }
  }

  private formatDate(date: Date): string {
    return date.toISOString().slice(0, 10);
  }
}
