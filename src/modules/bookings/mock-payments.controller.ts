import {
  Body,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { RedisRateLimit } from '../../common/decorators/redis-rate-limit.decorator';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiHeader,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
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
import { BookingsService } from '../bookings/bookings.service';
import { ConfirmMockPaymentDto } from '../bookings/dto/confirm-mock-payment.dto';

@ApiTags('Payments')
@ApiBearerAuth('bearer')
@Controller('payments/mock')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.GUEST)
export class MockPaymentsController {
  constructor(
    private readonly bookingsService: BookingsService,
  ) {}

  @Post('confirm')
  @Throttle({ default: { limit: 50, ttl: 60_000 } })
  @RedisRateLimit({ bucket: 'payments:mock-confirm', limit: 50, windowSeconds: 60 })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Confirm a booking using the synchronous mock payment provider',
    description: 'Requires an authenticated user with the GUEST role.',
  })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description: 'Unique key used to safely retry the same payment request',
  })
  @ApiOkResponse({
    description: 'Mock payment succeeded and booking confirmed',
  })
  @ApiBadRequestResponse({ description: 'Payment request or key is invalid' })
  @ApiUnauthorizedResponse({ description: 'Authentication is required' })
  @ApiForbiddenResponse({ description: 'The caller must have the GUEST role' })
  @ApiNotFoundResponse({ description: 'Booking not found' })
  @ApiConflictResponse({ description: 'Hold expired or state conflicts' })
  confirm(
    @CurrentUser('userId') userId: string,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() dto: ConfirmMockPaymentDto,
  ) {
    return this.bookingsService.confirmMockPayment(
      userId,
      dto,
      idempotencyKey,
    );
  }
}
