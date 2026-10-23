import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { UserRole } from '@prisma/client';

import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';

import { UnitsService } from './units.service';
import { CreateBlockDto } from './dto/create-block.dto';
import { AvailabilityQueryDto } from './dto/availability-query.dto';

@ApiTags('Units')
@Controller()
export class UnitsController {
  constructor(private readonly unitsService: UnitsService) {}

  @Post('host/units/:id/blocks')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.HOST)
  @ApiBearerAuth('bearer')
  @ApiOperation({
    summary: 'Host: block dates for an owned unit',
  })
  @ApiCreatedResponse({
    description: 'Availability block created successfully',
  })
  createBlock(
    @CurrentUser('userId') hostId: string,
    @Param('id') unitId: string,
    @Body() dto: CreateBlockDto,
  ) {
    return this.unitsService.createBlockForHost(
      hostId,
      unitId,
      dto,
    );
  }

  @Get('units/:id/availability')
  @ApiOperation({
    summary: 'Check unit availability and nightly prices',
  })
  @ApiOkResponse({
    description: 'Availability, blocked dates, and nightly prices',
  })
  getAvailability(
    @Param('id') unitId: string,
    @Query() query: AvailabilityQueryDto,
  ) {
    return this.unitsService.getAvailability(unitId, query);
  }
}
