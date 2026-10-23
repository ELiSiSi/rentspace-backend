import 'dotenv/config';

import { randomBytes } from 'node:crypto';
import { hash } from 'bcryptjs';
import {
  BookingStatus,
  PrismaClient,
  UserRole,
} from '@prisma/client';

const prisma = new PrismaClient();

const TOTAL_BOOKINGS = 100_000;
const BATCH_SIZE = 1_000;

const PROPERTY_PREFIX = 'loadprop_';
const UNIT_PREFIX = 'loadunit_';
const BOOKING_PREFIX = 'loadbook_';
const GUEST_EMAIL = 'load-test-guest@rehletna.local';

async function getGuestId(): Promise<string> {
  const existing = await prisma.user.findUnique({
    where: { email: GUEST_EMAIL },
    select: { id: true, role: true },
  });

  if (existing) {
    if (existing.role !== UserRole.GUEST) {
      throw new Error(
        `${GUEST_EMAIL} exists but is not a GUEST.`,
      );
    }

    return existing.id;
  }

  const passwordHash = await hash(
    randomBytes(32).toString('hex'),
    10,
  );

  const guest = await prisma.user.create({
    data: {
      email: GUEST_EMAIL,
      fullName: 'Load Test Guest',
      passwordHash,
      role: UserRole.GUEST,
    },
    select: { id: true },
  });

  return guest.id;
}

async function main(): Promise<void> {
  console.log(`Starting seed for ${TOTAL_BOOKINGS} bookings.`);

  const propertyCount = await prisma.property.count({
    where: {
      id: { startsWith: PROPERTY_PREFIX },
    },
  });

  if (propertyCount < TOTAL_BOOKINGS) {
    throw new Error(
      `Expected ${TOTAL_BOOKINGS} load-test properties, found ${propertyCount}. Run seed-large-properties.ts first.`,
    );
  }

  const guestId = await getGuestId();

  // Each generated booking gets its own unit to avoid overlap conflicts.
  for (
    let start = 1;
    start <= TOTAL_BOOKINGS;
    start += BATCH_SIZE
  ) {
    const end = Math.min(
      start + BATCH_SIZE - 1,
      TOTAL_BOOKINGS,
    );

    const units = [];

    for (let index = start; index <= end; index++) {
      const suffix = String(index).padStart(6, '0');

      units.push({
        id: `${UNIT_PREFIX}${suffix}`,
        propertyId: `${PROPERTY_PREFIX}${suffix}`,
        name: `Load Test Unit ${suffix}`,
        maxGuests: 4,
        currency: 'EGP',
        cleaningFeeMinor: 0n,
        isActive: true,
      });
    }

    await prisma.unit.createMany({
      data: units,
      skipDuplicates: true,
    });

    if (end % 10_000 === 0 || end === TOTAL_BOOKINGS) {
      console.log(`Units processed: ${end}/${TOTAL_BOOKINGS}`);
    }
  }

  const checkIn = new Date('2027-06-01T00:00:00.000Z');
  const checkOut = new Date('2027-06-03T00:00:00.000Z');

  for (
    let start = 1;
    start <= TOTAL_BOOKINGS;
    start += BATCH_SIZE
  ) {
    const end = Math.min(
      start + BATCH_SIZE - 1,
      TOTAL_BOOKINGS,
    );

    const bookings = [];

    for (let index = start; index <= end; index++) {
      const suffix = String(index).padStart(6, '0');

      bookings.push({
        id: `${BOOKING_PREFIX}${suffix}`,
        guestId,
        unitId: `${UNIT_PREFIX}${suffix}`,
        checkIn,
        checkOut,
        guestCount: 2,
        status: BookingStatus.CONFIRMED,
        confirmedAt: new Date(),
        nightlyTotalMinor: 20_000n,
        cleaningFeeMinor: 0n,
        serviceFeeMinor: 1_000n,
        totalPriceMinor: 21_000n,
        currency: 'EGP',
      });
    }

    await prisma.booking.createMany({
      data: bookings,
      skipDuplicates: true,
    });

    if (end % 10_000 === 0 || end === TOTAL_BOOKINGS) {
      console.log(`Bookings processed: ${end}/${TOTAL_BOOKINGS}`);
    }
  }

  const bookingCount = await prisma.booking.count({
    where: {
      id: { startsWith: BOOKING_PREFIX },
    },
  });

  const unitCount = await prisma.unit.count({
    where: {
      id: { startsWith: UNIT_PREFIX },
    },
  });

  console.log(`Seeded units: ${unitCount}`);
  console.log(`Seeded bookings: ${bookingCount}`);

  if (
    unitCount < TOTAL_BOOKINGS ||
    bookingCount < TOTAL_BOOKINGS
  ) {
    throw new Error(
      'Seed verification failed: fewer records than expected.',
    );
  }

  console.log('Booking seed completed successfully.');
}

main()
  .catch((error: unknown) => {
    console.error('Booking seed failed:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });