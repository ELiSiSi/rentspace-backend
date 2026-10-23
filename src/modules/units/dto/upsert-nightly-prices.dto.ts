import { Type } from 'class-transformer';
import { ApiProperty } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsString,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';

export class NightlyPriceInputDto {
  @ApiProperty({
    type: String,
    format: 'date',
    pattern: '^\\d{4}-\\d{2}-\\d{2}$',
  })
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  date!: string;

  @ApiProperty({
    type: String,
    pattern: '^(0|[1-9]\\d{0,17})$',
    description: 'Price in integer minor currency units',
  })
  @IsString()
  @Matches(/^(0|[1-9]\d{0,17})$/)
  @MaxLength(18)
  priceMinor!: string;
}

export class UpsertNightlyPricesDto {
  @ApiProperty({
    type: [NightlyPriceInputDto],
    minItems: 1,
    maxItems: 365,
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(365)
  @ValidateNested({ each: true })
  @Type(() => NightlyPriceInputDto)
  prices!: NightlyPriceInputDto[];
}
