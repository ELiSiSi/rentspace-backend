import {
  Body,
  Controller,
  Post,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { RedisRateLimit } from '../../common/decorators/redis-rate-limit.decorator';
import {
  ApiBearerAuth,
  ApiBadRequestResponse,
  ApiCreatedResponse,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';

import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { RolesGuard } from '../auth/guards/roles.guard';
import { UserRole } from '@prisma/client';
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
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @RedisRateLimit({ bucket: 'quotes:create', limit: 60, windowSeconds: 60 })
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.GUEST)
  @ApiOperation({
    summary: 'Calculate a server-side price quote',
    description: 'Requires an authenticated user with the GUEST role.',
  })
  @ApiCreatedResponse({
    description: 'Quote created and valid for 15 minutes',
  })
  @ApiBadRequestResponse({ description: 'Quote payload is invalid' })
  @ApiUnauthorizedResponse({ description: 'Authentication is required' })
  @ApiForbiddenResponse({ description: 'The caller must have the GUEST role' })
  @ApiNotFoundResponse({ description: 'Unit not found' })
  @ApiConflictResponse({ description: 'Requested dates cannot be quoted' })
  createQuote(
    @CurrentUser('userId') userId: string,
    @Body() dto: CreateQuoteDto,
  ) {
    return this.bookingsService.createQuote(userId, dto);
  }
}
