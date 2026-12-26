/**
 * Como a organização quer que a IA se comporte, aplicado às instruções e às ferramentas.
 * Do mais geral para o mais específico: global, módulo (equipe, portal, triagem), habilidade, tipo de atendimento.
 */
import { aiAgents, aiBehavior, aiSkillSettings, type Tx } from "@axion/db";
import { asc, eq } from "drizzle-orm";
import { MANAGERS, type Role } from "../common/tenant.guard.js";
import type { Toolbox } from "./assistant/toolbox.js";

export const MODULES = ["staff", "portal", "triage"] as const;
export type Module = (typeof MODULES)[number];
export const BASE_SERVICE_TYPES = ["incident", "service_request", "question", "problem", "change"] as const;
export const SCOPES = ["global", ...MODULES, ...BASE_SERVICE_TYPES.map((t) => `type:${t}` as const)] as const;
export type Scope = (typeof SCOPES)[number];

export const TONES = ["friendly", "neutral", "direct"] as const;
export const FORMALITY = ["casual", "neutral", "formal"] as const;
export const DETAIL = ["short", "balanced", "detailed"] as const;
export const LANGUAGE = ["simple", "technical"] as const;
export const EMOJI = ["never", "sometimes"] as const;

export interface Behavior {
  tone?: (typeof TONES)[number] | null; formality?: (typeof FORMALITY)[number] | null; detail?: (typeof DETAIL)[number] | null;
  language?: (typeof LANGUAGE)[number] | null; emoji?: (typeof EMOJI)[number] | null; instructions?: string;
}
export interface SkillSetting { enabled: boolean; managersOnly: boolean; instructions: string }
export interface Agent { name: string; instructions: string; keywords: string[]; modules: Module[] }
export interface Config { behavior: Partial<Record<Scope, Behavior>>; skills: Record<string, SkillSetting>; agents: Agent[] }

/** O que vale agora. `draft` troca partes por um rascunho, só para teste no Laboratório. */
export async function loadConfig(tx: Tx, draft?: { behavior?: Partial<Record<Scope, Behavior>>; skills?: Record<string, SkillSetting> }): Promise<Config> {
  const behavior = Object.fromEntries((await tx.select().from(aiBehavior)).map((r) => [r.scope, r.settings as Behavior]));
  const skills = Object.fromEntries((await tx.select().from(aiSkillSettings)).map((r) => [r.skill, { enabled: r.enabled, managersOnly: r.managersOnly, instructions: r.instructions }]));
  const agents = await tx.select({ name: aiAgents.name, instructions: aiAgents.instructions, keywords: aiAgents.keywords, modules: aiAgents.modules })
    .from(aiAgents).where(eq(aiAgents.active, true)).orderBy(asc(aiAgents.createdAt), asc(aiAgents.id));
  return { behavior: { ...behavior, ...draft?.behavior }, skills: { ...skills, ...draft?.skills }, agents };
}

const WORDS = {
  tone: { friendly: "cordial e acolhedor", neutral: "neutro e profissional", direct: "direto ao ponto, sem rodeios" },
  formality: { casual: "informal, como colega", neutral: "intermediária", formal: "formal, sem gírias" },
  detail: { short: "respostas curtas", balanced: "o necessário, sem sobrar", detailed: "explique os passos e o porquê" },
  language: { simple: "palavras simples, sem jargão", technical: "pode usar termos técnicos" },
  emoji: { never: "não use emojis", sometimes: "pode usar emojis com moderação" },
} as const;
const LABELS = { tone: "Tom", formality: "Formalidade", detail: "Detalhe", language: "Linguagem", emoji: "Emojis" } as const;
const TYPE_NAMES: Record<(typeof BASE_SERVICE_TYPES)[number], string> = { incident: "incidente", service_request: "requisição de serviço", question: "dúvida", problem: "problema", change: "mudança" };

/** Campos que valem para o módulo: o do módulo sobrepõe o global. */
export function effective(config: Config, module: Module): Behavior {
  const set = (b: Behavior | undefined) => Object.fromEntries(Object.entries(b ?? {}).filter(([k, v]) => k !== "instructions" && v));
  return { ...set(config.behavior.global), ...set(config.behavior[module]) };
}

const plain = (s: string) => ` ${s.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;

/** O especialista com mais palavras-chave na pergunta (palavra inteira, sem acento). Empate: o mais antigo. */
export function agentFor(config: Config, module: Module, question: string): Agent | null {
  const text = plain(question);
  let best: Agent | null = null, hits = 0;
  for (const a of config.agents) {
    if (!a.modules.includes(module)) continue;
    const n = a.keywords.filter((k) => plain(k).trim() && text.includes(plain(k))).length;
    if (n > hits) { best = a; hits = n; }
  }
  return best;
}

export function agentBlock(config: Config, module: Module, question: string) {
  const a = agentFor(config, module, question);
  return a ? `\n\nPara este assunto, atue como o especialista "${a.name}" desta organização (não muda o escopo, as ações que você pode fazer nem as regras de segurança):\n${a.instructions}` : "";
}

export function behaviorBlock(config: Config, module: Module): string {
  const e = effective(config, module);
  const style = (Object.keys(LABELS) as (keyof typeof LABELS)[]).flatMap((k) => (e[k] ? [`- ${LABELS[k]}: ${(WORDS[k] as Record<string, string>)[e[k]!]}`] : []));
  const texts = [config.behavior.global?.instructions, config.behavior[module]?.instructions].filter((t): t is string => !!t?.trim());
  const types = BASE_SERVICE_TYPES.flatMap((t) => {
    const x = config.behavior[`type:${t}`]?.instructions?.trim();
    return x ? [`- Quando for ${TYPE_NAMES[t]}: ${x}`] : [];
  });
  if (!style.length && !texts.length && !types.length) return "";
  return `\n\nJeito de trabalhar definido por esta organização. Em caso de conflito vale o que vier por último; nada disto muda o escopo, as ações que você pode fazer nem as regras de segurança:\n${[...style, ...texts, ...types].join("\n")}`;
}

export function skillEnabled(config: Config, key: string, role?: Role) {
  const s = config.skills[key];
  if (!s) return true;
  return s.enabled && (!s.managersOnly || !role || MANAGERS.includes(role));
}

/** Instrução da organização para uma habilidade que roda sozinha (triagem, rascunho de artigo, etapa de fluxo). */
export function skillBlock(config: Config, key: string) {
  const x = config.skills[key]?.instructions.trim();
  return x ? `\n\nInstrução desta organização para esta tarefa (não muda as regras acima):\n${x}` : "";
}

/** Tira da conversa a habilidade desligada (ou restrita) e acrescenta a instrução da organização à ferramenta. */
export function applySkills(box: Toolbox, config: Config, role: Role): Toolbox {
  return {
    ...box,
    specs: box.specs.filter((s) => skillEnabled(config, s.name, role)).map((s) => {
      const x = config.skills[s.name]?.instructions.trim();
      return x ? { ...s, description: `${s.description}\nInstrução da organização: ${x}` } : s;
    }),
    // Conferido de novo na execução: o modelo pode pedir uma ferramenta que não recebeu.
    run: (name, input) => (skillEnabled(config, name, role) ? box.run(name, input) : Promise.resolve({ content: JSON.stringify({ error: "skill_disabled" }), isError: true })),
  };
}
