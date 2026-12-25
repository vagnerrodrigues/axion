import { api } from "@/lib/desk/api";
import type { CaseData, Changes, FlowIssue } from "./flow";
import type { FormField } from "./flow-editor";

/** Biblioteca de formulários e cadastros. Contrato em docs/api.md. */
export type FormStatus = "draft" | "active" | "archived";
export interface FormSpec { fields: FormField[]; keepRecords: boolean; approver?: string; dueHours?: number; uniqueKey?: string; restricted: boolean }
export interface FormRow {
  id: string; name: string; description: string | null; status: FormStatus; updatedAt: string; version: number | null; hasUnpublishedChanges: boolean; flowId: string | null;
  fields: number; records: number; pending: number; keepRecords: boolean; approval: boolean; restricted: boolean;
}
export interface FormInfo {
  id: string; name: string; description: string | null; status: FormStatus; rev: number; updatedAt: string; records: number; flowId: string | null; currency: string; version: number | null; spec: FormSpec | null; approverName: string | null;
  can: { design: boolean; export: boolean; archive: boolean };
  /** Só para quem desenha. */
  draft?: FormSpec; versions?: { version: number; publishedAt: string; publishedBy: string | null }[]; issues?: FlowIssue[]; hasUnpublishedChanges?: boolean;
  usedBy?: { kind: "flow" | "form"; id: string; name: string }[];
}
export interface FormTemplate { key: string; name: string; description: string; fields: number; approval: boolean; keepRecords: boolean }
export interface RecordRow { id: string; number: number; title: string; data: CaseData; status: "active" | "archived"; createdBy: string | null; createdAt: string; updatedAt: string }
export interface RecordList { items: RecordRow[]; total: number; page: number; limit: number; fields: FormField[]; currency: string }
export interface RecordDetail extends Omit<RecordRow, "updatedAt"> {
  formId: string; formName: string; rev: number; fields: FormField[]; oldFields: FormField[]; approval: boolean; updatedBy: string | null; updatedAt: string; currency: string;
  change: { id: string; number: number } | null; can: { edit: boolean; archive: boolean };
  history: { id: string; event: "created" | "updated" | "archived" | "restored"; changes: Changes; by: string | null; instanceId: string | null; caseNumber: number | null; at: string }[];
}
/** Com aprovação, o preenchimento vira um caso; sem, já é registro. */
export type Submitted = { pending: true; instanceId: string } | { pending: false; recordId: string };

export const formsApi = {
  submit: (id: string, data: CaseData) => api.post<Submitted>(`forms/${id}/records`, { data }),
  change: (id: string, rev: number, data: CaseData) => api.patch<Submitted>(`forms/records/${id}`, { rev, data }),
  exportUrl: (id: string, q: URLSearchParams) => api.url(`forms/${id}/records.csv?${q}`),
};
