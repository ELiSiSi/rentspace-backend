import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiConflictResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { UserRole } from '@prisma/client';

import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';

import { UnitsService } from './units.service';
import { CreateBlockDto } from './dto/create-block.dto';
import { AvailabilityQueryDto } from './dto/availability-query.dto';
import { CreateUnitDto } from './dto/create-unit.dto';
import { UpdateUnitDto } from './dto/update-unit.dto';
import { UpsertNightlyPricesDto } from './dto/upsert-nightly-prices.dto';

@ApiTags('Units')
@Controller()
export class UnitsController {
  constructor(private readonly unitsService: UnitsService) {}

  @Post('host/properties/:propertyId/units')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.HOST)
  @ApiBearerAuth('bearer')
  @ApiOperation({
    summary: 'Create a unit for a property owned by the host',
    description: 'Requires an authenticated user with the HOST role.',
  })
  @ApiCreatedResponse({ description: 'Unit created successfully' })
  @ApiBadRequestResponse({ description: 'Unit payload is invalid' })
  @ApiUnauthorizedResponse({ description: 'Authentication is required' })
  @ApiForbiddenResponse({ description: 'The caller must have the HOST role' })
  @ApiNotFoundResponse({ description: 'Property not found or not owned' })
  createForHost(
    @CurrentUser('userId') hostId: string,
    @Param('propertyId') propertyId: string,
    @Body() dto: CreateUnitDto,
  ) {
    return this.unitsService.createForHost(hostId, propertyId, dto);
  }

  @Patch('host/units/:id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.HOST)
  @ApiBearerAuth('bearer')
  @ApiOperation({
    summary: 'Update a unit owned by the host',
    description: 'Requires an authenticated user with the HOST role.',
  })
  @ApiOkResponse({ description: 'Unit updated' })
  @ApiBadRequestResponse({ description: 'Unit payload is invalid' })
  @ApiUnauthorizedResponse({ description: 'Authentication is required' })
  @ApiForbiddenResponse({ description: 'The caller must have the HOST role' })
  @ApiNotFoundResponse({ description: 'Unit not found or not owned' })
  updateForHost(
    @CurrentUser('userId') hostId: string,
    @Param('id') unitId: string,
    @Body() dto: UpdateUnitDto,
  ) {
    return this.unitsService.updateForHost(hostId, unitId, dto);
  }

  @Put('host/units/:id/nightly-prices')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.HOST)
  @ApiBearerAuth('bearer')
  @ApiOperation({
    summary: 'Create or update nightly prices for a unit',
    description: 'Requires an authenticated user with the HOST role.',
  })
  @ApiOkResponse({ description: 'Nightly price rows upserted' })
  @ApiBadRequestResponse({ description: 'Price data is invalid' })
  @ApiUnauthorizedResponse({ description: 'Authentication is required' })
  @ApiForbiddenResponse({ description: 'The caller must have the HOST role' })
  @ApiNotFoundResponse({ description: 'Unit not found or not owned' })
  upsertNightlyPrices(
    @CurrentUser('userId') hostId: string,
    @Param('id') unitId: string,
    @Body() dto: UpsertNightlyPricesDto,
  ) {
    return this.unitsService.upsertNightlyPricesForHost(
      hostId,
      unitId,
      dto,
    );
  }

  @Post('host/units/:id/blocks')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.HOST)
  @ApiBearerAuth('bearer')
  @ApiOperation({
    summary: 'Host: block dates for an owned unit',
    description: 'Requires an authenticated user with the HOST role.',
  })
  @ApiCreatedResponse({
    description: 'Availability block created successfully',
  })
  @ApiBadRequestResponse({ description: 'Block date range is invalid' })
  @ApiUnauthorizedResponse({ description: 'Authentication is required' })
  @ApiForbiddenResponse({ description: 'The caller must have the HOST role' })
  @ApiNotFoundResponse({ description: 'Unit not found or not owned' })
  @ApiConflictResponse({ description: 'Block conflicts with existing dates' })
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
  @ApiBadRequestResponse({ description: 'Date range is invalid' })
  @ApiNotFoundResponse({ description: 'Unit not found' })
  getAvailability(
    @Param('id') unitId: string,
    @Query() query: AvailabilityQueryDto,
  ) {
    return this.unitsService.getAvailability(unitId, query);
  }
}
