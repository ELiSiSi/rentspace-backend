import {
  IsDateString,
  IsInt,
  IsString,
  Matches,
  Min,
} from 'class-validator';

export class CreateQuoteDto {
  @IsString()
  @Matches(/\S/, { message: 'unitId must not be empty' })
  unitId!: string;

  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'checkIn must use YYYY-MM-DD format',
  })
  checkIn!: string;

  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/, {
    message: 'checkOut must use YYYY-MM-DD format',
  })
  checkOut!: string;

  @IsInt()
  @Min(1)
  guestCount!: number;
}
