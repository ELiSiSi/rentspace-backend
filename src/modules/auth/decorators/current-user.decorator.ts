import {
  createParamDecorator,
  ExecutionContext,
} from '@nestjs/common';

import { UserRole } from '@prisma/client';

export interface AuthUser {
  userId: string;
  email: string;
  role: UserRole;
}

export const CurrentUser = createParamDecorator(
  (
    field: keyof AuthUser | undefined,
    context: ExecutionContext,
  ): AuthUser | AuthUser[keyof AuthUser] | undefined => {
    const request = context
      .switchToHttp()
      .getRequest<{ user?: AuthUser }>();

    const user = request.user;

    if (!user) {
      return undefined;
    }

    return field ? user[field] : user;
  },
);
