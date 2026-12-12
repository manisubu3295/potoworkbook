import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ThrottlerGuard } from '@nestjs/throttler';
import { readToken } from '../auth/auth.guard';
import { config } from './config';

const jwt = new JwtService({ secret: config.jwtSecret });

/**
 * Rate limits count per signed-in user, not per address: a whole office behind one internet
 * connection (one public IP) must not share a single allowance. Only a token with a valid
 * signature counts as a user, so made-up tokens cannot be used to dodge the limit;
 * everything else (sign-in, public links, bad tokens) counts per address.
 */
@Injectable()
export class UserThrottlerGuard extends ThrottlerGuard {
  protected async getTracker(req: Record<string, any>): Promise<string> {
    const token = readToken(req);
    if (token) {
      try {
        const { sub } = jwt.verify<{ sub: string }>(token);
        if (sub) return `user:${sub}`;
      } catch {
        /* invalid or expired: fall back to the address */
      }
    }
    return `ip:${req.ip ?? req.socket?.remoteAddress ?? 'unknown'}`;
  }
}
