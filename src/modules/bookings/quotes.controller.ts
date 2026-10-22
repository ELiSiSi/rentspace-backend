import {
  Body,
  Controller,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';

import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { BookingsService } from './bookings.service';
import { CreateQuoteDto } from './dto/create-quote.dto';

@ApiTags('Quotes')
@ApiBearerAuth('bearer')
@Controller()
export class QuotesController {
  constructor(
    private readonly bookingsService: BookingsService,
  ) {}

  @Post('quotes')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Calculate a server-side price quote' })
  @ApiCreatedResponse({
    description: 'Quote created and valid for 15 minutes',
  })
  createQuote(
    @CurrentUser('userId') userId: string,
    @Body() dto: CreateQuoteDto,
  ) {
    return this.bookingsService.createQuote(userId, dto);
  }
}
