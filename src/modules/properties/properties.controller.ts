import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';

import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiBadRequestResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';

import { UserRole } from '@prisma/client';

import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';

import { CreatePropertyDto } from './dto/create-property.dto';
import { UpdatePropertyDto } from './dto/update-property.dto';
import { PropertiesService } from './properties.service';

@ApiTags('Properties')
@Controller()
export class PropertiesController {
  constructor(
    private readonly propertiesService: PropertiesService,
  ) {}

  @Get('properties')
  @ApiOperation({ summary: 'Search published properties' })
  @ApiOkResponse({ description: 'Published properties returned' })
  @ApiQuery({ name: 'city', type: 'string', required: false })
  @ApiQuery({
    name: 'page',
    type: 'integer',
    required: false,
    minimum: 1,
    default: 1,
  })
  @ApiQuery({
    name: 'limit',
    type: 'integer',
    required: false,
    minimum: 1,
    maximum: 50,
    default: 20,
  })
  listPublished(
    @Query('city') city?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.propertiesService.listPublished({
      city,
      page,
      limit,
    });
  }

  @Get('properties/:id')
  @ApiOperation({ summary: 'Get published property details' })
  @ApiOkResponse({ description: 'Property details returned' })
  @ApiNotFoundResponse({ description: 'Published property not found' })
  getPublishedById(
    @Param('id') id: string,
  ) {
    return this.propertiesService.findPublishedById(id);
  }

  @Post('host/properties')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.HOST)
  @ApiBearerAuth('bearer')
  @ApiOperation({ summary: 'Create a property as its host' })
  @ApiCreatedResponse({ description: 'Property created as a draft' })
  @ApiBadRequestResponse({ description: 'Property payload is invalid' })
  @ApiUnauthorizedResponse({ description: 'Authentication is required' })
  @ApiForbiddenResponse({ description: 'The caller must have the HOST role' })
  createForHost(
    @CurrentUser('userId') hostId: string,
    @Body() dto: CreatePropertyDto,
  ) {
    return this.propertiesService.createForHost(hostId, dto);
  }

  @Patch('host/properties/:id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.HOST)
  @ApiBearerAuth('bearer')
  @ApiOperation({
    summary: 'Update a property owned by the current host',
    description: 'Requires an authenticated user with the HOST role.',
  })
  @ApiOkResponse({ description: 'Property updated' })
  @ApiBadRequestResponse({ description: 'Property payload is invalid' })
  @ApiUnauthorizedResponse({ description: 'Authentication is required' })
  @ApiForbiddenResponse({ description: 'The caller must have the HOST role' })
  @ApiNotFoundResponse({ description: 'Property not found or not owned' })
  updateForHost(
    @CurrentUser('userId') hostId: string,
    @Param('id') propertyId: string,
    @Body() dto: UpdatePropertyDto,
  ) {
    return this.propertiesService.updateForHost(
      hostId,
      propertyId,
      dto,
    );
  }
}
