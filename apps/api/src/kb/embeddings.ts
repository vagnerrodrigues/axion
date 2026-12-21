import { Injectable, Logger } from "@nestjs/common";

/** Tamanho do vetor em kb_chunks. Modelo com outra dimensão exige migração. */
const DIMENSIONS = 1024;
const CHUNK = 1200, OVERLAP = 150;

/**
 * Transforma texto em vetor no serviço de embeddings (API no formato /v1/embeddings, servida pelo llama.cpp no
 * próprio servidor). Sem EMBEDDINGS_URL (ou com off) a busca semântica fica desligada e vale só a busca por palavras.
 */
@Injectable()
export class Embeddings {
  private readonly log = new Logger("Embeddings");
  private readonly url = process.env.EMBEDDINGS_URL === "off" ? "" : (process.env.EMBEDDINGS_URL ?? "").replace(/\/+$/, "");
  readonly model = process.env.EMBEDDINGS_MODEL || "bge-m3";
  /** Semelhança mínima (0 a 1) para um trecho contar como resposta. Depende do modelo. */
  readonly minScore = Number(process.env.EMBEDDINGS_MIN_SCORE || 0.5);

  get enabled() { return this.url !== ""; }

  async embed(texts: string[], timeoutMs: number): Promise<number[][]> {
    const res = await fetch(`${this.url}/v1/embeddings`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: this.model, input: texts }), signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`embeddings_http_${res.status}`);
    const { data } = (await res.json()) as { data?: { index: number; embedding: number[] }[] };
    const out = [...(data ?? [])].sort((a, b) => a.index - b.index).map((d) => d.embedding);
    if (out.length !== texts.length || out.some((v) => v.length !== DIMENSIONS)) throw new Error("embeddings_bad_shape");
    return out;
  }

  /** Vetor da pergunta, ou null se o serviço não responder: a busca segue só por palavras. */
  async query(text: string): Promise<number[] | null> {
    if (!this.enabled) return null;
    try {
      return (await this.embed([text], 5_000))[0]!;
    } catch (e) {
      this.log.warn(`busca semântica indisponível: ${(e as Error).message}`);
      return null;
    }
  }
}

/** Divide o artigo em trechos de até CHUNK caracteres, cortando de preferência entre parágrafos, linhas ou frases. */
export function splitChunks(body: string): string[] {
  const text = body.replace(/\r\n/g, "\n").trim();
  const out: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + CHUNK, text.length);
    if (end < text.length) {
      const window = text.slice(start, end);
      const cut = ["\n\n", "\n", ". ", " "].map((sep) => window.lastIndexOf(sep) + sep.length).find((i) => i > CHUNK / 2);
      if (cut) end = start + cut;
    }
    const piece = text.slice(start, end).trim();
    if (piece) out.push(piece);
    if (end === text.length) break;
    // O trecho seguinte repete o fim deste, a partir de uma palavra inteira: um passo cortado ao meio continua legível.
    const space = text.indexOf(" ", end - OVERLAP);
    start = space > 0 && space < end ? space + 1 : end;
  }
  return out;
}
