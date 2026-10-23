import { Controller, Get } from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';

import { HealthService } from './health.service';

@ApiTags('Health')
@Controller('health')
export class HealthController {
  constructor(
    private readonly healthService: HealthService,
  ) {}

  @Get('live')
  @ApiOperation({ summary: 'Check whether the application is alive' })
  live() {
    return this.healthService.live();
  }

  @Get('ready')
  @ApiOperation({ summary: 'Check database and Redis readiness' })
  @ApiOkResponse({ description: 'Required dependencies are ready' })
  @ApiServiceUnavailableResponse({
    description: 'A required dependency is unavailable',
  })
  ready() {
    return this.healthService.ready();
  }
}
