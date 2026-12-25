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

export type AuthErrorCode =
  | "invalid_credentials" | "rate_limited" | "invalid_code" | "email_taken" | "validation_failed" | "unauthenticated" | "network"
  | "tenant_pending" | "tenant_rejected" | "no_tenant" | "signup_closed" | "trial_expired";

export class AuthError extends Error {
  constructor(
    public code: AuthErrorCode,
    public details: { attemptsLeft?: number; retryAfterSeconds?: number } = {},
  ) {
    super(code);
  }
}

export type Role = "admin" | "manager" | "coordinator" | "technician" | "requester";

export interface SignUpInput {
  tenantName: string;
  name: string;
  email: string;
  password: string; // 12+ chars, checked again by the API
  locale: "pt-BR" | "en" | "es";
}

export interface Me {
  identity: { id: string; email: string; name: string; locale: string | null; mfaEnabled?: boolean; theme?: "dark" | "light" | "system"; avatarVersion?: string | null };
  tenant: { id: string; name: string; plan?: string; trialEndsAt?: string | null; modules?: Record<string, boolean>; assistantName?: string | null } | null;
  role: Role | null;
  platformAdmin?: boolean;
  platformRole?: "owner" | "admin" | "support" | "viewer" | null;
  /** Modo suporte: operador dentro da organização, só leitura, até expiresAt. */
  support?: { expiresAt: string };
}

export interface AuthAdapter {
  discover(email: string): Promise<DiscoverResult>;
  signInWithPassword(email: string, password: string, opts?: { remember?: boolean }): Promise<AuthResult>;
  verifyMfa(mfaToken: string, code: string): Promise<AuthResult>;
  selectTenant(tenantId: string): Promise<{ status: "ok" }>;
  requestPasswordReset(email: string): Promise<void>;
  /** First access: creates the organization and its admin, and signs in. */
  signUp(input: SignUpInput): Promise<{ status: "ok" | "pending" }>;
  /** Current session, or null when signed out or expired. */
  me(): Promise<Me | null>;
  signOut(): Promise<void>;
}

/**
 * The browser session lives in an httpOnly cookie set by the API (same origin in production):
 * page JavaScript never sees the token. Writes send `x-axion-csrf: 1`, which other sites cannot forge.
 * Only the mock adapter keeps a marker in sessionStorage.
 */
const MOCK_KEY = "axion.session";
const getToken = () => { try { return sessionStorage.getItem(MOCK_KEY); } catch { return null; } };
const setToken = (t: string) => { try { sessionStorage.setItem(MOCK_KEY, t); } catch {} };
const clearToken = () => { try { sessionStorage.removeItem(MOCK_KEY); } catch {} };
/** Headers and credentials for every call to the API from the browser. */
export const API_INIT = { credentials: "include" as const, headers: { "Content-Type": "application/json", "x-axion-csrf": "1" } };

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
const MOCK_PROFILE = "axion.mock.profile";
const mockSave = (me: Me) => { setToken("mock"); try { sessionStorage.setItem(MOCK_PROFILE, JSON.stringify(me)); } catch {} };
const mockMe = (email: string, tenant: Tenant | null, name = email.split("@")[0]): Me => ({
  identity: { id: "i_mock", email, name, locale: null },
  tenant: tenant && { id: tenant.id, name: tenant.name },
  role: "admin",
});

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
    mockSave(mockMe(_email, null));
    return { status: "mfa_required", mfaToken: "mock-mfa-token" };
  },
  async verifyMfa(_token, code) {
    await wait(700);
    if (!/^\d{6}$/.test(code)) throw new AuthError("invalid_code");
    return { status: "select_tenant", tenants: MOCK_TENANTS };
  },
  async selectTenant(tenantId) {
    await wait(500);
    try {
      const me = JSON.parse(sessionStorage.getItem(MOCK_PROFILE) ?? "null") as Me | null;
      if (me) mockSave({ ...me, tenant: MOCK_TENANTS.find((t) => t.id === tenantId) ?? null });
    } catch {}
    return { status: "ok" };
  },
  async requestPasswordReset() {
    await wait(800);
  },
  async signUp(input) {
    await wait(900);
    if (input.email.toLowerCase().startsWith("existe@")) throw new AuthError("email_taken");
    mockSave(mockMe(input.email, { id: "t_new", name: input.tenantName }, input.name));
    return { status: "ok" };
  },
  async me() {
    await wait(200);
    if (!getToken()) return null;
    try { return JSON.parse(sessionStorage.getItem(MOCK_PROFILE) ?? "null") as Me | null; } catch { return null; }
  },
  async signOut() {
    clearToken();
    try { sessionStorage.removeItem(MOCK_PROFILE); } catch {}
  },
};

/* ------------------------------------------------------------------ */
/* HTTP: apps/api /v1/auth/*.                                           */
/* Password reset has no endpoint yet, so it uses the mock.            */
/* ------------------------------------------------------------------ */

export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";
const KNOWN: AuthErrorCode[] = ["invalid_credentials", "invalid_code", "email_taken", "validation_failed", "unauthenticated", "tenant_pending", "tenant_rejected", "no_tenant", "signup_closed", "trial_expired"];

async function call<T>(method: "GET" | "POST", path: string, body?: unknown, auth = false): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}/v1/auth/${path}`, { ...API_INIT, method, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new AuthError("network");
  }
  if (res.status === 204) return undefined as T;
  if (res.ok) return (await res.json()) as T;
  if (res.status === 429) {
    const retry = Number(res.headers.get("Retry-After"));
    throw new AuthError("rate_limited", { retryAfterSeconds: Number.isFinite(retry) && retry > 0 ? retry : 60 });
  }
  const err = (await res.json().catch(() => ({}))) as { code?: AuthErrorCode };
  if (err.code && KNOWN.includes(err.code)) throw new AuthError(err.code);
  if (res.status === 401) throw new AuthError(auth ? "unauthenticated" : "invalid_credentials");
  throw new AuthError("network");
}
const post = <T,>(path: string, body: unknown, auth = false) => call<T>("POST", path, body, auth);

type ApiLogin =
  | { status: "ok"; token: string; tenantId: string }
  | { status: "mfa_required"; token: string }
  | { status: "platform"; token: string }
  | { status: "select_tenant"; token: string; tenants: Tenant[] };

export const httpAuthAdapter: AuthAdapter = {
  async discover(email) {
    const r = await post<{ method: "password" } | { method: "sso"; ssoUrl: string; provider?: string }>("discover", { email });
    return r.method === "sso" ? { method: "sso", ssoUrl: r.ssoUrl, provider: r.provider ?? "SSO" } : { method: "password" };
  },
  async signInWithPassword(email, password) {
    const r = await post<ApiLogin>("login", { email, password });
    if (r.status === "mfa_required") return { status: "mfa_required", mfaToken: r.token };
    return r.status === "select_tenant" ? { status: "select_tenant", tenants: r.tenants } : { status: "ok" };
  },
  async verifyMfa(_mfaToken, code) {
    // A sessão pendente já está guardada; o código a promove a sessão completa.
    const r = await post<ApiLogin>("mfa/verify", { code }, true);
    return r.status === "select_tenant" ? { status: "select_tenant", tenants: r.tenants } : { status: "ok" };
  },
  async selectTenant(tenantId) {
    await post("select-tenant", { tenantId }, true);
    return { status: "ok" };
  },
  requestPasswordReset: mockAuthAdapter.requestPasswordReset,
  async signUp(input) {
    const r = await post<{ status?: "pending"; token?: string }>("signup", input);
    return { status: r.status === "pending" ? "pending" : "ok" };
  },
  async me() {
    try {
      return await call<Me>("GET", "me", undefined, true);
    } catch (e) {
      if (e instanceof AuthError && e.code === "unauthenticated") return null;
      throw e;
    }
  },
  async signOut() {
    try { await post("logout", {}, true); } catch { /* the cookie expires anyway */ }
  },
};

/** The adapter the UI uses. NEXT_PUBLIC_AUTH_ADAPTER=mock runs the screen without the API. */
export const authAdapter: AuthAdapter = process.env.NEXT_PUBLIC_AUTH_ADAPTER === "mock" ? mockAuthAdapter : httpAuthAdapter;
