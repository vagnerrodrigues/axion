import type { Priority, Status } from "@/lib/desk/api";

export type FieldType = "text" | "textarea" | "number" | "date" | "select" | "checkbox";
export interface CatalogField { key: string; label: string; type: FieldType; required?: boolean; options?: string[] }
export interface CatalogItem {
  id: string; name: string; description: string | null; categoryId: string | null; defaultPriority: Priority; defaultTeamId: string | null;
  fields: CatalogField[]; requiresApproval: boolean; approverId: string | null; approverName: string | null; status: "active" | "inactive"; sortOrder: number;
}
export interface Approver { identityId: string; name: string; role: string }
export interface Approval { id: string; approverId: string; approverName: string; status: "pending" | "approved" | "rejected"; comment: string | null; decidedAt: string | null }
export interface MyApprovals {
  tickets: { id: string; number: number; subject: string; priority: Priority; requestedAt: string }[];
  changes: { id: string; number: number; title: string; risk: Risk; type: ChangeType; plannedStart: string | null; requestedAt: string }[];
}

export const PROBLEM_STATUSES = ["open", "investigating", "known_error", "resolved", "closed"] as const;
export type ProblemStatus = (typeof PROBLEM_STATUSES)[number];
export interface ProblemRow {
  id: string; number: number; title: string; status: ProblemStatus; priority: Priority; ownerId: string | null; ownerName: string | null;
  createdAt: string; updatedAt: string; incidents: number;
}
export interface Problem {
  id: string; number: number; title: string; description: string | null; status: ProblemStatus; priority: Priority; ownerId: string | null;
  rootCause: string | null; workaround: string | null; resolvedAt: string | null; createdAt: string;
  incidents: { id: string; number: number; subject: string; status: Status; priority: Priority; createdAt: string }[];
  changes: { id: string; number: number; title: string; status: ChangeStatus }[];
}

export const CHANGE_STATUSES = ["draft", "pending_approval", "approved", "rejected", "scheduled", "in_progress", "completed", "failed", "cancelled"] as const;
export type ChangeStatus = (typeof CHANGE_STATUSES)[number];
export type ChangeType = "standard" | "normal" | "emergency";
export type Risk = "low" | "medium" | "high";
export interface ChangeRow {
  id: string; number: number; title: string; type: ChangeType; risk: Risk; status: ChangeStatus; plannedStart: string | null; plannedEnd: string | null;
  ownerName: string | null; clientName: string | null; releaseId: string | null; updatedAt: string;
}
export interface Change {
  id: string; number: number; title: string; description: string | null; type: ChangeType; risk: Risk; status: ChangeStatus;
  ownerId: string | null; clientOrgId: string | null; problemId: string | null; releaseId: string | null;
  plannedStart: string | null; plannedEnd: string | null; actualStart: string | null; actualEnd: string | null;
  implementationPlan: string | null; rollbackPlan: string | null; testPlan: string | null; closureNotes: string | null; createdAt: string;
  approvals: Approval[]; problem: { id: string; number: number; title: string } | null; release: { id: string; number: number; name: string } | null;
  client: { id: string; name: string } | null;
  conflicts: { id: string; number: number; title: string; status: ChangeStatus; plannedStart: string; plannedEnd: string }[];
}
export const RELEASE_STATUSES = ["planned", "in_progress", "released", "cancelled"] as const;
export type ReleaseStatus = (typeof RELEASE_STATUSES)[number];
export interface ReleaseRow {
  id: string; number: number; name: string; version: string | null; status: ReleaseStatus; plannedDate: string | null; releasedAt: string | null;
  ownerName: string | null; changesTotal: number; changesDone: number;
}
export interface Release extends Omit<ReleaseRow, "ownerName" | "changesTotal" | "changesDone"> {
  description: string | null; ownerId: string | null;
  changes: { id: string; number: number; title: string; status: ChangeStatus; risk: Risk; plannedStart: string | null }[];
}

export const code = (prefix: "PRB" | "CHG" | "REL", n: number) => `${prefix}-${n}`;

/** ISO → valor de <input type="datetime-local"> no fuso do navegador, e o caminho de volta. */
export const toLocalInput = (iso: string | null) => {
  if (!iso) return "";
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};
export const fromLocalInput = (v: string) => (v ? new Date(v).toISOString() : null);
