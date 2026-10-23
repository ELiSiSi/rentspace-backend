import { Type } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { BookingStatus } from '@prisma/client';

export class BookingListQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({ maxLength: 128 })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  cursor?: string;
}

export class AdminBookingQueryDto extends BookingListQueryDto {
  @ApiPropertyOptional({
    enum: BookingStatus,
    enumName: 'BookingStatus',
  })
  @IsOptional()
  @IsEnum(BookingStatus)
  status?: BookingStatus;
}
