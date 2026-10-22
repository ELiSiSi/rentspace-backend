import 'dotenv/config';

import {
  PrismaClient,
  UserRole,
  ListingStatus,
} from '@prisma/client';
import { hash } from 'bcryptjs';

const prisma = new PrismaClient();

async function main(): Promise<void> {
  const email = process.env.SEED_HOST_EMAIL;
  const password = process.env.SEED_HOST_PASSWORD;

  if (!email || !password) {
    throw new Error(
      'SEED_HOST_EMAIL and SEED_HOST_PASSWORD must be configured.',
    );
  }

  const normalizedEmail = email.trim().toLowerCase();
  const passwordHash = await hash(password, 12);

  const host = await prisma.user.upsert({
    where: { email: normalizedEmail },
    update: {
      fullName: 'Demo Host',
      passwordHash,
      role: UserRole.HOST,
    },
    create: {
      email: normalizedEmail,
      fullName: 'Demo Host',
      passwordHash,
      role: UserRole.HOST,
    },
  });

  const property = await prisma.property.upsert({
    where: { id: 'seed-property-demo' },
    update: {
      hostId: host.id,
      title: 'Demo Property',
      description: 'Development seed property',
      city: 'Cairo',
      address: 'Development Test Address',
      status: ListingStatus.PUBLISHED,
    },
    create: {
      id: 'seed-property-demo',
      hostId: host.id,
      title: 'Demo Property',
      description: 'Development seed property',
      city: 'Cairo',
      address: 'Development Test Address',
      status: ListingStatus.PUBLISHED,
    },
  });

  await prisma.unit.upsert({
    where: { id: 'seed-unit-demo' },
    update: {
      propertyId: property.id,
      name: 'Unit 1',
      maxGuests: 4,
      currency: 'EGP',
      cleaningFeeMinor: BigInt(50000),
      isActive: true,
    },
    create: {
      id: 'seed-unit-demo',
      propertyId: property.id,
      name: 'Unit 1',
      maxGuests: 4,
      currency: 'EGP',
      cleaningFeeMinor: BigInt(50000),
      isActive: true,
    },
  });

  console.log('Development seed completed.');
}

main()
  .catch((error: unknown) => {
    console.error('Seed failed:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
