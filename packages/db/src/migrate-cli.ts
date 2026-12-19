import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { migrate } from "./migrate.ts";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL não definido");
const appUrl = process.env.DATABASE_APP_URL;
const appPassword = appUrl ? decodeURIComponent(new URL(appUrl).password) : undefined;
const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "migrations");
const admins = (process.env.PLATFORM_ADMIN_EMAILS ?? "").split(",").filter((e) => e.trim());
const ran = await migrate(url, dir, appPassword, admins, process.env.PLATFORM_ADMIN_INITIAL_PASSWORD);
console.log(ran.length ? `Migrações aplicadas: ${ran.join(", ")}` : "Banco já atualizado");
