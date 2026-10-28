import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';

import {
  ListingStatus,
  Prisma,
} from '@prisma/client';

import { PrismaService } from '../../database/prisma.service';
import { RedisService } from '../../redis/redis.service';
import { CreatePropertyDto } from './dto/create-property.dto';
import { SearchPropertiesQueryDto } from './dto/search-properties-query.dto';
import { UpdatePropertyDto } from './dto/update-property.dto';

const SEARCH_CACHE_TTL_SECONDS = 60;
const SEARCH_CACHE_VERSION_KEY = 'properties:search:version';

const propertyDetailsInclude = {
  images: {
    orderBy: { sortOrder: 'asc' as const },
  },
  amenities: {
    include: {
      amenity: true,
    },
  },
  units: {
    where: { isActive: true },
    select: {
      id: true,
      name: true,
      maxGuests: true,
      currency: true,
      cleaningFeeMinor: true,
    },
  },
} satisfies Prisma.PropertyInclude;

type PropertyDetails = Prisma.PropertyGetPayload<{
  include: typeof propertyDetailsInclude;
}>;

type SerializedProperty = Omit<PropertyDetails, 'units'> & {
  units: Array<
    Omit<PropertyDetails['units'][number], 'cleaningFeeMinor'> & {
      cleaningFeeMinor: string;
    }
  >;
};

export interface PublishedPropertySearchResult {
  items: SerializedProperty[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

function serializeProperty(
  property: PropertyDetails,
): SerializedProperty {
  return {
    ...property,
    units: property.units.map((unit) => ({
      ...unit,
      cleaningFeeMinor: unit.cleaningFeeMinor.toString(),
    })),
  };
}

@Injectable()
export class PropertiesService {
  private readonly logger = new Logger(PropertiesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  async createForHost(
    hostId: string,
    input: CreatePropertyDto,
  ): Promise<SerializedProperty> {
    const property = await this.prisma.$transaction(async (tx) => {
      const amenityIds = await this.resolveAmenityIds(
        tx,
        input.amenitySlugs ?? [],
      );

      return tx.property.create({
        data: {
          hostId,
          title: input.title,
          description: input.description,
          city: input.city,
          address: input.address,
          status: ListingStatus.DRAFT,
          images: {
            create: (input.imageUrls ?? []).map((url, sortOrder) => ({
              url,
              sortOrder,
            })),
          },
          amenities: {
            create: amenityIds.map((amenityId) => ({
              amenity: { connect: { id: amenityId } },
            })),
          },
        },
        include: propertyDetailsInclude,
      });
    });

    await this.invalidateSearchCache();

    return serializeProperty(property);
  }

  async listPublished(
    params: SearchPropertiesQueryDto = new SearchPropertiesQueryDto(),
  ): Promise<PublishedPropertySearchResult> {
    const page = params.page ?? 1;
    const limit = params.limit ?? 20;
    const city = params.city?.trim() ?? '';

    const where: Prisma.PropertyWhereInput = {
      status: ListingStatus.PUBLISHED,
    };

    if (city) {
      where.city = {
        contains: city,
        mode: 'insensitive',
      };
    }

    let cacheKey: string | undefined;

    try {
      const version =
        (await this.redis.get(SEARCH_CACHE_VERSION_KEY)) ?? '0';

      const searchParams = encodeURIComponent(
        JSON.stringify({
          city: city.toLowerCase(),
          page,
          limit,
        }),
      );

      cacheKey = `properties:search:v${version}:${searchParams}`;

      const cached = await this.redis.get(cacheKey);

      if (cached !== null) {
        try {
          return JSON.parse(cached) as PublishedPropertySearchResult;
        } catch {
          this.logger.warn(
            'Invalid property search cache entry; fetching from PostgreSQL.',
          );
        }
      }
    } catch {
      cacheKey = undefined;
      this.logger.warn(
        'Redis search cache unavailable; fetching from PostgreSQL.',
      );
    }

    const [items, total] = await this.prisma.$transaction([
      this.prisma.property.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        include: propertyDetailsInclude,
      }),
      this.prisma.property.count({ where }),
    ]);

    const result: PublishedPropertySearchResult = {
      items: items.map(serializeProperty),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    };

    if (cacheKey) {
      try {
        await this.redis.setWithTtl(
          cacheKey,
          JSON.stringify(result),
          SEARCH_CACHE_TTL_SECONDS,
        );
      } catch {
        this.logger.warn(
          'Could not write property search results to Redis.',
        );
      }
    }

    return result;
  }

  async findPublishedById(
    id: string,
  ): Promise<SerializedProperty> {
    const property = await this.prisma.property.findFirst({
      where: {
        id,
        status: ListingStatus.PUBLISHED,
      },
      include: propertyDetailsInclude,
    });

    if (!property) {
      throw new NotFoundException('Property not found.');
    }

    return serializeProperty(property);
  }

async updateForHost(
  hostId: string,
  propertyId: string,
  input: UpdatePropertyDto,
): Promise<SerializedProperty> {
  if (Object.keys(input).length === 0) {
    throw new BadRequestException(
      'At least one property field must be provided.',
    );
  }

  const data: Prisma.PropertyUpdateInput = {};

  if (input.title !== undefined) {
    data.title = input.title;
  }

  if (input.description !== undefined) {
    data.description = input.description;
  }

  if (input.city !== undefined) {
    data.city = input.city;
  }

  if (input.address !== undefined) {
    data.address = input.address;
  }

  const property = await this.prisma.$transaction(async (tx) => {
    // Lock the property row and verify ownership atomically.
    const lockedProperties = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id"
      FROM "properties"
      WHERE "id" = ${propertyId}
        AND "hostId" = ${hostId}
      FOR UPDATE
    `;

    if (lockedProperties.length === 0) {
      throw new NotFoundException('Property not found.');
    }

    const lockedPropertyId = lockedProperties[0].id;

    // Only update scalar fields when values were supplied.
    if (Object.keys(data).length > 0) {
      await tx.property.update({
        where: { id: lockedPropertyId },
        data,
      });
    }

    if (input.imageUrls !== undefined) {
      await tx.propertyImage.deleteMany({
        where: { propertyId: lockedPropertyId },
      });

      if (input.imageUrls.length > 0) {
        await tx.propertyImage.createMany({
          data: input.imageUrls.map((url, sortOrder) => ({
            propertyId: lockedPropertyId,
            url,
            sortOrder,
          })),
        });
      }
    }

    if (input.amenitySlugs !== undefined) {
      const amenityIds = await this.resolveAmenityIds(
        tx,
        input.amenitySlugs,
      );

      await tx.propertyAmenity.deleteMany({
        where: { propertyId: lockedPropertyId },
      });

      if (amenityIds.length > 0) {
        await tx.propertyAmenity.createMany({
          data: amenityIds.map((amenityId) => ({
            propertyId: lockedPropertyId,
            amenityId,
          })),
        });
      }
    }

    return tx.property.findUniqueOrThrow({
      where: { id: lockedPropertyId },
      include: propertyDetailsInclude,
    });
  });

  await this.invalidateSearchCache();

  return serializeProperty(property);
}

async setStatus(
  adminId: string,
  propertyId: string,
  status: Extract<ListingStatus, 'PUBLISHED' | 'SUSPENDED'>,
): Promise<SerializedProperty> {
  const property = await this.prisma.$transaction(async (tx) => {
    const lockedProperties = await tx.$queryRaw<
     Array<{ id: string; status: string }>
    >`
      SELECT "id", "status"::text AS "status"
      FROM "properties"
      WHERE "id" = ${propertyId}
      FOR UPDATE
    `;

    if (lockedProperties.length === 0) {
      throw new NotFoundException('Property not found.');
    }

    const existingStatus = lockedProperties[0].status;

    const updatedProperty = await tx.property.update({
      where: { id: lockedProperties[0].id },
      data: { status },
      include: propertyDetailsInclude,
    });

    await tx.auditEvent.create({
      data: {
        actorId: adminId,
        action:
          status === ListingStatus.PUBLISHED
            ? 'PROPERTY_PUBLISHED'
            : 'PROPERTY_SUSPENDED',
        entityType: 'Property',
        entityId: propertyId,
        metadata: {
          previousStatus: existingStatus,
          newStatus: status,
        },
      },
    });

    return serializeProperty(updatedProperty);
  });

  await this.invalidateSearchCache();

  return property;
}
  private async invalidateSearchCache(): Promise<void> {
    try {
      await this.redis.increment(SEARCH_CACHE_VERSION_KEY);
    } catch {
      this.logger.warn(
        'Could not invalidate property search cache; existing entries may remain until their TTL expires.',
      );
    }
  }

  private async resolveAmenityIds(
    tx: Prisma.TransactionClient,
    slugs: string[],
  ): Promise<string[]> {
    if (slugs.length === 0) {
      return [];
    }

    const amenities = await tx.amenity.findMany({
      where: { slug: { in: slugs } },
      select: { id: true, slug: true },
    });

    if (amenities.length !== slugs.length) {
      const found = new Set(amenities.map((amenity) => amenity.slug));
      const unknownSlugs = slugs.filter((slug) => !found.has(slug));

      throw new BadRequestException(
        `Unknown amenity slugs: ${unknownSlugs.join(', ')}`,
      );
    }

    return amenities.map((amenity) => amenity.id);
  }
}