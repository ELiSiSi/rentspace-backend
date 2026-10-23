import { ApiProperty } from '@nestjs/swagger';
import {
  IsNotEmpty,
  IsString,
  MaxLength,
} from 'class-validator';

export class CreateHoldDto {
  @ApiProperty({
    description: 'ID of the server-generated quote to reserve',
    example: 'clx1234567890quote',
    maxLength: 128,
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  quoteId!: string;
}
