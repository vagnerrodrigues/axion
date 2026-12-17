import { migrate, migrationsDir } from "@axion/db";

export default async function setup() {
  const owner = process.env.DATABASE_URL ?? "postgres://axion_owner:axion_owner@localhost:5432/axion";
  const app = process.env.DATABASE_APP_URL ?? "postgres://axion_app:axion_app@localhost:5432/axion";
  await migrate(owner, migrationsDir, decodeURIComponent(new URL(app).password));
}
