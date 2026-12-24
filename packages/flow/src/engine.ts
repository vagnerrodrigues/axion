import { evaluate } from "./expression.js";
import { parseDuration } from "./duration.js";
import type { Effect, FlowNode, InstanceState, ProcessModel, Token, Variables } from "./model.js";

export class FlowEngineError extends Error {}

const MAX_STEPS = 10_000; // trava contra laços infinitos sem ponto de espera
const MAX_TOKENS = 1_000; // trava contra laços que passam por ações (cada volta cria um token novo)

export interface StepResult {
  state: InstanceState;
  effects: Effect[];
}

interface Ctx {
  model: ProcessModel;
  state: InstanceState;
  effects: Effect[];
  now: Date;
  steps: number;
}

const clone = <T>(v: T): T => structuredClone(v);

function newTokenId(state: InstanceState): string {
  state.seq += 1;
  if (state.seq > MAX_TOKENS) throw new FlowEngineError("limite de etapas excedido: laço sem fim?");
  return `t${state.seq}`;
}

function enter(ctx: Ctx, nodeId: string, viaFlow: string | null): void {
  if (++ctx.steps > MAX_STEPS) throw new FlowEngineError("limite de passos excedido: laço sem ponto de espera?");
  const node = ctx.model.nodes[nodeId];
  if (!node) throw new FlowEngineError(`nó inexistente: ${nodeId}`);
  ctx.state.history.push({ nodeId, at: ctx.now.toISOString(), ...(viaFlow ? { via: viaFlow } : {}) });

  switch (node.type) {
    case "startEvent":
      return leave(ctx, node);
    case "endEvent":
      return;
    case "userTask":
    case "serviceTask":
    case "callActivity":
    case "timerEvent":
    case "messageEvent":
      return wait(ctx, node);
    case "exclusiveGateway": {
      if (node.outgoing.length === 1) return enter(ctx, ctx.model.flows[node.outgoing[0]!]!.target, node.outgoing[0]!);
      const chosen = node.outgoing.find((fid) => {
        const f = ctx.model.flows[fid]!;
        return fid !== node.defaultFlow && f.condition !== undefined && evaluate(f.condition, ctx.state.variables);
      }) ?? node.defaultFlow;
      if (!chosen) throw new FlowEngineError(`${node.id}: nenhuma condição satisfeita e sem fluxo padrão`);
      return enter(ctx, ctx.model.flows[chosen]!.target, chosen);
    }
    case "parallelGateway": {
      if (node.incoming.length > 1) {
        const arrived = (ctx.state.joins[node.id] ??= []);
        if (viaFlow && !arrived.includes(viaFlow)) arrived.push(viaFlow);
        if (arrived.length < node.incoming.length) return; // espera os outros ramos
        delete ctx.state.joins[node.id];
      }
      return leave(ctx, node);
    }
  }
}

/** Sai do nó por todos os fluxos (fork implícito para start e paralelo). */
function leave(ctx: Ctx, node: FlowNode): void {
  for (const fid of node.outgoing) enter(ctx, ctx.model.flows[fid]!.target, fid);
}

function wait(ctx: Ctx, node: FlowNode): void {
  const token: Token = { id: newTokenId(ctx.state), nodeId: node.id, status: "waiting" };
  ctx.state.tokens.push(token);
  const base = { tokenId: token.id, nodeId: node.id };
  if (node.type === "userTask") ctx.effects.push({ kind: "userTask", ...base, name: node.name, assignee: node.assignee });
  else if (node.type === "serviceTask") ctx.effects.push({ kind: "serviceTask", ...base, name: node.name, taskType: node.taskType ?? "noop" });
  else if (node.type === "callActivity") ctx.effects.push({ kind: "call", ...base, name: node.name });
  else if (node.type === "timerEvent") {
    const dueAt = new Date(ctx.now.getTime() + parseDuration(node.timerDuration!)).toISOString();
    ctx.effects.push({ kind: "timer", ...base, dueAt });
  } else if (node.type === "messageEvent") {
    const timeoutAt = node.timeout ? new Date(ctx.now.getTime() + parseDuration(node.timeout)).toISOString() : undefined;
    ctx.effects.push({ kind: "awaitMessage", ...base, messageName: node.messageName!, ...(timeoutAt ? { timeoutAt } : {}) });
  }
}

function finish(ctx: Ctx): StepResult {
  if (ctx.state.tokens.length === 0 && Object.keys(ctx.state.joins).length === 0 && ctx.state.status === "running") {
    ctx.state.status = "completed";
    ctx.effects.push({ kind: "completed" });
  }
  return { state: ctx.state, effects: ctx.effects };
}

/** Inicia uma instância. Função pura: não altera o modelo nem faz I/O. */
export function startInstance(model: ProcessModel, variables: Variables = {}, now = new Date()): StepResult {
  const state: InstanceState = { status: "running", variables: clone(variables), tokens: [], joins: {}, history: [], seq: 0 };
  const ctx: Ctx = { model, state, effects: [], now, steps: 0 };
  enter(ctx, model.startId, null);
  return finish(ctx);
}

/**
 * Conclui o ponto de espera de um token (tarefa humana ou de serviço, timer vencido, mensagem recebida),
 * mescla `output` nas variáveis e avança até os próximos pontos de espera.
 */
export function completeToken(model: ProcessModel, current: InstanceState, tokenId: string, output: Variables = {}, now = new Date()): StepResult {
  if (current.status !== "running") throw new FlowEngineError("instância já concluída");
  const state = clone(current);
  const idx = state.tokens.findIndex((t) => t.id === tokenId);
  if (idx < 0) throw new FlowEngineError(`token não encontrado: ${tokenId}`);
  const [token] = state.tokens.splice(idx, 1);
  Object.assign(state.variables, clone(output));
  const ctx: Ctx = { model, state, effects: [], now, steps: 0 };
  leave(ctx, model.nodes[token!.nodeId]!);
  return finish(ctx);
}

/** Entrega uma mensagem: conclui todos os tokens que esperam por ela. */
export function deliverMessage(model: ProcessModel, current: InstanceState, messageName: string, payload: Variables = {}, now = new Date()): StepResult {
  let result: StepResult = { state: current, effects: [] };
  const waiting = current.tokens.filter((t) => model.nodes[t.nodeId]?.type === "messageEvent" && model.nodes[t.nodeId]?.messageName === messageName);
  for (const t of waiting) {
    const r = completeToken(model, result.state, t.id, payload, now);
    result = { state: r.state, effects: [...result.effects, ...r.effects] };
  }
  return result;
}
