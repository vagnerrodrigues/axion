import { api, publicApi, type Role } from "@/lib/desk/api";
import type { CaseData, CaseFile, Trail } from "@/lib/flow";
import type { FormField } from "@/lib/flow-editor";

/** Processo visto por quem é de fora da equipe. Contrato em docs/api.md. */
export type CaseStatus = "running" | "waiting" | "completed" | "cancelled";
export interface OpenProcess { id: string; name: string; description: string | null }
export interface RequestForm { name: string; description: string | null; organization: string; currency: string; form: FormField[] }
export interface CaseRow { id: string; number: number; title: string; process: string; status: CaseStatus; startedAt: string; finishedAt: string | null }
export interface CaseTask { id: string; name: string | null; instructions: string | null; reason: string | null; dueAt: string | null; outcomes: { key: string; label: string; commentRequired?: boolean }[] | null; form: FormField[] }
export interface CaseEvent { kind: "received" | "answered" | "step" | "message" | "finished" | "cancelled"; name?: string | null; title?: string; body?: string | null; at: string; by?: string; answer?: string; fields?: FormField[]; data?: CaseData }
/** Etapa em andamento; `who` e `role` só vêm se o processo mostra quem cuida. */
export interface CaseNow { name: string; since: string; who?: string | null; role?: Role | null }
export interface CaseView {
  number: number; title: string; process: string; organization: string; message: string | null; currency: string; status: CaseStatus; startedAt: string; finishedAt: string | null;
  current: CaseNow[]; map: { xml: string; trail: Trail } | null; tasks: CaseTask[]; events: CaseEvent[]; fields: FormField[]; data: CaseData;
}
export interface Answer { outcome?: string; comment?: string; data?: CaseData }
/** De onde a tela lê e para onde responde: portal (com conta) ou endereço de acompanhamento (sem conta). */
export interface CaseSource { path: string; maxMb: number; draft: "locked"; get: () => Promise<CaseView>; answer: (task: string, b: Answer) => Promise<CaseView>; upload: (f: File) => Promise<CaseFile>; fileUrl: (id: string) => string }

const named = (path: string, f: File) => `${path}?name=${encodeURIComponent(f.name)}`;
const source = (http: typeof api, path: string, files: string, maxMb: number): CaseSource => ({
  path, maxMb, draft: "locked", get: () => http.get(path), answer: (task, b) => http.post(`${path}/tasks/${task}`, b), upload: (f) => http.upload(named(files, f), f), fileUrl: (id) => http.url(`${path}/files/${id}`),
});
export const portalCase = (id: string) => source(api, `portal/cases/${id}`, "portal/files", 15);
export const trackedCase = (token: string) => source(publicApi, `public/track/${encodeURIComponent(token)}`, `public/track/${encodeURIComponent(token)}/files`, 10);

export const portalRequests = {
  form: (id: string) => api.get<RequestForm>(`portal/processes/${id}`),
  start: (id: string, data: CaseData) => api.post<{ id: string }>(`portal/processes/${id}/start`, { data }),
  files: { upload: (f: File) => api.upload<CaseFile>(named("portal/files", f), f), maxMb: 15 },
};
export const publicRequests = (key: string) => {
  const path = `public/requests/${encodeURIComponent(key)}`;
  return {
    form: () => publicApi.get<RequestForm>(path),
    start: (b: { name: string; email: string; company?: string; website?: string; data: CaseData }) => publicApi.post<{ token: string; number: number }>(path, b),
    files: { upload: (f: File) => publicApi.upload<CaseFile>(named(`${path}/files`, f), f), maxMb: 10 },
  };
};
