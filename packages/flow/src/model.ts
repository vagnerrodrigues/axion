/** Tipos de nó BPMN suportados pelo motor. Qualquer outro elemento é rejeitado na validação. */
export type NodeType =
  | "startEvent"
  | "endEvent"
  | "userTask"
  | "serviceTask"
  /** Inicia outro processo e espera ele terminar. */
  | "callActivity"
  | "exclusiveGateway"
  | "parallelGateway"
  | "timerEvent"
  | "messageEvent";

export interface FlowNode {
  id: string;
  type: NodeType;
  name?: string;
  /** serviceTask: ação (axion:taskType). startEvent: gatilho (axion:trigger). */
  taskType?: string;
  /** Configuração do nó (JSON em axion:config): gatilho no início, ação na tarefa de serviço, tarefa de pessoa. */
  config?: Record<string, unknown>;
  /** userTask: papel ou fila responsável. Vem de axion:assignee. */
  assignee?: string;
  /** Raia em que a etapa foi desenhada. */
  lane?: string;
  /** timerEvent: duração ISO 8601 (ex.: PT4H). */
  timerDuration?: string;
  /** messageEvent: nome da mensagem esperada. */
  messageName?: string;
  /** messageEvent: quanto esperar antes de seguir sem a mensagem (ISO 8601). Vem de axion:timeout. */
  timeout?: string;
  /** exclusiveGateway: fluxo usado quando nenhuma condição bate. */
  defaultFlow?: string;
  incoming: string[];
  outgoing: string[];
}

export interface SequenceFlow {
  id: string;
  source: string;
  target: string;
  /** Expressão no formato ${...}, avaliada pelo avaliador seguro (sem eval). */
  condition?: string;
}

/** Raia: quem responde pelas etapas desenhadas nela (axion:config da raia). */
export interface Lane { id: string; name?: string; config?: Record<string, unknown> }

export interface ProcessModel {
  id: string;
  name?: string;
  nodes: Record<string, FlowNode>;
  flows: Record<string, SequenceFlow>;
  startId: string;
  lanes: Record<string, Lane>;
}

export type Variables = Record<string, unknown>;

export interface Token {
  id: string;
  nodeId: string;
  /** waiting = parado em tarefa humana, serviço, timer ou mensagem. */
  status: "waiting";
}

export interface InstanceState {
  status: "running" | "completed";
  variables: Variables;
  tokens: Token[];
  /** Fluxos que já chegaram em cada join paralelo. */
  joins: Record<string, string[]>;
  /** Histórico de nós visitados, para auditoria. */
  history: { nodeId: string; at: string; via?: string }[];
  seq: number;
}

/** Efeitos que a camada de persistência precisa executar depois de cada passo. */
export type Effect =
  | { kind: "userTask"; tokenId: string; nodeId: string; name?: string; assignee?: string }
  | { kind: "serviceTask"; tokenId: string; nodeId: string; name?: string; taskType: string }
  | { kind: "call"; tokenId: string; nodeId: string; name?: string }
  | { kind: "timer"; tokenId: string; nodeId: string; dueAt: string }
  | { kind: "awaitMessage"; tokenId: string; nodeId: string; messageName: string; timeoutAt?: string }
  | { kind: "completed" };
