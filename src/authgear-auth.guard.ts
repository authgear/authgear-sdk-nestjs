import {
  CanActivate,
  type ExecutionContext,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AUTHGEAR_REQUEST_PROPERTY, IS_PUBLIC_KEY } from './authgear.constants';
import { AuthgearTokenService } from './authgear-token.service';
import { AuthgearUnavailableError } from './authgear.errors';

// RFC 6750 section 2.1: "Bearer" 1*SP b64token, and nothing else.
const BEARER_HEADER = /^Bearer +([A-Za-z0-9\-._~+/]+=*)$/i;

@Injectable()
export class AuthgearAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tokenService: AuthgearTokenService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const request = context.switchToHttp().getRequest();
    const token = this.extractToken(request);
    if (!token) {
      throw new UnauthorizedException('Missing or malformed bearer token');
    }

    try {
      const claims = await this.tokenService.verifyToken(token);
      request[AUTHGEAR_REQUEST_PROPERTY] = claims;
      return true;
    } catch (err) {
      if (err instanceof AuthgearUnavailableError) {
        throw new ServiceUnavailableException('Authgear is unavailable');
      }
      throw new UnauthorizedException('Invalid bearer token');
    }
  }

  private extractToken(request: {
    headers?: Record<string, string | undefined>;
  }): string | undefined {
    const header = request.headers?.authorization;
    if (!header) return undefined;
    return BEARER_HEADER.exec(header)?.[1];
  }
}
