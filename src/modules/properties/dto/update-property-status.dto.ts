import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';
import { ListingStatus } from '@prisma/client';

type PropertyModerationStatus = Extract<
  ListingStatus,
  'PUBLISHED' | 'SUSPENDED'
>;

export class UpdatePropertyStatusDto {
  @ApiProperty({
    enum: [
      ListingStatus.PUBLISHED,
      ListingStatus.SUSPENDED,
    ],
    description: 'The moderation status to apply to the property.',
  })
  @IsIn(
    [
      ListingStatus.PUBLISHED,
      ListingStatus.SUSPENDED,
    ],
    {
      message: 'status must be PUBLISHED or SUSPENDED',
    },
  )
  status!: PropertyModerationStatus;
}
