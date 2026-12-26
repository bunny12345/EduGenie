import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import type { Response } from 'express';
import { performance } from 'perf_hooks';
import { OwnerAuthService } from './owner-auth.service';

async function authenticateOwner(context: ExecutionContext, auth: OwnerAuthService, requireMfa: boolean) {
  const http = context.switchToHttp();
  const req = http.getRequest();
  const timed = ['true', '1'].includes(process.env.PERFORMANCE_LOGGING || '');
  const start = timed ? performance.now() : 0;
  try {
    req.owner = await auth.authenticate(req.headers.authorization, requireMfa);
    return true;
  } finally {
    if (timed) http.getResponse<Response>().append('Server-Timing', `owner_auth;dur=${(performance.now() - start).toFixed(2)}`);
  }
}

@Injectable()
export class OwnerGuard implements CanActivate {
  constructor(private readonly ownerAuth: OwnerAuthService) {}

  canActivate(context: ExecutionContext) {
    return authenticateOwner(context, this.ownerAuth, true);
  }
}

@Injectable()
export class OwnerIdentityGuard implements CanActivate {
  constructor(private readonly ownerAuth: OwnerAuthService) {}

  canActivate(context: ExecutionContext) {
    return authenticateOwner(context, this.ownerAuth, false);
  }
}
