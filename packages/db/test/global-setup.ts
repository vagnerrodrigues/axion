import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { migrate } from "../src/migrate.js";
import { APP_URL, OWNER_URL } from "./env.js";

export default async function setup() {
  const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "migrations");
  await migrate(OWNER_URL, dir, decodeURIComponent(new URL(APP_URL).password));
}
