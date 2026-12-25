"use client";

import { useTranslations } from "next-intl";
import { LEVELS, pathTo, type TreeNode } from "@/lib/desk/classification";
import { input } from "./ui";

export interface ClassificationOptions { types: { id: string; name: string; description?: string | null }[]; categories: TreeNode[] }
/** `path`: o escolhido em cada nível; UNKNOWN = a pessoa disse que não sabe, e a triagem classifica. */
export interface Classification { typeId: string; path: string[] }
export const UNCLASSIFIED: Classification = { typeId: "", path: [] };
const UNKNOWN = "unknown";

/** O nível mais específico que a pessoa escolheu de fato. */
export const categoryOf = (c: Classification) => c.path.filter((x) => x && x !== UNKNOWN).at(-1);

/** Tipo › Categoria › Serviço › Item. Cada lista só aparece quando há o que escolher nela. */
export function ClassificationFields({ options, value, onChange }: { options: ClassificationOptions; value: Classification; onChange: (c: Classification) => void }) {
  const t = useTranslations("desk.classification");
  const childrenOf = (id: string | null) => options.categories.filter((c) => c.parentId === id);
  const chosen = pathTo(options.categories, categoryOf(value));
  const levels = [null, ...chosen.map((c) => c.id)].slice(0, LEVELS.length).map(childrenOf).filter((l) => l.length > 0);
  const hint = options.types.find((x) => x.id === value.typeId)?.description;
  if (!options.types.length && !options.categories.length) return null;
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {options.types.length > 0 && (
        <label className="grid min-w-0 content-start gap-1 text-sm">{t("type")}
          <select className={input} required value={value.typeId} onChange={(e) => onChange({ ...value, typeId: e.target.value })}>
            <option value="" disabled>{t("choose")}</option>
            {options.types.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
          {hint && <span className="text-xs text-ax-muted">{hint}</span>}
        </label>
      )}
      {levels.map((list, i) => (
        <label key={LEVELS[i]} className="grid min-w-0 content-start gap-1 text-sm">{t(LEVELS[i]!)}
          <select className={input} required value={value.path[i] ?? ""} onChange={(e) => onChange({ ...value, path: [...value.path.slice(0, i), e.target.value] })}>
            <option value="" disabled>{t("choose")}</option>
            {list.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            <option value={UNKNOWN}>{t("unknown")}</option>
          </select>
        </label>
      ))}
    </div>
  );
}
