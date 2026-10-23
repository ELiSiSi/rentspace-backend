import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  BookingStatus,
  ListingStatus,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { CreateBlockDto } from './dto/create-block.dto';
import { AvailabilityQueryDto } from './dto/availability-query.dto';
import { CreateUnitDto } from './dto/create-unit.dto';
import { UpdateUnitDto } from './dto/update-unit.dto';
import { UpsertNightlyPricesDto } from './dto/upsert-nightly-prices.dto';

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_RANGE_DAYS = 365;

@Injectable()
export class UnitsService {
  constructor(private readonly prisma: PrismaService) {}

  async createForHost(
    hostId: string,
    propertyId: string,
    dto: CreateUnitDto,
  ) {
    const property = await this.prisma.property.findFirst({
      where: { id: propertyId, hostId },
      select: { id: true },
    });

    if (!property) {
      throw new NotFoundException(
        'Property not found or not owned by the current host',
      );
    }

    const unit = await this.prisma.unit.create({
      data: {
        propertyId,
        name: dto.name,
        maxGuests: dto.maxGuests,
        currency: dto.currency,
        cleaningFeeMinor: BigInt(dto.cleaningFeeMinor),
      },
    });

    return {
      ...unit,
      cleaningFeeMinor: unit.cleaningFeeMinor.toString(),
    };
  }

  async updateForHost(
    hostId: string,
    unitId: string,
    input: UpdateUnitDto,
  ) {
    if (Object.keys(input).length === 0) {
      throw new BadRequestException(
        'At least one unit field must be provided.',
      );
    }

    const existing = await this.prisma.unit.findFirst({
      where: {
        id: unitId,
        property: { hostId },
      },
      select: { id: true },
    });

    if (!existing) {
      throw new NotFoundException(
        'Unit not found or not owned by the current host',
      );
    }

    const data: Prisma.UnitUpdateInput = {};

    if (input.name !== undefined) data.name = input.name;
    if (input.maxGuests !== undefined) data.maxGuests = input.maxGuests;
    if (input.currency !== undefined) data.currency = input.currency;
    if (input.cleaningFeeMinor !== undefined) {
      data.cleaningFeeMinor = BigInt(input.cleaningFeeMinor);
    }

    const unit = await this.prisma.unit.update({
      where: { id: existing.id },
      data,
    });

    return {
      ...unit,
      cleaningFeeMinor: unit.cleaningFeeMinor.toString(),
    };
  }

  async upsertNightlyPricesForHost(
    hostId: string,
    unitId: string,
    dto: UpsertNightlyPricesDto,
  ) {
    const dateValues = dto.prices.map(({ date }) => date);

    if (new Set(dateValues).size !== dateValues.length) {
      throw new BadRequestException(
        'Each date may appear only once in the price request.',
      );
    }

    const parsedPrices = dto.prices.map(({ date, priceMinor }) => ({
      date: this.parseDate(date, 'date'),
      priceMinor: BigInt(priceMinor),
    }));

    await this.prisma.$transaction(async (tx) => {
      const lockedUnits = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT unit."id"
        FROM "units" AS unit
        INNER JOIN "properties" AS property
          ON property."id" = unit."propertyId"
        WHERE unit."id" = ${unitId}
          AND property."hostId" = ${hostId}
        FOR UPDATE OF unit
      `;

      if (lockedUnits.length === 0) {
        throw new NotFoundException(
          'Unit not found or not owned by the current host',
        );
      }

      for (const price of parsedPrices) {
        await tx.nightlyPrice.upsert({
          where: {
            unitId_date: { unitId, date: price.date },
          },
          create: {
            unitId,
            date: price.date,
            priceMinor: price.priceMinor,
          },
          update: { priceMinor: price.priceMinor },
        });
      }
    });

    return {
      unitId,
      upsertedCount: parsedPrices.length,
    };
  }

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
