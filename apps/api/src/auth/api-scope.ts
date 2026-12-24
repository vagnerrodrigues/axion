import { SetMetadata } from "@nestjs/common";

export const API_TOKEN_PREFIX = "axn_";
export const API_SCOPES = ["tickets:read", "tickets:write", "clients:read", "flows:read", "flows:run"] as const;
export type ApiScope = (typeof API_SCOPES)[number];
export interface ScopedRoute { scope: ApiScope; summary: string }

export const API_SCOPE_KEY = "axion:apiScope";
/** Abre a rota para token de API com este escopo e a publica no OpenAPI. Sem isto, token não entra. */
export const ApiScope = (scope: ApiScope, summary: string) => SetMetadata(API_SCOPE_KEY, { scope, summary } satisfies ScopedRoute);
