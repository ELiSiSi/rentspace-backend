import { Transform } from 'class-transformer';
import { ApiProperty } from '@nestjs/swagger';
import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class CreateUnitDto {
  @ApiProperty({ maxLength: 120 })
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name!: string;

  @ApiProperty({
    type: 'integer',
    minimum: 1,
    maximum: 50,
  })
  @IsInt()
  @Min(1)
  @Max(50)
  maxGuests!: number;

  @ApiProperty({ enum: ['EGP', 'USD', 'EUR', 'GBP'] })
  @IsIn(['EGP', 'USD', 'EUR', 'GBP'])
  currency!: string;

  @ApiProperty({
    type: String,
    pattern: '^(0|[1-9]\\d{0,17})$',
    description: 'Cleaning fee in integer minor currency units',
  })
  @IsString()
  @Matches(/^(0|[1-9]\d{0,17})$/)
  cleaningFeeMinor!: string;
}
