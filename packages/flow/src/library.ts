import { z } from "zod";
import { buildBpmn } from "./build.js";
import { ownerSchema } from "./catalog.js";
import { formSchema, processFields, sameShape, type FormField } from "./form.js";
import type { ProcessModel } from "./model.js";
import type { FlowIssue } from "./parse.js";
import { FLOW_LOCALES, type FlowLocale } from "./templates.js";

/** Formulário da biblioteca: campos e o que acontece com cada preenchimento. */
export const formSpecSchema = z.strictObject({
  fields: formSchema,
  /** Guarda cada preenchimento como registro, com lista, busca e histórico. */
  keepRecords: z.boolean().default(false),
  /** Quem aprova antes de o registro valer. Sem isto, vale na hora. */
  approver: ownerSchema.refine((v) => v !== "starter").optional(),
  dueHours: z.number().int().min(1).max(720).optional(),
  /** Campo que não pode repetir entre os registros ativos (um CNPJ, uma matrícula). */
  uniqueKey: z.string().max(40).optional(),
  /** Técnico só vê os registros que ele mesmo preencheu. */
  restricted: z.boolean().default(false),
});
export type FormSpec = z.output<typeof formSpecSchema>;

const UNIQUE_TYPES = ["text", "number", "date", "select"];
export const filled = (fields: FormField[]) => fields.filter((f) => f.type !== "info");

/** O que falta para publicar. `earlier`: campos de versões anteriores, que os registros já usam. */
export function checkSpec(spec: FormSpec, earlier: FormField[] = []): FlowIssue[] {
  const issues: FlowIssue[] = [];
  if (!filled(spec.fields).length) issues.push({ code: "form_empty" });
  if (spec.approver && !spec.keepRecords) issues.push({ code: "approval_without_records" });
  if (spec.uniqueKey) {
    const f = spec.fields.find((x) => x.key === spec.uniqueKey);
    if (!f || !UNIQUE_TYPES.includes(f.type)) issues.push({ code: "unique_field", detail: f && f.type !== "info" ? f.label : spec.uniqueKey });
  }
  for (const f of filled(spec.fields)) {
    const old = earlier.find((x) => x.key === f.key);
    if (old && !sameShape(old, f)) issues.push({ code: "field_type_changed", detail: f.label });
  }
  return issues;
}

type Named = { name?: unknown };
/** Valor como a pessoa lê, para o título e para a busca. */
function words(v: unknown): string {
  if (v === null || v === undefined || typeof v === "boolean") return "";
  if (Array.isArray(v)) return v.map(words).filter(Boolean).join(" ");
  if (typeof v === "object") return "name" in v ? String((v as Named).name ?? "") : Object.values(v).map(words).filter(Boolean).join(" ");
  return String(v);
}
/** O primeiro campo de texto preenchido dá nome ao registro; sem texto, o primeiro que tiver valor. */
export function recordTitle(fields: FormField[], data: Record<string, unknown>): string {
  const simple = filled(fields).filter((f) => !["textarea", "table", "file", "boolean"].includes(f.type));
  for (const f of [...simple.filter((x) => x.type === "text"), ...simple]) { const w = words(data[f.key]).trim(); if (w) return w.slice(0, 300); }
  return "";
}
export const recordSearch = (data: Record<string, unknown>) => words(Object.values(data)).toLowerCase().replace(/\s+/g, " ").trim().slice(0, 8000);
/** "12.345.678/0001-95" e "12345678000195" são o mesmo valor. */
export function uniqueValue(spec: Pick<FormSpec, "fields" | "uniqueKey">, data: Record<string, unknown>): string | null {
  const f = spec.fields.find((x) => x.key === spec.uniqueKey);
  if (!f) return null;
  const w = words(data[f.key]).toLowerCase().trim();
  return ((f.type === "text" && f.format && f.format !== "email" && f.format !== "url" ? w.replace(/[^a-z0-9+]/g, "") : w.replace(/\s+/g, " ")) || null)?.slice(0, 300) ?? null;
}

/** O processo que grava num cadastro tem os campos que ele exige, do mesmo tipo? */
export function checkRecordSave(model: ProcessModel, nodeId: string, fields: FormField[]): FlowIssue[] {
  const have = new Map(processFields(model).map((f) => [f.key, f]));
  const issues: FlowIssue[] = [];
  for (const f of filled(fields)) {
    const x = have.get(f.key);
    if (!x) { if ((f as { required?: boolean }).required) issues.push({ code: "record_field_missing", nodeId, detail: f.label }); }
    else if (!sameShape(x, f)) issues.push({ code: "record_field_type", nodeId, detail: f.label });
  }
  return issues;
}

const pick = (locale: FlowLocale) => { const i = Math.max(0, FLOW_LOCALES.indexOf(locale)); return (...t: [string, string, string]) => t[i]!; };

/** O processo por trás de um formulário com aprovação: pede, aprova, devolve ou recusa, e grava o registro. */
export function approvalXml(o: { name: string; formId: string; version: number; spec: FormSpec; locale: FlowLocale }): string {
  const t = pick(o.locale);
  const { fields, approver, dueHours } = o.spec;
  const first = recordTitleKey(fields);
  const title = first ? `{{data.${first}}}` : "";
  const library = { formId: o.formId, version: o.version };
  const name = (s: string) => `${s}: ${title || o.name}`.slice(0, 160);
  return buildBpmn({
    id: "axion_form", name: o.name,
    lanes: [{ id: "LaneStarter", name: t("Solicitante", "Requester", "Solicitante"), rows: 1, assignee: "starter" }, { id: "LaneApprover", name: t("Aprovação", "Approval", "Aprobación"), rows: 2, assignee: approver! }],
    nodes: [
      { id: "Start", kind: "start", at: [0, 0], trigger: "form.submitted", name: o.name, config: { title, form: fields, library } },
      { id: "Review", kind: "task", at: [1, 1], name: t(`Aprovar: ${o.name}`, `Approve: ${o.name}`, `Aprobar: ${o.name}`), config: { assignee: "lane", ...(dueHours ? { dueIn: `PT${dueHours}H` } : {}), outcomes: [
        { key: "approved", label: t("Aprovar", "Approve", "Aprobar") }, { key: "returned", label: t("Devolver", "Return", "Devolver"), commentRequired: true }, { key: "rejected", label: t("Recusar", "Reject", "Rechazar"), commentRequired: true }] } },
      { id: "Decision", kind: "xor", at: [2, 1], name: t("Aprovado?", "Approved?", "¿Aprobado?") },
      { id: "Fix", kind: "task", at: [2, 0], name: t("Corrigir", "Fix", "Corregir"), config: { assignee: "lane", form: fields, library } },
      { id: "Save", kind: "action", at: [3, 1], action: "record.save", name: t("Gravar registro", "Save record", "Guardar registro"), config: { formId: o.formId } },
      { id: "TellOk", kind: "action", at: [4, 1], action: "notify", name: t("Avisar aprovação", "Notify approval", "Avisar aprobación"), config: { to: ["starter"], title: name(t("Aprovado", "Approved", "Aprobado")) } },
      { id: "End", kind: "end", at: [5, 1], name: t("Registrado", "Recorded", "Registrado") },
      { id: "TellNo", kind: "action", at: [3, 2], action: "notify", name: t("Avisar recusa", "Notify rejection", "Avisar rechazo"), config: { to: ["starter"], title: name(t("Recusado", "Rejected", "Rechazado")) } },
      { id: "EndNo", kind: "end", at: [4, 2], name: t("Recusado", "Rejected", "Rechazado") },
    ],
    flows: [
      { from: "Start", to: "Review" }, { from: "Review", to: "Decision" },
      { from: "Decision", to: "Save", name: t("Sim", "Yes", "Sí"), when: 'steps.Review.outcome == "approved"' },
      { from: "Decision", to: "Fix", name: t("Devolver", "Return", "Devolver"), when: 'steps.Review.outcome == "returned"' },
      { from: "Decision", to: "TellNo", name: t("Não", "No", "No"), default: true }, { from: "Fix", to: "Review" },
      { from: "Save", to: "TellOk" }, { from: "TellOk", to: "End" }, { from: "TellNo", to: "EndNo" },
    ],
  });
}
const recordTitleKey = (fields: FormField[]) => fields.find((f) => f.type === "text")?.key;

/** Pontos de partida da biblioteca. */
/** Ponto de partida de um processo que começa por um formulário da biblioteca: pedir, atender, fim. */
export function processXml(o: { name: string; formId: string; version: number; fields: FormField[]; locale: FlowLocale }): string {
  const t = pick(o.locale);
  const first = recordTitleKey(o.fields);
  return buildBpmn({
    id: "axion_process", name: o.name,
    lanes: [{ id: "LaneStarter", name: t("Solicitante", "Requester", "Solicitante"), rows: 1, assignee: "starter" }, { id: "LaneTeam", name: t("Atendimento", "Fulfilment", "Atención"), rows: 1, assignee: "coordinator" }],
    nodes: [
      { id: "Start", kind: "start", at: [0, 0], trigger: "form.submitted", name: o.name, config: { title: first ? `{{data.${first}}}` : "", form: o.fields, library: { formId: o.formId, version: o.version } } },
      { id: "Do", kind: "task", at: [1, 1], name: t("Atender a solicitação", "Handle the request", "Atender la solicitud"), config: { assignee: "lane" } },
      { id: "End", kind: "end", at: [2, 1], name: t("Fim", "End", "Fin") },
    ],
    flows: [{ from: "Start", to: "Do" }, { from: "Do", to: "End" }],
  });
}

export const FORM_TEMPLATES = ["blank", "supplier", "equipment", "expense"] as const;
export type FormTemplateKey = (typeof FORM_TEMPLATES)[number];
export function formTemplate(key: FormTemplateKey, locale: FlowLocale): { name: string; description: string; spec: FormSpec } {
  const t = pick(locale);
  const make = (name: string, description: string, fields: FormField[], more: Partial<FormSpec> = {}) => ({ name, description, spec: { fields, keepRecords: true, restricted: false, ...more } });
  if (key === "supplier") return make(t("Fornecedores", "Suppliers", "Proveedores"), t("Cadastro com aprovação da gestão. Não deixa repetir o documento.", "Registry with management approval. The tax ID cannot repeat.", "Registro con aprobación de la gestión. No permite repetir el documento."), [
    { key: "razao_social", label: t("Razão social", "Legal name", "Razón social"), type: "text", required: true },
    { key: "documento", label: t("CNPJ ou documento", "Tax ID", "Documento fiscal"), type: "text", required: true },
    { key: "categoria", label: t("Categoria", "Category", "Categoría"), type: "select", options: [t("Hardware", "Hardware", "Hardware"), t("Software", "Software", "Software"), t("Serviços", "Services", "Servicios"), t("Outros", "Other", "Otros")] },
    { key: "contato", label: t("Contato", "Contact", "Contacto"), type: "text" }, { key: "email", label: t("E-mail", "Email", "Correo"), type: "text", format: "email" },
    { key: "telefone", label: t("Telefone", "Phone", "Teléfono"), type: "text", format: "phone" }, { key: "documentos", label: t("Documentos", "Documents", "Documentos"), type: "file" },
  ], { approver: "manager", uniqueKey: "documento" });
  if (key === "equipment") return make(t("Equipamentos", "Equipment", "Equipos"), t("Cadastro simples, que vale na hora.", "A simple registry, valid right away.", "Registro simple, válido al instante."), [
    { key: "nome", label: t("Equipamento", "Equipment", "Equipo"), type: "text", required: true }, { key: "patrimonio", label: t("Patrimônio", "Asset tag", "Patrimonio"), type: "text", required: true },
    { key: "responsavel", label: t("Responsável", "Owner", "Responsable"), type: "person" }, { key: "empresa", label: t("Empresa", "Company", "Empresa"), type: "client" },
    { key: "compra", label: t("Data da compra", "Purchase date", "Fecha de compra"), type: "date" }, { key: "valor", label: t("Valor", "Amount", "Importe"), type: "money" }, { key: "observacoes", label: t("Observações", "Notes", "Observaciones"), type: "textarea" },
  ], { uniqueKey: "patrimonio" });
  if (key === "expense") return make(t("Reembolso de despesas", "Expense refund", "Reembolso de gastos"), t("Preenchimento que a gestão aprova. Cada pessoa vê só os seus.", "A request management approves. People see only their own.", "Solicitud que aprueba la gestión. Cada persona ve solo las suyas."), [
    { key: "motivo", label: t("Motivo", "Reason", "Motivo"), type: "text", required: true },
    { key: "despesas", label: t("Despesas", "Expenses", "Gastos"), type: "table", required: true, columns: [
      { key: "data", label: t("Data", "Date", "Fecha"), type: "date", required: true }, { key: "descricao", label: t("Descrição", "Description", "Descripción"), type: "text", required: true }, { key: "valor", label: t("Valor", "Amount", "Importe"), type: "money", required: true }] },
    { key: "comprovantes", label: t("Comprovantes", "Receipts", "Comprobantes"), type: "file", required: true },
  ], { approver: "manager", restricted: true });
  return make(t("Novo formulário", "New form", "Nuevo formulario"), "", [], { keepRecords: false });
}
