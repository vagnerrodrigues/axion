import { Controller, Get } from "@nestjs/common";
import { sql } from "drizzle-orm";
import type { Db } from "@axion/db";
import { InjectDb } from "../db/db.module.js";

@Controller("health")
export class HealthController {
  constructor(@InjectDb() private readonly db: Db) {}

  @Get()
  async check() {
    await this.db.execute(sql`SELECT 1`);
    return { status: "ok" };
  }
}
