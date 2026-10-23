import { ApiProperty } from '@nestjs/swagger';
import {
  IsDateString,
  IsNotEmpty,
  Matches,
} from 'class-validator';

export class AvailabilityQueryDto {
  @ApiProperty({
    format: 'date',
    example: '2027-06-01',
    description: 'Start date (inclusive), format YYYY-MM-DD',
  })
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsNotEmpty()
  startDate!: string;

  @ApiProperty({
    format: 'date',
    example: '2027-06-30',
    description: 'End date (exclusive), format YYYY-MM-DD',
  })
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsNotEmpty()
  endDate!: string;
}
