import {
  Body,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';

import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { BookingsService } from '../bookings/bookings.service';
import { ConfirmMockPaymentDto } from '../bookings/dto/confirm-mock-payment.dto';

@ApiTags('Payments')
@ApiBearerAuth('bearer')
@Controller('payments/mock')
@UseGuards(JwtAuthGuard)
export class MockPaymentsController {
  constructor(
    private readonly bookingsService: BookingsService,
  ) {}

  @Post('confirm')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Confirm a booking using the synchronous mock payment provider',
  })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description: 'Unique key used to safely retry the same payment request',
  })
  @ApiOkResponse({
    description: 'Mock payment succeeded and booking confirmed',
  })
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
