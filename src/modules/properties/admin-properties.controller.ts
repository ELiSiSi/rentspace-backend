import { Body, Controller, Param, Patch, UseGuards } from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { PropertiesService } from './properties.service';
import { UpdatePropertyStatusDto } from './dto/update-property-status.dto';

@Controller('admin/properties')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN)
export class AdminPropertiesController {
  constructor(private readonly propertiesService: PropertiesService) {}

  @Patch(':id/status')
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
