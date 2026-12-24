import { describe, expect, it } from "vitest";
import { approvalXml, checkFlow, checkRecordSave, checkSpec, FLOW_LOCALES, FORM_TEMPLATES, formSpecSchema, formTemplate, parseBpmn, recordSearch, recordTitle, uniqueValue, type FormField } from "../src/index.js";

const id = "0b7a7c9e-1f53-4c56-9d3e-1d2f3a4b5c6d";
const text = (key: string, more: object = {}): FormField => ({ key, label: key, type: "text", ...more }) as FormField;

describe("biblioteca de formulários", () => {
  it("todo modelo é válido nos três idiomas e o processo de aprovação publica sem ajuste", () => {
    for (const locale of FLOW_LOCALES) for (const key of FORM_TEMPLATES) {
      const { name, spec } = formTemplate(key, locale);
      const parsed = formSpecSchema.parse(spec);
      expect(checkSpec(parsed).map((i) => i.code), key).toEqual(key === "blank" ? ["form_empty"] : []);
      if (!spec.approver) continue;
      const model = parseBpmn(approvalXml({ name, formId: id, version: 1, spec: parsed, locale }));
      expect(checkFlow(model, "process").issues, `${key} ${locale}`).toEqual([]);
      expect(checkRecordSave(model, "Save", parsed.fields)).toEqual([]);
    }
  });

  it("recusa aprovação sem cadastro, campo único que não serve e campo que mudou de tipo", () => {
    const spec = formSpecSchema.parse({ fields: [text("a"), { key: "t", label: "Notas", type: "textarea" }], approver: "manager", uniqueKey: "t" });
    expect(checkSpec(spec, [{ key: "a", label: "a", type: "number" }]).map((i) => i.code)).toEqual(["approval_without_records", "unique_field", "field_type_changed"]);
    expect(checkSpec({ ...spec, uniqueKey: "nada" }).at(-1)).toEqual({ code: "unique_field", detail: "nada" });
    expect(formSpecSchema.safeParse({ fields: [], approver: "starter" }).success).toBe(false);
  });

  it("título, busca e valor único saem dos dados", () => {
    const fields = [{ key: "dono", label: "Dono", type: "person" }, text("nome"), text("cnpj", { format: "cnpj" })] as FormField[];
    const data = { dono: { id, name: "Bia" }, nome: "ACME  Ltda", cnpj: "11.222.333/0001-81", itens: [{ d: "Cabo", v: 3 }], ok: true };
    expect(recordTitle(fields, data)).toBe("ACME  Ltda");
    expect(recordTitle(fields, { dono: data.dono })).toBe("Bia");
    expect(recordSearch(data)).toBe("bia acme ltda 11.222.333/0001-81 cabo 3");
    expect(uniqueValue({ fields, uniqueKey: "cnpj" }, data)).toBe("11222333000181");
    expect(uniqueValue({ fields, uniqueKey: "nome" }, data)).toBe("acme ltda");
    expect(uniqueValue({ fields, uniqueKey: "nome" }, { nome: " " })).toBeNull();
  });

  it("processo que grava no cadastro precisa dos campos obrigatórios, do mesmo tipo", () => {
    const spec = formSpecSchema.parse({ fields: [text("nome", { required: true })], keepRecords: true, approver: "manager" });
    const model = parseBpmn(approvalXml({ name: "x", formId: id, version: 1, spec, locale: "pt-BR" }));
    expect(checkRecordSave(model, "Save", [{ key: "nome", label: "Nome", type: "number" }, text("falta", { required: true }), text("livre")])).toEqual([
      { code: "record_field_type", nodeId: "Save", detail: "Nome" }, { code: "record_field_missing", nodeId: "Save", detail: "falta" }]);
  });
});
