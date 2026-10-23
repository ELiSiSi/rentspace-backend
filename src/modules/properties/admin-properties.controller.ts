import { Body, Controller, Param, Patch, UseGuards } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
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
import { PropertiesService } from './properties.service';
import { UpdatePropertyStatusDto } from './dto/update-property-status.dto';

@ApiTags('Properties')
@ApiBearerAuth('bearer')
@Controller('admin/properties')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN)
export class AdminPropertiesController {
  constructor(private readonly propertiesService: PropertiesService) {}

  @Patch(':id/status')
  @ApiOperation({
    summary: 'Publish or suspend a property',
    description: 'Requires an authenticated user with the ADMIN role.',
  })
  @ApiOkResponse({ description: 'Property moderation status updated' })
  @ApiBadRequestResponse({ description: 'Status value is invalid' })
  @ApiUnauthorizedResponse({ description: 'Authentication is required' })
  @ApiForbiddenResponse({ description: 'The caller must have the ADMIN role' })
  @ApiNotFoundResponse({ description: 'Property not found' })
  setStatus(
    @CurrentUser('userId') adminId: string,
    @Param('id') propertyId: string,
    @Body() dto: UpdatePropertyStatusDto,
  ) {
    return this.propertiesService.setStatus(
      adminId,
      propertyId,
      dto.status,
    );
  }
}
