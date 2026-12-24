# syntax=docker/dockerfile:1.7
# Imagens de produção do AXION. Um Dockerfile, dois alvos:
#   --target api  -> API NestJS (também roda as migrações: comando "migrate")
#   --target web  -> Next.js em modo standalone
ARG NODE_VERSION=22

FROM node:${NODE_VERSION}-bookworm-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH NEXT_TELEMETRY_DISABLED=1
RUN corepack enable
WORKDIR /repo

# ---------- manifests: só os package.json do workspace (cache do install) ----------
# Pega todo apps/* e packages/* sozinho: um pacote novo não exige mexer aqui.
FROM base AS manifests
COPY . /src
RUN cd /src && mkdir -p /out \
 && cp pnpm-lock.yaml pnpm-workspace.yaml package.json /out/ \
 && for f in apps/*/package.json packages/*/package.json; do \
      mkdir -p "/out/$(dirname "$f")" && cp "$f" "/out/$f"; \
    done

# ---------- build: instala tudo e compila o monorepo ----------
FROM base AS build
COPY --from=manifests /out ./
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile
COPY . .
# Vazio = o navegador chama /v1 na mesma origem (o proxy encaminha para a API).
ARG NEXT_PUBLIC_API_URL=""
ARG NEXT_PUBLIC_AUTH_ADAPTER=http
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL NEXT_PUBLIC_AUTH_ADAPTER=$NEXT_PUBLIC_AUTH_ADAPTER
RUN pnpm build

# ---------- dependências de produção da API ----------
FROM base AS api-deps
COPY --from=manifests /out ./
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm install --frozen-lockfile --prod --filter "@axion/api..."

# ---------- alvo: api ----------
FROM node:${NODE_VERSION}-bookworm-slim AS api
ENV NODE_ENV=production API_PORT=4000
WORKDIR /repo
COPY --from=api-deps /repo ./
COPY --from=build /repo/packages/db/dist packages/db/dist
COPY --from=build /repo/packages/db/src packages/db/src
COPY --from=build /repo/packages/db/migrations packages/db/migrations
COPY --from=build /repo/packages/flow/dist packages/flow/dist
COPY --from=build /repo/apps/api/dist apps/api/dist
COPY deploy/api-entrypoint.sh /usr/local/bin/axion-api
# sed: tolera checkout com CRLF (Windows)
RUN sed -i 's/\r$//' /usr/local/bin/axion-api && chmod +x /usr/local/bin/axion-api \
  && mkdir -p /data/attachments && chown node:node /data/attachments
ENV ATTACHMENTS_DIR=/data/attachments
USER node
EXPOSE 4000
ENTRYPOINT ["axion-api"]
CMD ["serve"]

# ---------- alvo: web ----------
FROM node:${NODE_VERSION}-bookworm-slim AS web
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
WORKDIR /app
COPY --from=build --chown=node:node /repo/apps/web/.next/standalone ./
COPY --from=build --chown=node:node /repo/apps/web/.next/static apps/web/.next/static
COPY --from=build --chown=node:node /repo/apps/web/public apps/web/public
USER node
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
