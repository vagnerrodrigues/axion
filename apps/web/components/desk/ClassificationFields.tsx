"use client";

import { useTranslations } from "next-intl";
import type { TreeNode } from "@/lib/desk/classification";
import { CategoryPicker, type Picked } from "./CategoryPicker";
import { input } from "./ui";

export interface ClassificationOptions { types: { id: string; name: string; description?: string | null }[]; categories: TreeNode[] }
export interface Classification extends Picked { typeId: string }
export const UNCLASSIFIED: Classification = { typeId: "", categoryId: null, unknown: false };

/** O nível mais específico que a pessoa escolheu de fato. Sem ele, a triagem classifica. */
export const categoryOf = (c: Classification) => c.categoryId ?? undefined;

/** Tipo e, num campo só, Categoria › Serviço › Item › … */
export function ClassificationFields({ options, value, onChange }: { options: ClassificationOptions; value: Classification; onChange: (c: Classification) => void }) {
  const t = useTranslations("desk.classification");
  const hint = options.types.find((x) => x.id === value.typeId)?.description;
  if (!options.types.length && !options.categories.length) return null;
  return (
    <div className="grid gap-4 sm:grid-cols-3">
      {options.types.length > 0 && (
        <label className="grid min-w-0 content-start gap-1 text-sm">{t("type")}
          <select className={`${input} max-sm:min-h-12`} required value={value.typeId} onChange={(e) => onChange({ ...value, typeId: e.target.value })}>
            <option value="" disabled>{t("choose")}</option>
            {options.types.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
          {hint && <span className="text-xs text-ax-muted">{hint}</span>}
        </label>
      )}
      {options.categories.length > 0 && (
        <div className={options.types.length ? "min-w-0 sm:col-span-2" : "min-w-0 sm:col-span-3"}>
          <CategoryPicker label={t("label")} required nodes={options.categories} value={value} onChange={(picked) => onChange({ ...value, ...picked })} />
        </div>
      )}
    </div>
  );
}
