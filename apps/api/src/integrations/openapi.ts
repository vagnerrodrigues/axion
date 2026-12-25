import { Controller, Get, Injectable, RequestMethod } from "@nestjs/common";
import { HTTP_CODE_METADATA, METHOD_METADATA, PATH_METADATA, ROUTE_ARGS_METADATA } from "@nestjs/common/constants.js";
import { RouteParamtypes } from "@nestjs/common/enums/route-paramtypes.enum.js";
import { DiscoveryService, MetadataScanner } from "@nestjs/core";
import { z, type ZodType } from "zod";
import { API_SCOPE_KEY, type ScopedRoute } from "../auth/api-scope.js";
import { ZodPipe } from "../common/zod.pipe.js";

type Schema = Record<string, unknown> & { properties?: Record<string, Schema>; required?: string[] };
interface Arg { data?: unknown; pipes?: unknown[] }

const toSchema = (s: ZodType): Schema => { const { $schema: _, ...rest } = z.toJSONSchema(s, { io: "input", unrepresentable: "any" }) as Schema; return rest; };
const error = (description: string) => ({ description, content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } });

/**
 * OpenAPI montado das próprias rotas: entra o que tem @ApiScope, com o esquema que a rota usa para validar.
 * Assim o documento não descola do código.
 */
@Injectable()
export class OpenApiService {
  private doc?: object;
  constructor(private readonly discovery: DiscoveryService, private readonly scanner: MetadataScanner) {}

  document() { return (this.doc ??= this.build()); }

  private build() {
    const paths: Record<string, Record<string, unknown>> = {};
    for (const { instance, metatype } of this.discovery.getControllers()) {
      if (!instance || !metatype) continue;
      const base = String(Reflect.getMetadata(PATH_METADATA, metatype) ?? "");
      const proto = Object.getPrototypeOf(instance) as Record<string, (...a: unknown[]) => unknown>;
      for (const name of this.scanner.getAllMethodNames(proto)) {
        const handler = proto[name]!;
        const scoped = Reflect.getMetadata(API_SCOPE_KEY, handler) as ScopedRoute | undefined;
        if (!scoped) continue;
        const method = RequestMethod[Reflect.getMetadata(METHOD_METADATA, handler) as number]!.toLowerCase();
        const sub = String(Reflect.getMetadata(PATH_METADATA, handler) ?? "/");
        const path = `/v1/${[base, sub].map((p) => p.replace(/^\/|\/$/g, "")).filter(Boolean).join("/")}`.replace(/:(\w+)/g, "{$1}");
        const args = Object.entries((Reflect.getMetadata(ROUTE_ARGS_METADATA, metatype, name) ?? {}) as Record<string, Arg>).map(([k, a]) => ({ type: Number(k.split(":")[0]), ...a }));
        const schemaOf = (type: number) => args.filter((a) => a.type === type).flatMap((a) => a.pipes ?? []).find((p): p is ZodPipe<unknown> => p instanceof ZodPipe)?.schema;
        const query = schemaOf(RouteParamtypes.QUERY);
        const body = schemaOf(RouteParamtypes.BODY);
        const q = query && toSchema(query);
        const ok = String((Reflect.getMetadata(HTTP_CODE_METADATA, handler) as number | undefined) ?? (method === "post" ? 201 : 200));
        (paths[path] ??= {})[method] = {
          operationId: `${metatype.name.replace(/Controller$/, "")}_${name}`, summary: scoped.summary, tags: [scoped.scope.split(":")[0]], description: `Scope: \`${scoped.scope}\``,
          security: [{ token: [] }], "x-scope": scoped.scope,
          parameters: [
            ...[...path.matchAll(/\{(\w+)\}/g)].map((m) => ({ name: m[1], in: "path", required: true, schema: { type: "string", format: "uuid" } })),
            ...Object.entries(q?.properties ?? {}).map(([k, schema]) => ({ name: k, in: "query", required: !!q!.required?.includes(k), schema })),
            ...args.filter((a) => a.type === RouteParamtypes.QUERY && typeof a.data === "string").map((a) => ({ name: a.data, in: "query", required: false, schema: { type: "string" } })),
          ],
          ...(body ? { requestBody: { required: true, content: { "application/json": { schema: toSchema(body) } } } } : {}),
          responses: { [ok]: { description: "OK", content: { "application/json": { schema: {} } } }, 400: error("Invalid input"), 401: error("Missing, expired or revoked token"), 403: error("Token without the scope, or role not allowed"), 404: error("Not found"), 409: error("Conflict"), 429: error("Rate limit") },
        };
      }
    }
    paths["/v1/hooks/{token}"] = { post: {
      operationId: "Hooks_receive", summary: "Start a flow from another system", tags: ["hooks"], security: [],
      description: "The address comes from the flow with the \"webhook\" trigger. The JSON body is available to the flow as event.body. Send Idempotency-Key to retry safely.",
      parameters: [{ name: "token", in: "path", required: true, schema: { type: "string" } }, { name: "Idempotency-Key", in: "header", required: false, schema: { type: "string", maxLength: 200 } }],
      requestBody: { required: true, content: { "application/json": { schema: { type: "object", additionalProperties: true } } } },
      responses: { 200: { description: "OK", content: { "application/json": { schema: { type: "object", required: ["started"], properties: { started: { type: "boolean" }, instanceId: { type: "string", format: "uuid" }, reason: { type: "string", enum: ["condition", "already_running", "duplicate"] } } } } } },
        404: error("Unknown address"), 409: error("Flow is not active"), 413: error("Body over 64 KB"), 422: error("The flow could not start with this body") },
    } };
    return {
      openapi: "3.1.0",
      info: { title: "AXION API", version: "1", description: "Create a token in Settings > API. Send it as `Authorization: Bearer axn_…`. A token acts as the person who created it, limited to its scopes." },
      ...(process.env.PUBLIC_URL ? { servers: [{ url: process.env.PUBLIC_URL }] } : {}),
      paths: Object.fromEntries(Object.entries(paths).sort(([a], [b]) => a.localeCompare(b))),
      components: {
        securitySchemes: { token: { type: "http", scheme: "bearer" } },
        schemas: { Error: { type: "object", required: ["code"], properties: { code: { type: "string" } }, additionalProperties: true } },
      },
    };
  }
}

/** Público: descreve só o formato da API, sem dado de ninguém. */
@Controller("openapi.json")
export class OpenApiController {
  constructor(private readonly svc: OpenApiService) {}
  @Get() get() { return this.svc.document(); }
}
