import type { Role } from "../common/tenant.guard.js";
import type { Widget } from "./dashboards.schemas.js";

/** Painéis prontos: existem sem ninguém configurar nada. Nome e descrição são traduzidos no front. */
export interface Template { key: string; roles: Role[]; period: "7d" | "30d" | "90d"; widgets: Widget[] }

const w = (id: string, type: Widget["type"], metric: string, width: number, groupBy: Widget["groupBy"] = null): Widget => ({ id, type, metric, groupBy, width });
const LEADS: Role[] = ["admin", "manager", "coordinator"];

export const TEMPLATES: Template[] = [
  { key: "operations", roles: LEADS, period: "30d", widgets: [
    w("a", "number", "opened", 1), w("b", "number", "closed", 1), w("c", "number", "backlog", 1), w("d", "number", "sla_resolution", 1),
    w("e", "line", "opened", 2, "day"), w("f", "line", "backlog", 2, "day"),
    w("g", "number", "first_response_time", 1), w("h", "number", "resolution_time", 1), w("i", "number", "sla_breached_open", 1), w("j", "number", "csat", 1),
    w("k", "bar", "workload", 2, "assignee"), w("l", "table", "closed", 2, "client"),
  ] },
  { key: "mine", roles: ["technician"], period: "30d", widgets: [
    w("a", "number", "workload", 1), w("b", "number", "closed", 1), w("c", "number", "sla_resolution", 1), w("d", "number", "hours", 1),
    w("e", "line", "closed", 2, "day"), w("f", "bar", "workload", 2, "priority"),
    w("g", "number", "first_response_time", 2), w("h", "number", "csat", 2),
  ] },
  { key: "satisfaction", roles: LEADS, period: "90d", widgets: [
    w("a", "number", "csat", 1), w("b", "number", "csat_score", 1), w("c", "number", "nps", 1), w("d", "number", "sla_first_response", 1),
    w("e", "line", "csat", 2, "week"), w("f", "line", "nps", 2, "month"),
    w("g", "table", "csat", 2, "assignee"), w("h", "table", "csat", 2, "client"),
  ] },
  { key: "ai", roles: ["admin", "manager"], period: "30d", widgets: [
    w("a", "number", "ai_runs", 1), w("b", "number", "ai_resolution", 1), w("c", "number", "ai_helped", 2),
    w("d", "line", "ai_runs", 2, "day"), w("e", "line", "ai_resolution", 2, "week"),
  ] },
];

export const templatesFor = (role: Role) => TEMPLATES.filter((t) => t.roles.includes(role));
export const defaultTemplate = (role: Role) => (role === "technician" ? "mine" : "operations");
