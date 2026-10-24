import 'dotenv/config';

import {
  PrismaClient,
  UserRole,
  ListingStatus,
} from '@prisma/client';
import { hash } from 'bcryptjs';

const prisma = new PrismaClient();

async function main(): Promise<void> {
  // Required Host test account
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

  // Optional Admin account for an isolated test database.
  // No Admin account is created unless both variables are supplied.
  const adminEmail = process.env.SEED_ADMIN_EMAIL;
  const adminPassword = process.env.SEED_ADMIN_PASSWORD;

  if (adminEmail || adminPassword) {
    if (!adminEmail || !adminPassword) {
      throw new Error(
        'SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD must both be configured.',
      );
    }

    const normalizedAdminEmail = adminEmail.trim().toLowerCase();

    if (normalizedAdminEmail === normalizedEmail) {
      throw new Error(
        'The Admin and Host seed accounts must use different email addresses.',
      );
    }

    const adminPasswordHash = await hash(adminPassword, 12);

    await prisma.user.upsert({
      where: { email: normalizedAdminEmail },
      update: {
        fullName: 'API Test Admin',
        passwordHash: adminPasswordHash,
        role: UserRole.ADMIN,
      },
      create: {
        email: normalizedAdminEmail,
        fullName: 'API Test Admin',
        passwordHash: adminPasswordHash,
        role: UserRole.ADMIN,
      },
    });

    console.log('API test Admin account prepared.');
  }

  // Published demo property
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

  // Demo unit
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

  // Demo amenities
  const amenities = await Promise.all([
    prisma.amenity.upsert({
      where: { slug: 'wifi' },
      update: { name: 'Wi-Fi' },
      create: {
        slug: 'wifi',
        name: 'Wi-Fi',
      },
    }),
    prisma.amenity.upsert({
      where: { slug: 'air-conditioning' },
      update: { name: 'Air conditioning' },
      create: {
        slug: 'air-conditioning',
        name: 'Air conditioning',
      },
    }),
    prisma.amenity.upsert({
      where: { slug: 'parking' },
      update: { name: 'Parking' },
      create: {
        slug: 'parking',
        name: 'Parking',
      },
    }),
  ]);

  await prisma.propertyAmenity.createMany({
    data: amenities.map((amenity) => ({
      propertyId: property.id,
      amenityId: amenity.id,
    })),
    skipDuplicates: true,
  });

  // Demo property image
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

  // Nightly prices for the next 60 days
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