import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsNotEmpty,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';

export class ConfirmMockPaymentDto {
  @ApiProperty({
    description: 'ID of the booking hold to confirm payment for',
    example: 'clx1234567890booking',
    maxLength: 128,
  })
  @IsString()
  @IsNotEmpty()
  @Matches(/\S/, { message: 'bookingId must not be empty' })
  @MaxLength(128)
  bookingId!: string;

  @ApiPropertyOptional({
    enum: ['SUCCEEDED', 'FAILED'],
    default: 'SUCCEEDED',
  })
  @IsOptional()
  @IsIn(['SUCCEEDED', 'FAILED'])
  outcome?: 'SUCCEEDED' | 'FAILED';
}
