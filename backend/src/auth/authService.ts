import crypto from 'node:crypto';
import type { PublicAuthUser, UserRecord } from '../types.js';

export interface AuthTokenClaims {
  sub: string;
  username: string;
  iat: number;
  exp: number;
  provider: 'ashlok' | 'supabase';
}

function base64UrlEncode(buf: Buffer | string): string {
  const raw = typeof buf === 'string' ? Buffer.from(buf, 'utf8') : buf;
  return raw.toString('base64').replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

function base64UrlDecode(str: string): Buffer {
  const padded = str.replaceAll('-', '+').replaceAll('_', '/') + '==='.slice((str.length + 3) % 4);
  return Buffer.from(padded, 'base64');
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expectedHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export class AuthService {
  private jwtSecret: string;
  private supabaseJwtSecret: string | null;

  constructor(opts?: { jwtSecret?: string; supabaseJwtSecret?: string | null }) {
    this.jwtSecret = opts?.jwtSecret || process.env.JWT_SECRET || 'ashlok-dev-only-jwt-secret-change-me';
    this.supabaseJwtSecret = opts?.supabaseJwtSecret ?? (process.env.SUPABASE_JWT_SECRET || null);
  }

  signToken(user: Pick<UserRecord, 'id' | 'username'>, ttlSeconds = 60 * 60 * 24 * 14): string {
    const now = Math.floor(Date.now() / 1000);
    const header = base64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
    const payload = base64UrlEncode(
      JSON.stringify({
        sub: user.id,
        username: user.username,
        iat: now,
        exp: now + ttlSeconds,
        provider: 'ashlok',
      })
    );
    const signature = crypto
      .createHmac('sha256', this.jwtSecret)
      .update(`${header}.${payload}`)
      .digest();
    return `${header}.${payload}.${base64UrlEncode(signature)}`;
  }

  verifyToken(token: string): AuthTokenClaims | null {
    const parts = token.trim().split('.');
    if (parts.length !== 3) return null;
    const [headerB64, payloadB64, sigB64] = parts;

    const verifyWithSecret = (secret: string): boolean => {
      const expectedSig = crypto
        .createHmac('sha256', secret)
        .update(`${headerB64}.${payloadB64}`)
        .digest();
      const actualSig = base64UrlDecode(sigB64);
      return expectedSig.length === actualSig.length && crypto.timingSafeEqual(expectedSig, actualSig);
    };

    let provider: 'ashlok' | 'supabase' = 'ashlok';
    if (!verifyWithSecret(this.jwtSecret)) {
      if (this.supabaseJwtSecret && verifyWithSecret(this.supabaseJwtSecret)) {
        provider = 'supabase';
      } else {
        return null;
      }
    }

    try {
      const parsed = JSON.parse(base64UrlDecode(payloadB64).toString('utf8')) as {
        sub?: string;
        username?: string;
        email?: string;
        user_metadata?: { username?: string };
        iat?: number;
        exp?: number;
      };
      if (!parsed.sub) return null;
      const now = Math.floor(Date.now() / 1000);
      if (parsed.exp && parsed.exp < now) return null;
      const username =
        parsed.username || parsed.user_metadata?.username || parsed.email?.split('@')[0] || 'Player';
      return {
        sub: parsed.sub,
        username,
        iat: parsed.iat ?? now,
        exp: parsed.exp ?? now + 3600,
        provider,
      };
    } catch {
      return null;
    }
  }

  toPublicUser(user: UserRecord): PublicAuthUser {
    return {
      id: user.id,
      username: user.username,
      email: user.email ?? undefined,
      ratings: { ...user.ratings },
      gamesPlayed: user.gamesPlayed,
      wins: user.wins,
      draws: user.draws,
      losses: user.losses,
    };
  }
}
