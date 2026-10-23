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

  const amenities = await Promise.all([
    prisma.amenity.upsert({
      where: { slug: 'wifi' },
      update: { name: 'Wi-Fi' },
      create: { slug: 'wifi', name: 'Wi-Fi' },
    }),
    prisma.amenity.upsert({
      where: { slug: 'air-conditioning' },
      update: { name: 'Air conditioning' },
      create: { slug: 'air-conditioning', name: 'Air conditioning' },
    }),
    prisma.amenity.upsert({
      where: { slug: 'parking' },
      update: { name: 'Parking' },
      create: { slug: 'parking', name: 'Parking' },
    }),
  ]);

  await prisma.propertyAmenity.createMany({
    data: amenities.map((amenity) => ({
      propertyId: property.id,
      amenityId: amenity.id,
    })),
    skipDuplicates: true,
  });

  await prisma.propertyImage.upsert({
    where: { id: 'seed-property-demo-image' },
    update: {
      propertyId: property.id,
      url: 'https://example.test/images/demo-property.jpg',
      altText: 'Demo property',
      sortOrder: 0,
    },
    create: {
      id: 'seed-property-demo-image',
      propertyId: property.id,
      url: 'https://example.test/images/demo-property.jpg',
      altText: 'Demo property',
      sortOrder: 0,
    },
  });

  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  today.setUTCDate(today.getUTCDate() + 1);

  const prices = Array.from({ length: 60 }, (_, index) => {
    const date = new Date(today);
    date.setUTCDate(date.getUTCDate() + index);

    return {
      unitId: 'seed-unit-demo',
      date,
      priceMinor: BigInt(100000 + index * 1000),
    };
  });

  await prisma.nightlyPrice.createMany({
    data: prices,
    skipDuplicates: true,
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
