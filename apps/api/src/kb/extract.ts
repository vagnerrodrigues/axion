import { inflateRawSync } from "node:zlib";

/** Teto do texto guardado por documento. Manual maior que isso precisa ser dividido. */
export const MAX_TEXT = 200_000;
/** Teto do que um arquivo compactado (DOCX/XLSX) pode virar na memória. */
const MAX_INFLATED = 40 * 1024 * 1024;

export class ExtractError extends Error {
  constructor(readonly code: "unsupported_type" | "no_text" | "corrupt_file" | "too_large") { super(code); }
}

export const TYPES = ["pdf", "docx", "xlsx", "txt", "md", "csv", "html"] as const;
export type FileType = (typeof TYPES)[number];

/** Tipo pelo nome e pelos primeiros bytes. null = não aceito. */
export function fileType(name: string, data: Buffer): FileType | null {
  const ext = name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  const zip = data.length > 3 && data.readUInt32LE(0) === 0x04034b50;
  if (data.subarray(0, 5).toString("latin1") === "%PDF-") return "pdf";
  if (zip) return ext === "docx" || ext === "xlsx" ? ext : null;
  if (ext === "txt" || ext === "md" || ext === "csv") return data.subarray(0, 8000).includes(0) ? null : ext;
  if (ext === "html" || ext === "htm") return "html";
  return null;
}

/** Entradas de um zip (só o necessário de DOCX e XLSX), com teto do tamanho descompactado. */
function unzip(data: Buffer, wanted: (name: string) => boolean): Map<string, string> {
  let end = -1;
  for (let i = data.length - 22; i >= Math.max(0, data.length - 65_557); i--) if (data.readUInt32LE(i) === 0x06054b50) { end = i; break; }
  if (end < 0) throw new ExtractError("corrupt_file");
  const out = new Map<string, string>();
  let at = data.readUInt32LE(end + 16), total = 0;
  for (let n = data.readUInt16LE(end + 10); n > 0; n--) {
    if (data.readUInt32LE(at) !== 0x02014b50) throw new ExtractError("corrupt_file");
    const method = data.readUInt16LE(at + 10), size = data.readUInt32LE(at + 20);
    const nameLength = data.readUInt16LE(at + 28), skip = nameLength + data.readUInt16LE(at + 30) + data.readUInt16LE(at + 32);
    const local = data.readUInt32LE(at + 42);
    const name = data.toString("utf8", at + 46, at + 46 + nameLength);
    at += 46 + skip;
    if (!wanted(name)) continue;
    const start = local + 30 + data.readUInt16LE(local + 26) + data.readUInt16LE(local + 28);
    const raw = data.subarray(start, start + size);
    let buf: Buffer;
    try { buf = method === 0 ? raw : inflateRawSync(raw, { maxOutputLength: MAX_INFLATED - total }); }
    catch (e) { throw new ExtractError((e as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE" ? "too_large" : "corrupt_file"); }
    total += buf.length;
    if (total > MAX_INFLATED) throw new ExtractError("too_large");
    out.set(name, buf.toString("utf8"));
  }
  return out;
}

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decode = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) => {
  if (e[0] !== "#") return NAMED[e.toLowerCase()] ?? m;
  const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : Number(e.slice(1));
  return n <= 0x10ffff ? String.fromCodePoint(n) : m;
});

function docx(data: Buffer) {
  const xml = unzip(data, (n) => n === "word/document.xml").get("word/document.xml");
  if (!xml) throw new ExtractError("corrupt_file");
  return decode(xml.replace(/<w:tab\b[^>]*\/>/g, "\t").replace(/<w:br\b[^>]*\/>/g, "\n").replace(/<\/w:p>/g, "\n").replace(/<\/w:tc>/g, "\t")
    .replace(/<w:(instrText|delText)\b[^>]*>[\s\S]*?<\/w:\1>/g, "").replace(/<[^>]+>/g, ""));
}

const texts = (xml: string) => [...xml.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((m) => m[1]!).join("");

function xlsx(data: Buffer) {
  const files = unzip(data, (n) => n === "xl/sharedStrings.xml" || n === "xl/workbook.xml" || /^xl\/worksheets\/sheet\d+\.xml$/.test(n));
  const shared = [...(files.get("xl/sharedStrings.xml") ?? "").matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map((m) => texts(m[1]!));
  const names = [...(files.get("xl/workbook.xml") ?? "").matchAll(/<sheet\b[^>]*\bname="([^"]*)"/g)].map((m) => m[1]!);
  const sheets = [...files.keys()].filter((n) => n.startsWith("xl/worksheets/")).sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  const out: string[] = [];
  let size = 0;
  for (const [i, sheet] of sheets.entries()) {
    out.push(`## ${names[i] ?? `Planilha ${i + 1}`}`);
    for (const row of files.get(sheet)!.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells = [...row[1]!.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)].map(([, attrs, inner = ""]) => {
        const value = inner.match(/<v>([\s\S]*?)<\/v>/)?.[1];
        if (/\bt="s"/.test(attrs!)) return shared[Number(value)] ?? "";
        if (/\bt="inlineStr"/.test(attrs!)) return texts(inner);
        return value ?? "";
      }).filter(Boolean);
      if (cells.length) { const line = cells.join(" | "); out.push(line); size += line.length; }
      if (size > MAX_TEXT) break;
    }
    if (size > MAX_TEXT) break;
  }
  return size ? decode(out.join("\n")) : "";
}

export function htmlText(html: string) {
  return decode(html.replace(/<!--[\s\S]*?-->/g, " ").replace(/<(script|style|noscript|svg|nav|footer|head)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<\/(p|div|li|tr|h[1-6]|section|article)>|<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, " "));
}

/** UTF-8; se o arquivo não for (comum em CSV exportado no Windows), Latin-1. */
function plain(data: Buffer) {
  try { return new TextDecoder("utf-8", { fatal: true }).decode(data); } catch { return data.toString("latin1"); }
}

export async function extractText(type: FileType, data: Buffer): Promise<{ text: string; truncated: boolean }> {
  let text: string;
  if (type === "pdf") {
    const { extractText: pdf, getDocumentProxy } = await import("unpdf");
    try { text = (await pdf(await getDocumentProxy(new Uint8Array(data), { verbosity: 0 }), { mergePages: false })).text.join("\n\n"); }
    catch { throw new ExtractError("corrupt_file"); }
  } else if (type === "docx") text = docx(data);
  else if (type === "xlsx") text = xlsx(data);
  else if (type === "html") text = htmlText(plain(data));
  else text = plain(data);
  text = text.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").replace(/[ \t]+\n/g, "\n").replace(/[ \t]{2,}/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  if (!text) throw new ExtractError("no_text"); // PDF só com imagem cai aqui: precisaria de OCR
  return { text: text.slice(0, MAX_TEXT), truncated: text.length > MAX_TEXT };
}
