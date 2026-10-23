import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiUnauthorizedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { UserRole } from '@prisma/client';

import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { AdminBookingQueryDto } from './dto/booking-list-query.dto';
import { BookingsService } from './bookings.service';

@ApiTags('Admin Bookings')
@ApiBearerAuth('bearer')
@Controller('admin/bookings')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN)
export class AdminBookingsController {
  constructor(private readonly bookingsService: BookingsService) {}

  @Get()
  @ApiOperation({
    summary: 'List bookings for administrative review',
    description: 'Requires an authenticated user with the ADMIN role.',
  })
  @ApiOkResponse({ description: 'A page of bookings' })
  @ApiUnauthorizedResponse({ description: 'Authentication is required' })
  @ApiForbiddenResponse({ description: 'The caller must have the ADMIN role' })
  listBookings(@Query() query: AdminBookingQueryDto) {
    return this.bookingsService.listForAdmin(query);
  }
}
