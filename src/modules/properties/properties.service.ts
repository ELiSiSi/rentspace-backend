import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import {
  ListingStatus,
  Prisma,
} from '@prisma/client';

import { PrismaService } from '../../database/prisma.service';
import { CreatePropertyDto } from './dto/create-property.dto';
import { UpdatePropertyDto } from './dto/update-property.dto';

interface PropertySearchParams {
  city?: string;
  page?: string | number;
  limit?: string | number;
}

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
  constructor(
    private readonly prisma: PrismaService,
  ) {}

  async createForHost(
    hostId: string,
    input: CreatePropertyDto,
  ): Promise<SerializedProperty> {
    const property = await this.prisma.property.create({
      data: {
        hostId,
        title: input.title,
        description: input.description,
        city: input.city,
        address: input.address,
        status: ListingStatus.DRAFT,
      },
      include: propertyDetailsInclude,
    });

    return serializeProperty(property);
  }

  async listPublished(params: PropertySearchParams = {}) {
    const parsedPage = Number.parseInt(
      String(params.page ?? '1'),
      10,
    );

    const parsedLimit = Number.parseInt(
      String(params.limit ?? '20'),
      10,
    );

    const page = Number.isFinite(parsedPage)
      ? Math.max(1, parsedPage)
      : 1;

    const limit = Number.isFinite(parsedLimit)
      ? Math.min(50, Math.max(1, parsedLimit))
      : 20;

    const where: Prisma.PropertyWhereInput = {
      status: ListingStatus.PUBLISHED,
    };

    if (params.city?.trim()) {
      where.city = {
        contains: params.city.trim(),
        mode: 'insensitive',
      };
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

    return {
      items: items.map(serializeProperty),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    };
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

    const existing = await this.prisma.property.findFirst({
      where: {
        id: propertyId,
        hostId,
      },
      select: { id: true },
    });

    if (!existing) {
      throw new NotFoundException('Property not found.');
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

    const property = await this.prisma.property.update({
      where: { id: existing.id },
      data,
      include: propertyDetailsInclude,
    });

    return serializeProperty(property);
  }

  async setStatus(
    adminId: string,
    propertyId: string,
    status: Extract<ListingStatus, 'PUBLISHED' | 'SUSPENDED'>,
  ): Promise<SerializedProperty> {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.property.findUnique({
        where: { id: propertyId },
        select: {
          id: true,
          status: true,
        },
      });

      if (!existing) {
        throw new NotFoundException('Property not found.');
      }

      const property = await tx.property.update({
        where: { id: propertyId },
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
            previousStatus: existing.status,
            newStatus: status,
          },
        },
      });

      return serializeProperty(property);
    });
  }
}
