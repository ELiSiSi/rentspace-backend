import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { RedisRateLimit } from '../../common/decorators/redis-rate-limit.decorator';

import {
  ApiBadRequestResponse,
  ApiCreatedResponse,
  ApiConflictResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';

import { AuthService } from './auth.service';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';

@ApiTags('Authentication')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
  ) {}

  @Post('register')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @RedisRateLimit({ bucket: 'auth:register', limit: 5, windowSeconds: 60 })
  @ApiOperation({ summary: 'Register a new guest account' })
  @ApiCreatedResponse({ description: 'Account created successfully' })
  @ApiBadRequestResponse({ description: 'Registration payload is invalid' })
  @ApiConflictResponse({ description: 'Email is already registered' })
  register(@Body() dto: RegisterDto) {
    return this.authService.register(dto);
  }

  @Post('login')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @RedisRateLimit({
    bucket: 'auth:login',
    limit: 10,
    ipLimit: 30,
    windowSeconds: 60,
    keyByEmail: true,
  })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Authenticate with email and password' })
  @ApiOkResponse({ description: 'Authentication successful' })
  @ApiBadRequestResponse({ description: 'Login payload is invalid' })
  @ApiUnauthorizedResponse({ description: 'Email or password is incorrect' })
  login(@Body() dto: LoginDto) {
    return this.authService.login(dto);
  }
}
