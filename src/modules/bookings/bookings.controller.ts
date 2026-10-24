import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UseGuards,
  Query,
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
  ApiHeader,
  ApiOkResponse,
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
import { CreateHoldDto } from './dto/create-hold.dto';
import { BookingListQueryDto } from './dto/booking-list-query.dto';

@ApiTags('Bookings')
@ApiBearerAuth('bearer')
@Controller('bookings')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.GUEST)
export class BookingsController {
  constructor(
    private readonly bookingsService: BookingsService,
  ) {}

  @Post('holds')
  @Throttle({ default: { limit: 200, ttl: 60_000 } })
  @RedisRateLimit({ bucket: 'bookings:holds', limit: 200, windowSeconds: 60 })
  @ApiOperation({
    summary: 'Create a five-minute booking hold from a valid quote',
    description: 'Requires an authenticated user with the GUEST role.',
  })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description: 'Unique key used to safely retry the same request',
  })
  @ApiCreatedResponse({
    description: 'Booking hold created successfully',
  })
  @ApiBadRequestResponse({ description: 'Request payload or key is invalid' })
  @ApiUnauthorizedResponse({ description: 'Authentication is required' })
  @ApiForbiddenResponse({ description: 'The caller must have the GUEST role' })
  @ApiNotFoundResponse({ description: 'Quote not found' })
  @ApiConflictResponse({ description: 'Quote or requested dates conflict' })
  createHold(
    @CurrentUser('userId') userId: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() dto: CreateHoldDto,
  ) {
    return this.bookingsService.createHold(
      userId,
      dto,
      idempotencyKey,
    );
  }

  @Get('me')
  @ApiOperation({
    summary: 'List bookings belonging to the authenticated user',
    description: 'Requires an authenticated user with the GUEST role.',
  })
  @ApiOkResponse({
    description: 'The current user bookings, newest first',
  })
  @ApiUnauthorizedResponse({ description: 'Authentication is required' })
  @ApiForbiddenResponse({ description: 'The caller must have the GUEST role' })
  listMine(
    @CurrentUser('userId') userId: string,
    @Query() query: BookingListQueryDto,
  ) {
    return this.bookingsService.listMine(userId, query);
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Cancel a booking belonging to the authenticated user',
    description: 'Requires an authenticated user with the GUEST role.',
  })
  @ApiOkResponse({
    description: 'Booking cancelled successfully',
  })
  @ApiUnauthorizedResponse({ description: 'Authentication is required' })
  @ApiForbiddenResponse({ description: 'The caller must have the GUEST role' })
  @ApiNotFoundResponse({ description: 'Booking not found' })
  @ApiConflictResponse({ description: 'Booking is not cancellable' })
  cancel(
    @CurrentUser('userId') userId: string,
    @Param('id') bookingId: string,
  ) {
    return this.bookingsService.cancel(userId, bookingId);
  }
}
