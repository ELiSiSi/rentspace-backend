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
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';

import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';

import { BookingsService } from './bookings.service';
import { CreateHoldDto } from './dto/create-hold.dto';

@ApiTags('Bookings')
@ApiBearerAuth('bearer')
@Controller('bookings')
@UseGuards(JwtAuthGuard)
export class BookingsController {
  constructor(
    private readonly bookingsService: BookingsService,
  ) {}

  @Post('holds')
  @ApiOperation({
    summary: 'Create a five-minute booking hold from a valid quote',
  })
  @ApiHeader({
    name: 'Idempotency-Key',
    required: true,
    description: 'Unique key used to safely retry the same request',
  })
  @ApiCreatedResponse({
    description: 'Booking hold created successfully',
  })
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
  })
  @ApiOkResponse({
    description: 'The current user bookings, newest first',
  })
  listMine(
    @CurrentUser('userId') userId: string,
  ) {
    return this.bookingsService.listMine(userId);
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Cancel a booking belonging to the authenticated user',
  })
  @ApiOkResponse({
    description: 'Booking cancelled successfully',
  })
  cancel(
    @CurrentUser('userId') userId: string,
    @Param('id') bookingId: string,
  ) {
    return this.bookingsService.cancel(userId, bookingId);
  }
}
