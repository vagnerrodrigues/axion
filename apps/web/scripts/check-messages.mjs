// Garante que pt-BR, en e es têm exatamente as mesmas chaves e nenhum texto vazio.
import { readFileSync } from "node:fs";

const locales = ["pt-BR", "en", "es"];
const flat = (obj, prefix = "") =>
  Object.entries(obj).flatMap(([k, v]) =>
    v && typeof v === "object" ? flat(v, `${prefix}${k}.`) : [[`${prefix}${k}`, v]]);

const maps = Object.fromEntries(locales.map((l) => [
  l, new Map(flat(JSON.parse(readFileSync(new URL(`../messages/${l}.json`, import.meta.url), "utf8")))),
]));
const all = new Set(locales.flatMap((l) => [...maps[l].keys()]));
const problems = [];
for (const key of all) {
  for (const l of locales) {
    const v = maps[l].get(key);
    if (v === undefined) problems.push(`${l}: falta "${key}"`);
    else if (typeof v !== "string" || v.trim() === "") problems.push(`${l}: "${key}" vazio ou não é texto`);
  }
}
if (problems.length) {
  console.error(`Traduções inconsistentes:\n- ${problems.join("\n- ")}`);
  process.exit(1);
}
console.log(`i18n ok: ${all.size} chaves em ${locales.join(", ")}`);
