import 'dotenv/config';

import { randomBytes } from 'node:crypto';
import { hash } from 'bcryptjs';
import {
  ListingStatus,
  PrismaClient,
  UserRole,
} from '@prisma/client';

const prisma = new PrismaClient();

const TOTAL_PROPERTIES = 100_000;
const BATCH_SIZE = 1_000;
const PROPERTY_ID_PREFIX = 'loadprop_';
const SEED_HOST_EMAIL = 'load-test-host@rehletna.local';

const CITIES = [
  'Cairo',
  'Giza',
  'Alexandria',
  'Mansoura',
  'Tanta',
  'Aswan',
  'Luxor',
  'Hurghada',
];

async function getHostId(): Promise<string> {
  const existingHost = await prisma.user.findFirst({
    where: { role: UserRole.HOST },
    select: { id: true },
  });

  if (existingHost) {
    return existingHost.id;
  }

  const existingSeedHost = await prisma.user.findUnique({
    where: { email: SEED_HOST_EMAIL },
    select: { id: true, role: true },
  });

  if (existingSeedHost) {
    if (existingSeedHost.role !== UserRole.HOST) {
      throw new Error(
        `The user ${SEED_HOST_EMAIL} exists but is not a HOST.`,
      );
    }

    return existingSeedHost.id;
  }

  const randomPassword = randomBytes(32).toString('hex');
  const passwordHash = await hash(randomPassword, 10);

  const seedHost = await prisma.user.create({
    data: {
      email: SEED_HOST_EMAIL,
      fullName: 'Load Test Host',
      passwordHash,
      role: UserRole.HOST,
    },
    select: { id: true },
  });

  console.log('Created a dedicated load-test host.');

  return seedHost.id;
}

async function main(): Promise<void> {
  console.log(
    `Starting property seed: ${TOTAL_PROPERTIES.toLocaleString()} properties.`,
  );

  const hostId = await getHostId();

  for (
    let start = 1;
    start <= TOTAL_PROPERTIES;
    start += BATCH_SIZE
  ) {
    const end = Math.min(
      start + BATCH_SIZE - 1,
      TOTAL_PROPERTIES,
    );

    const properties = [];

    for (let index = start; index <= end; index++) {
      const paddedId = String(index).padStart(6, '0');

      properties.push({
        id: `${PROPERTY_ID_PREFIX}${paddedId}`,
        hostId,
        title: `Load Test Property ${paddedId}`,
        description: `Generated property record ${index} for search performance testing.`,
        city: CITIES[(index - 1) % CITIES.length],
        address: `Load Test Street ${index}`,
        status: ListingStatus.PUBLISHED,
      });
    }

    await prisma.property.createMany({
      data: properties,
      skipDuplicates: true,
    });

    if (
      end % (BATCH_SIZE * 10) === 0 ||
      end === TOTAL_PROPERTIES
    ) {
      console.log(
        `Processed ${end.toLocaleString()} / ${TOTAL_PROPERTIES.toLocaleString()} properties.`,
      );
    }
  }

  const finalCount = await prisma.property.count({
    where: {
      id: {
        startsWith: PROPERTY_ID_PREFIX,
      },
    },
  });

  console.log(
    `Seed complete. Load-test properties in database: ${finalCount.toLocaleString()}.`,
  );

  if (finalCount < TOTAL_PROPERTIES) {
    throw new Error(
      `Expected at least ${TOTAL_PROPERTIES} load-test properties, found ${finalCount}.`,
    );
  }
}

main()
  .catch((error: unknown) => {
    console.error('Property seed failed:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });