import { z } from "zod";
import { DIMS, metricByKey, TIME_DIMS } from "./metrics.js";

export const PERIODS = ["7d", "30d", "90d", "month", "prev_month", "12m", "custom"] as const;
const uuid = z.uuid();

const period = {
  period: z.enum(PERIODS).default("30d"),
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  teamId: uuid.optional(),
  clientId: uuid.optional(),
  typeId: uuid.optional(),
  priority: z.enum(["critical", "high", "medium", "low"]).optional(),
  assigneeId: uuid.optional(),
};
const customOk = (q: { period: string; from?: string; to?: string }) =>
  q.period !== "custom" || (!!q.from && !!q.to && q.from <= q.to && Date.parse(q.to) - Date.parse(q.from) <= 731 * 86_400_000);
const badPeriod = { path: ["to"], message: "invalid_period" };

export const filtersSchema = z.object(period).refine(customOk, badPeriod);
export const dataSchema = z.object({ ...period, metric: z.string().max(40), groupBy: z.enum(DIMS).optional() }).refine(customOk, badPeriod);

export const widgetSchema = z.object({
  id: z.string().min(1).max(40),
  type: z.enum(["number", "line", "bar", "table"]),
  metric: z.string().max(40),
  groupBy: z.enum(DIMS).nullable().default(null),
  title: z.string().trim().max(60).optional(),
  width: z.number().int().min(1).max(4),
}).superRefine((w, c) => {
  const m = metricByKey(w.metric);
  const isTime = !!w.groupBy && (TIME_DIMS as readonly string[]).includes(w.groupBy);
  const bad = !m ? "metric" : w.type === "number" ? (w.groupBy ? "groupBy" : null)
    : !w.groupBy || !m.dims.includes(w.groupBy) || (w.type === "line" && !isTime) ? "groupBy" : null;
  if (bad) c.addIssue({ code: "custom", path: [bad], message: "invalid" });
});

export const dashboardSchema = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(240).default(""),
  visibility: z.enum(["private", "shared", "org"]).default("private"),
  teamIds: z.array(uuid).max(50).default([]),
  roles: z.array(z.enum(["admin", "manager", "coordinator", "technician"])).max(4).default([]),
  widgets: z.array(widgetSchema).max(24),
  filters: filtersSchema,
});

export const defaultRolesSchema = z.object({ roles: z.array(z.enum(["admin", "manager", "coordinator", "technician"])).max(4) });

export type Widget = z.infer<typeof widgetSchema>;
export type DashboardInput = z.infer<typeof dashboardSchema>;
export type DataQuery = z.infer<typeof dataSchema>;
