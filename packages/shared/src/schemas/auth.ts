import { z } from 'zod';

export const loginSchema = z.object({
  tenant: z.string().trim().toLowerCase().min(2).max(63),
  email: z.email().trim().toLowerCase(),
  password: z.string().min(1).max(200),
});
export type LoginInput = z.infer<typeof loginSchema>;

export const refreshSchema = z.object({
  refreshToken: z.string().min(20).max(200),
});
export type RefreshInput = z.infer<typeof refreshSchema>;

/**
 * Body of /auth/refresh and /auth/logout. The back office sends nothing: its
 * refresh token travels in an httpOnly cookie (M4 hardening). The offline POS
 * keeps sending it in the body, because it must survive without the network
 * cookie jar of a browser tab (it lives in IndexedDB on the till).
 */
export const refreshRequestSchema = z.object({ refreshToken: z.string().min(20).max(200).optional() });
export type RefreshRequest = z.infer<typeof refreshRequestSchema>;

/** Header with which a browser client asks for cookie mode on login / refresh. */
export const AUTH_COOKIE_MODE_HEADER = 'x-auth-mode';
export const REFRESH_COOKIE = 'mbr_rt';

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  /** Access-token lifetime in seconds. */
  expiresIn: number;
}

/** What the signed-in user may do and where; drives menus and buttons in the UI. */
export interface SessionGrant {
  permission: string;
  /** `'all'` for an all-locations assignment, otherwise the covered location ids. */
  locations: 'all' | string[];
}

export interface MeResponse {
  user: { id: string; email: string; fullName: string; locale: 'ar' | 'en' };
  tenant: { id: string; slug: string; name: string; planCode: string; features: string[] };
  grants: SessionGrant[];
}
