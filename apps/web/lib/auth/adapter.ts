/**
 * AXION auth adapter.
 *
 * The login UI talks only to this interface. `httpAuthAdapter` calls apps/api
 * (/v1/auth/*); `mockAuthAdapter` simulates it so the screen can be demoed
 * without the backend (NEXT_PUBLIC_AUTH_ADAPTER=mock).
 */

export type DiscoverResult =
  | { method: "password" }
  | { method: "sso"; ssoUrl: string; provider: string };

export interface Tenant {
  id: string;
  name: string;
  /** Optional, shown under the name when the API sends it. */
  role?: string;
  lastAccessAt?: string; // ISO date
}

export type AuthResult =
  | { status: "ok" }
  | { status: "mfa_required"; mfaToken: string }
  | { status: "select_tenant"; tenants: Tenant[] }; // most recently used first

export type AuthErrorCode = "invalid_credentials" | "rate_limited" | "invalid_code" | "network";

export class AuthError extends Error {
  constructor(
    public code: AuthErrorCode,
    public details: { attemptsLeft?: number; retryAfterSeconds?: number } = {},
  ) {
    super(code);
  }
}

export interface AuthAdapter {
  discover(email: string): Promise<DiscoverResult>;
  signInWithPassword(email: string, password: string, opts?: { remember?: boolean }): Promise<AuthResult>;
  verifyMfa(mfaToken: string, code: string, opts?: { trustDevice?: boolean }): Promise<AuthResult>;
  selectTenant(tenantId: string): Promise<{ status: "ok" }>;
  requestPasswordReset(email: string): Promise<void>;
}

/* ------------------------------------------------------------------ */
/* Mock: any email + password of 8+ chars, any 6-digit code.            */
/* @acme.com.br and @globex.com simulate mandatory SSO.                 */
/* ------------------------------------------------------------------ */

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const SSO_DOMAINS: Record<string, string> = { "acme.com.br": "Microsoft Entra ID", "globex.com": "Okta" };
const MOCK_TENANTS: Tenant[] = [
  { id: "t_northwind", name: "Northwind Serviços de TI", role: "Admin", lastAccessAt: new Date().toISOString() },
  { id: "t_atlas", name: "Atlas Consultoria SAP", role: "N2", lastAccessAt: new Date(Date.now() - 864e5).toISOString() },
  { id: "t_orion", name: "Orion Managed Services", role: "Contracts", lastAccessAt: new Date(Date.now() - 6 * 864e5).toISOString() },
];
const MAX_ATTEMPTS = 5;
let fails = 0;
let lockedUntil = 0;

export const mockAuthAdapter: AuthAdapter = {
  async discover(email) {
    await wait(150);
    const domain = email.split("@")[1]?.toLowerCase() ?? "";
    const provider = SSO_DOMAINS[domain];
    return provider ? { method: "sso", provider, ssoUrl: `#sso-${domain}` } : { method: "password" };
  },
  async signInWithPassword(_email, password) {
    await wait(800);
    if (Date.now() < lockedUntil) {
      throw new AuthError("rate_limited", { retryAfterSeconds: Math.ceil((lockedUntil - Date.now()) / 1000) });
    }
    if (password.length < 8) {
      fails++;
      if (fails >= MAX_ATTEMPTS) {
        fails = 0;
        lockedUntil = Date.now() + 30_000;
        throw new AuthError("rate_limited", { retryAfterSeconds: 30 });
      }
      throw new AuthError("invalid_credentials", { attemptsLeft: MAX_ATTEMPTS - fails });
    }
    fails = 0;
    return { status: "mfa_required", mfaToken: "mock-mfa-token" };
  },
  async verifyMfa(_token, code) {
    await wait(700);
    if (!/^\d{6}$/.test(code)) throw new AuthError("invalid_code");
    return { status: "select_tenant", tenants: MOCK_TENANTS };
  },
  async selectTenant() {
    await wait(500);
    return { status: "ok" };
  },
  async requestPasswordReset() {
    await wait(800);
  },
};

/* ------------------------------------------------------------------ */
/* HTTP: apps/api /v1/auth/*.                                           */
/* MFA and password reset have no endpoint yet, so they use the mock.   */
/* ------------------------------------------------------------------ */

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";
/**
 * Interim: the session token lives in sessionStorage until the web app gets a
 * same-site BFF that keeps it in an httpOnly cookie.
 */
export const SESSION_KEY = "axion.session";
const getToken = () => { try { return sessionStorage.getItem(SESSION_KEY); } catch { return null; } };
const setToken = (t: string) => { try { sessionStorage.setItem(SESSION_KEY, t); } catch {} };

async function post<T>(path: string, body: unknown, auth = false): Promise<T> {
  let res: Response;
  try {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    const token = auth ? getToken() : null;
    if (token) headers.Authorization = `Bearer ${token}`;
    res = await fetch(`${API_URL}/v1/auth/${path}`, { method: "POST", headers, body: JSON.stringify(body) });
  } catch {
    throw new AuthError("network");
  }
  if (res.ok) return (await res.json()) as T;
  if (res.status === 429) {
    const retry = Number(res.headers.get("Retry-After"));
    throw new AuthError("rate_limited", { retryAfterSeconds: Number.isFinite(retry) && retry > 0 ? retry : 60 });
  }
  const err = (await res.json().catch(() => ({}))) as { code?: string };
  if (err.code === "invalid_credentials" || res.status === 401) throw new AuthError("invalid_credentials");
  throw new AuthError("network");
}

type ApiLogin =
  | { status: "ok"; token: string; tenantId: string }
  | { status: "select_tenant"; token: string; tenants: Tenant[] };

export const httpAuthAdapter: AuthAdapter = {
  async discover(email) {
    const r = await post<{ method: "password" } | { method: "sso"; ssoUrl: string; provider?: string }>("discover", { email });
    return r.method === "sso" ? { method: "sso", ssoUrl: r.ssoUrl, provider: r.provider ?? "SSO" } : { method: "password" };
  },
  async signInWithPassword(email, password) {
    const r = await post<ApiLogin>("login", { email, password });
    setToken(r.token);
    return r.status === "select_tenant" ? { status: "select_tenant", tenants: r.tenants } : { status: "ok" };
  },
  verifyMfa: mockAuthAdapter.verifyMfa,
  async selectTenant(tenantId) {
    await post("select-tenant", { tenantId }, true);
    return { status: "ok" };
  },
  requestPasswordReset: mockAuthAdapter.requestPasswordReset,
};

/** The adapter the UI uses. NEXT_PUBLIC_AUTH_ADAPTER=mock runs the screen without the API. */
export const authAdapter: AuthAdapter = process.env.NEXT_PUBLIC_AUTH_ADAPTER === "mock" ? mockAuthAdapter : httpAuthAdapter;
