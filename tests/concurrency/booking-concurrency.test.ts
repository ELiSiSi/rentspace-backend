import { randomUUID } from 'node:crypto';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';
import { Test, TestingModule } from '@nestjs/testing';
import {
  BookingStatus,
  ListingStatus,
  UserRole,
} from '@prisma/client';

import { AppModule } from '../../src/app.module';
import { PrismaService } from '../../src/database/prisma.service';

describe('Safety Gate #1 — zero overlapping active bookings per unit', () => {
  let moduleRef: TestingModule;
  let prisma: PrismaService;
  const suffix = randomUUID();
  let userId: string;
  let propertyId: string;
  let unitId: string;

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    await moduleRef.init();
    prisma = moduleRef.get(PrismaService);

    const user = await prisma.user.create({
      data: {
        email: `conc-${suffix}@test.dev`,
        passwordHash: 'x',
        fullName: 'Concurrency Tester',
        role: UserRole.GUEST,
      },
    });
    userId = user.id;

    const prop = await prisma.property.create({
      data: {
        hostId: userId,
        title: `Concurrency Test Property ${suffix}`,
        city: 'Cairo',
        address: 'Test Address',
        status: ListingStatus.PUBLISHED,
        units: {
          create: [
            {
              name: 'Unit A',
              maxGuests: 4,
              currency: 'EGP',
              cleaningFeeMinor: 0n,
            },
          ],
        },
      },
      include: { units: true },
    });
    propertyId = prop.id;
    unitId = prop.units[0].id;
  }, 30000);

  beforeEach(async () => {
    await prisma.booking.deleteMany({ where: { unitId } });
  });

  afterAll(async () => {
    try {
      await prisma.booking.deleteMany({ where: { unitId } });
      await prisma.unit.deleteMany({ where: { propertyId } });
      await prisma.property.deleteMany({ where: { id: propertyId } });
      await prisma.user.deleteMany({ where: { id: userId } });
    } finally {
      await moduleRef.close();
    }
  }, 30000);

  const OVERLAP_ERROR = /no_overlap_active|23P01|40P01|exclusion|deadlock/i;

  const insertBooking = (opts: {
    checkIn: string;
    checkOut: string;
    status: BookingStatus;
    unitId?: string;
  }) =>
    prisma.booking.create({
      data: {
        guestId: userId,
        unitId: opts.unitId ?? unitId,
        checkIn: new Date(opts.checkIn),
        checkOut: new Date(opts.checkOut),
        guestCount: 2,
        status: opts.status,
        nightlyTotalMinor: 10000n,
        cleaningFeeMinor: 0n,
        serviceFeeMinor: 0n,
        totalPriceMinor: 10000n,
        currency: 'EGP',
        holdExpiresAt:
          opts.status === 'PENDING_HOLD'
            ? new Date(Date.now() + 5 * 60 * 1000)
            : null,
      },
    });

  // ===========================================================================
  // GROUP A — the core proof: concurrent inserts cannot both succeed
  // ===========================================================================

  it('rejects the second active overlapping booking under concurrent inserts', async () => {
    const results = await Promise.allSettled([
      insertBooking({ checkIn: '2027-06-01', checkOut: '2027-06-05', status: 'PENDING_HOLD' }),
      insertBooking({ checkIn: '2027-06-01', checkOut: '2027-06-05', status: 'PENDING_HOLD' }),
    ]);

    const ok = results.filter((r) => r.status === 'fulfilled');
    const errs = results.filter((r) => r.status === 'rejected');

    expect(ok).toHaveLength(1);
    expect(errs).toHaveLength(1);
    expect(String((errs[0] as PromiseRejectedResult).reason)).toMatch(OVERLAP_ERROR);
  }, 30000);

  // ===========================================================================
  // GROUP B — interval overlap variations
  // ===========================================================================

  it('rejects partial overlap with a CONFIRMED booking', async () => {
    await insertBooking({ checkIn: '2027-06-01', checkOut: '2027-06-05', status: 'CONFIRMED' });
    await expect(
      insertBooking({ checkIn: '2027-06-03', checkOut: '2027-06-07', status: 'PENDING_HOLD' }),
    ).rejects.toThrow(OVERLAP_ERROR);
  }, 20000);

  it('rejects containment (smaller range inside existing range)', async () => {
    await insertBooking({ checkIn: '2027-06-01', checkOut: '2027-06-10', status: 'CONFIRMED' });
    await expect(
      insertBooking({ checkIn: '2027-06-03', checkOut: '2027-06-05', status: 'PENDING_HOLD' }),
    ).rejects.toThrow(OVERLAP_ERROR);
  }, 20000);

  it('allows adjacent bookings using [) semantics (checkout == next checkin)', async () => {
    const b1 = await insertBooking({ checkIn: '2027-06-01', checkOut: '2027-06-05', status: 'CONFIRMED' });
    const b2 = await insertBooking({ checkIn: '2027-06-05', checkOut: '2027-06-08', status: 'CONFIRMED' });
    expect(b1.id).toBeTruthy();
    expect(b2.id).toBeTruthy();
  }, 20000);

  it('allows a non-overlapping range for the same unit', async () => {
    await insertBooking({ checkIn: '2027-06-01', checkOut: '2027-06-05', status: 'CONFIRMED' });
    const b2 = await insertBooking({ checkIn: '2027-06-10', checkOut: '2027-06-15', status: 'PENDING_HOLD' });
    expect(b2.id).toBeTruthy();
  }, 20000);

  // ===========================================================================
  // GROUP C — statuses excluded from the constraint (must NOT block)
  // ===========================================================================

  it('allows overlap with an EXPIRED booking (partial index WHERE clause)', async () => {
    await insertBooking({ checkIn: '2027-06-01', checkOut: '2027-06-05', status: 'EXPIRED' });
    const fresh = await insertBooking({ checkIn: '2027-06-01', checkOut: '2027-06-05', status: 'PENDING_HOLD' });
    expect(fresh.id).toBeTruthy();
  }, 20000);

  it('allows overlap with a CANCELLED booking', async () => {
    await insertBooking({ checkIn: '2027-06-01', checkOut: '2027-06-05', status: 'CANCELLED' });
    const fresh = await insertBooking({ checkIn: '2027-06-01', checkOut: '2027-06-05', status: 'PENDING_HOLD' });
    expect(fresh.id).toBeTruthy();
  }, 20000);

  it('allows overlap with a PAYMENT_FAILED booking', async () => {
    await insertBooking({ checkIn: '2027-06-01', checkOut: '2027-06-05', status: 'PAYMENT_FAILED' });
    const fresh = await insertBooking({ checkIn: '2027-06-01', checkOut: '2027-06-05', status: 'PENDING_HOLD' });
    expect(fresh.id).toBeTruthy();
  }, 20000);

  // ===========================================================================
  // GROUP D — mixed active statuses still conflict
  // ===========================================================================

  it('rejects PENDING_HOLD overlapping with AWAITING_PAYMENT', async () => {
    await insertBooking({ checkIn: '2027-06-01', checkOut: '2027-06-05', status: 'AWAITING_PAYMENT' });
    await expect(
      insertBooking({ checkIn: '2027-06-01', checkOut: '2027-06-05', status: 'PENDING_HOLD' }),
    ).rejects.toThrow(OVERLAP_ERROR);
  }, 20000);

  // ===========================================================================
  // GROUP E — state-transition behavior (frees / keeps dates)
  // ===========================================================================

  it('frees the dates after a PENDING_HOLD transitions to EXPIRED', async () => {
    const held = await insertBooking({
      checkIn: '2027-06-01',
      checkOut: '2027-06-05',
      status: 'PENDING_HOLD',
    });

    await prisma.booking.update({
      where: { id: held.id },
      data: { status: 'EXPIRED' },
    });

    const freed = await insertBooking({
      checkIn: '2027-06-01',
      checkOut: '2027-06-05',
      status: 'PENDING_HOLD',
    });
    expect(freed.id).toBeTruthy();
  }, 20000);

  it('keeps the dates blocked when PENDING_HOLD transitions to CONFIRMED', async () => {
    const held = await insertBooking({
      checkIn: '2027-06-01',
      checkOut: '2027-06-05',
      status: 'PENDING_HOLD',
    });

    await prisma.booking.update({
      where: { id: held.id },
      data: { status: 'CONFIRMED' },
    });

    await expect(
      insertBooking({ checkIn: '2027-06-01', checkOut: '2027-06-05', status: 'PENDING_HOLD' }),
    ).rejects.toThrow(OVERLAP_ERROR);
  }, 20000);

  // ===========================================================================
  // GROUP F — units are independent
  // ===========================================================================

  it('allows overlapping bookings on DIFFERENT units', async () => {
    const prop2 = await prisma.property.create({
      data: {
        hostId: userId,
        title: `Concurrency Test Property 2 ${suffix}`,
        city: 'Cairo',
        address: 'Test Address 2',
        status: ListingStatus.PUBLISHED,
        units: {
          create: [
            {
              name: 'Unit B',
              maxGuests: 2,
              currency: 'EGP',
              cleaningFeeMinor: 0n,
            },
          ],
        },
      },
      include: { units: true },
    });
    const unitId2 = prop2.units[0].id;

    try {
      await insertBooking({ checkIn: '2027-06-01', checkOut: '2027-06-05', status: 'CONFIRMED' });
      const b2 = await insertBooking({
        checkIn: '2027-06-01',
        checkOut: '2027-06-05',
        status: 'CONFIRMED',
        unitId: unitId2,
      });
      expect(b2.id).toBeTruthy();
    } finally {
      await prisma.booking.deleteMany({ where: { unitId: unitId2 } });
      await prisma.unit.deleteMany({ where: { propertyId: prop2.id } });
      await prisma.property.deleteMany({ where: { id: prop2.id } });
    }
  }, 30000);

  it('does not globally serialize 100 concurrent bookings for different units', async () => {
    const property = await prisma.property.create({
      data: {
        hostId: userId,
        title: `Independent Units ${suffix}`,
        city: 'Cairo',
        address: 'Independent units test address',
        status: ListingStatus.PUBLISHED,
        units: {
          create: Array.from({ length: 100 }, (_, index) => ({
            name: `Independent Unit ${index + 1}`,
            maxGuests: 2,
            currency: 'EGP',
            cleaningFeeMinor: 0n,
          })),
        },
      },
      include: { units: true },
    });

    try {
      const results = await Promise.allSettled(
        property.units.map((unit) =>
          insertBooking({
            unitId: unit.id,
            checkIn: '2027-08-01',
            checkOut: '2027-08-02',
            status: BookingStatus.PENDING_HOLD,
          }),
        ),
      );

      expect(results.filter((result) => result.status === 'fulfilled'))
        .toHaveLength(100);
    } finally {
      await prisma.booking.deleteMany({
        where: { unitId: { in: property.units.map((unit) => unit.id) } },
      });
      await prisma.unit.deleteMany({ where: { propertyId: property.id } });
      await prisma.property.deleteMany({ where: { id: property.id } });
    }
  }, 30000);
});
