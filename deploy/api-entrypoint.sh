#!/bin/sh
# serve   -> sobe a API
# migrate -> aplica as migrações SQL (usa DATABASE_URL, o dono do schema)
set -e
case "$1" in
  serve)   cd /repo/apps/api && exec node dist/main.js ;;
  migrate) cd /repo/packages/db && exec node --experimental-strip-types --no-warnings src/migrate-cli.ts ;;
  *)       exec "$@" ;;
esac
