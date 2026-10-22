import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ListingStatus, Prisma, QuoteStatus } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { CreateQuoteDto } from './dto/create-quote.dto';

const DAY_MS = 24 * 60 * 60 * 1000;
const QUOTE_TTL_MS = 15 * 60 * 1000;
const ACTIVE_BOOKING_STATUSES = [
  'PENDING_HOLD',
  'AWAITING_PAYMENT',
  'CONFIRMED',
] as const;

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
      throw new BadRequestException('checkIn cannot be in the past');
    }

    const nights = (checkOut.getTime() - checkIn.getTime()) / DAY_MS;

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
        status: 'PENDING_HOLD',
        holdExpiresAt: { lte: now },
        checkIn: { lt: checkOut },
        checkOut: { gt: checkIn },
      },
      data: { status: 'EXPIRED' },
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
            { status: 'CONFIRMED' },
            { status: 'AWAITING_PAYMENT' },
            {
              status: 'PENDING_HOLD',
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
        throw new ConflictException('Invalid nightly price configuration');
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
      expiresAt: quote.expiresAt,
    };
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
      throw new BadRequestException(`${field} is not a valid calendar date`);
    }

    return date;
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
