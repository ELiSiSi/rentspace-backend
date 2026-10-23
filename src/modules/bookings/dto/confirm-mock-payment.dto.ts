import { ApiProperty } from '@nestjs/swagger';
import {
  IsNotEmpty,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';

export class ConfirmMockPaymentDto {
  @ApiProperty({
    description: 'ID of the booking hold to confirm payment for',
    example: 'clx1234567890booking',
  })
  @IsString()
  @IsNotEmpty()
  @Matches(/\S/, { message: 'bookingId must not be empty' })
  @MaxLength(128)
  bookingId!: string;
}
