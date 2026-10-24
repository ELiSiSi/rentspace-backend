import {
  BadRequestException,
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';

import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Prisma, UserRole } from '@prisma/client';
import { compare, hash } from 'bcryptjs';

import { PrismaService } from '../../database/prisma.service';

export interface RegisterInput {
  email: string;
  password: string;
  fullName: string;
}

export interface LoginInput {
  email: string;
  password: string;
}

export interface PublicUser {
  id: string;
  email: string;
  fullName: string;
  role: UserRole;
  createdAt: Date;
}

@Injectable()
export class AuthService {
  private readonly accessTokenTtl: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
  ) {
    this.accessTokenTtl = this.parseAccessTokenTtl(
      this.configService.get<string>('JWT_ACCESS_TTL', '15m'),
    );
  }

  async register(input: RegisterInput) {
    this.validatePasswordByteLength(input.password);

    const email = input.email.trim().toLowerCase();
    const fullName = input.fullName.trim();

    const passwordHash = await hash(input.password, 12);

    try {
      const user = await this.prisma.user.create({
        data: {
          email,
          fullName,
          passwordHash,
          role: UserRole.GUEST,
        },
        select: {
          id: true,
          email: true,
          fullName: true,
          role: true,
          createdAt: true,
        },
      });

      return this.createAuthResponse(user);
    } catch (error: unknown) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          'An account with this email already exists.',
        );
      }

      throw error;
    }
  }

  async login(input: LoginInput) {
    if (Buffer.byteLength(input.password, 'utf8') > 72) {
      throw new UnauthorizedException('Invalid email or password.');
    }

    const email = input.email.trim().toLowerCase();

    const user = await this.prisma.user.findUnique({
      where: { email },
    });

    if (!user) {
      throw new UnauthorizedException('Invalid email or password.');
    }

    const passwordMatches = await compare(
      input.password,
      user.passwordHash,
    );

    if (!passwordMatches) {
      throw new UnauthorizedException('Invalid email or password.');
    }

    return this.createAuthResponse({
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      role: user.role,
      createdAt: user.createdAt,
    });
  }

  private validatePasswordByteLength(password: string): void {
    const byteLength = Buffer.byteLength(password, 'utf8');

    if (byteLength > 72) {
      throw new BadRequestException(
        'Password must not exceed 72 bytes when encoded as UTF-8.',
      );
    }
  }

  private parseAccessTokenTtl(value: string): number {
    const match = /^(\d+)(s|m|h|d)?$/.exec(value.trim());

    if (!match) {
      throw new Error(
        'JWT_ACCESS_TTL must be a positive duration such as 900, 15m, 1h, or 1d.',
      );
    }

    const amount = Number(match[1]);
    const multipliers: Record<'s' | 'm' | 'h' | 'd', number> = {
      s: 1,
      m: 60,
      h: 60 * 60,
      d: 24 * 60 * 60,
    };
    const unit = (match[2] ?? 's') as 's' | 'm' | 'h' | 'd';
    const multiplier = multipliers[unit];
    const seconds = amount * multiplier;

    if (!Number.isSafeInteger(seconds) || seconds < 60 || seconds > 86_400) {
      throw new Error('JWT_ACCESS_TTL must be between 60 seconds and 24 hours.');
    }

    return seconds;
  }

  private async createAuthResponse(user: PublicUser) {
    const secret = this.configService.getOrThrow<string>(
      'JWT_ACCESS_SECRET',
    );

    const accessToken = await this.jwtService.signAsync(
      {
        sub: user.id,
        email: user.email,
        role: user.role,
      },
      {
        secret,
        expiresIn: this.accessTokenTtl,
      },
    );

    return {
      accessToken,
      tokenType: 'Bearer',
      expiresIn: this.accessTokenTtl,
      user,
    };
  }
}
