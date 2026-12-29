import { PDFDocument, rgb, StandardFonts, type PDFFont, type PDFPage } from "pdf-lib";
import { mailLocale, type MailLocale } from "../mail/mail.templates.js";

/** Lê o PDF enviado; null quando não é um PDF que dá para carimbar (corrompido ou protegido por senha). */
export async function countPages(data: Buffer): Promise<number | null> {
  if (data.subarray(0, 5).toString("latin1") !== "%PDF-") return null;
  try {
    return (await PDFDocument.load(data)).getPageCount() || null;
  } catch {
    return null;
  }
}

const TEXT = {
  "pt-BR": {
    stamp: "Assinado eletronicamente no AXION Sign", code: "código", report: "Registro de assinaturas", document: "Documento", file: "Arquivo",
    org: "Organização", original: "SHA-256 do original", chain: "Hash final da trilha", verify: "Conferência", signers: "Assinaturas",
    sign: "Assinou", approve: "Aprovou", witness: "Assinou como testemunha", at: "em", taxId: "CPF/CNPJ", ip: "IP", device: "Dispositivo",
    byCode: "Identidade confirmada por código enviado ao e-mail", byLink: "Identidade: posse do link pessoal", events: "Trilha de eventos",
    legal: "Assinatura eletrônica nos termos do art. 10, § 2º, da MP 2.200-2/2001 e da Lei 14.063/2020. Não usa certificado ICP-Brasil.",
    types: { created: "Documento criado", sent: "Enviado para assinatura", viewed: "Documento aberto", code_sent: "Código enviado", signed: "Assinado", refused: "Recusado", link_renewed: "Novo link gerado", reminded: "Lembrete enviado", completed: "Concluído", cancelled: "Cancelado" },
  },
  en: {
    stamp: "Electronically signed on AXION Sign", code: "code", report: "Signature record", document: "Document", file: "File",
    org: "Organization", original: "Original SHA-256", chain: "Final trail hash", verify: "Verification", signers: "Signatures",
    sign: "Signed", approve: "Approved", witness: "Signed as witness", at: "on", taxId: "Tax ID", ip: "IP", device: "Device",
    byCode: "Identity confirmed with a code sent by e-mail", byLink: "Identity: possession of the personal link", events: "Event trail",
    legal: "Electronic signature under art. 10, § 2, of Brazilian MP 2.200-2/2001 and Law 14.063/2020. No ICP-Brasil certificate.",
    types: { created: "Document created", sent: "Sent for signature", viewed: "Document opened", code_sent: "Code sent", signed: "Signed", refused: "Declined", link_renewed: "New link issued", reminded: "Reminder sent", completed: "Completed", cancelled: "Cancelled" },
  },
  es: {
    stamp: "Firmado electrónicamente en AXION Sign", code: "código", report: "Registro de firmas", document: "Documento", file: "Archivo",
    org: "Organización", original: "SHA-256 del original", chain: "Hash final del registro", verify: "Verificación", signers: "Firmas",
    sign: "Firmó", approve: "Aprobó", witness: "Firmó como testigo", at: "el", taxId: "CPF/CNPJ", ip: "IP", device: "Dispositivo",
    byCode: "Identidad confirmada con un código enviado al correo", byLink: "Identidad: posesión del enlace personal", events: "Registro de eventos",
    legal: "Firma electrónica según el art. 10, § 2, de la MP 2.200-2/2001 y la Ley 14.063/2020 de Brasil. No usa certificado ICP-Brasil.",
    types: { created: "Documento creado", sent: "Enviado para firma", viewed: "Documento abierto", code_sent: "Código enviado", signed: "Firmado", refused: "Rechazado", link_renewed: "Nuevo enlace generado", reminded: "Recordatorio enviado", completed: "Concluido", cancelled: "Cancelado" },
  },
} satisfies Record<MailLocale, unknown>;

export interface Evidence {
  locale: string; timeZone: string; organization: string; title: string; fileName: string; sha256: string; chain: string;
  verifyCode: string; verifyUrl: string;
  signers: {
    name: string; email: string; action: "sign" | "approve" | "witness"; signedAt: Date; taxId: string | null; ip: string | null; userAgent: string | null;
    emailVerified: boolean; signatureType: "drawn" | "typed" | null; signatureData: string | null;
  }[];
  events: { type: string; at: Date; who: string | null; ip: string | null }[];
}

/** As fontes padrão do PDF só conhecem Latin-1: o resto vira "?" em vez de derrubar a assinatura. */
const safe = (s: string) => s.replace(/\s+/g, " ").replace(/[^\x20-\x7e\xa0-\xff]/g, "?");

const gray = rgb(0.4, 0.42, 0.46), dark = rgb(0.1, 0.11, 0.13), accent = rgb(1, 0.42, 0.17);
const A4: [number, number] = [595.28, 841.89];
const MARGIN = 48;

/** O original com o carimbo em cada página e, no fim, o registro com quem assinou, quando e como. */
export async function buildSigned(original: Buffer, e: Evidence): Promise<Buffer> {
  const locale = mailLocale(e.locale);
  const w = TEXT[locale];
  const fmt = (d: Date) => new Intl.DateTimeFormat(locale, { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: e.timeZone, timeZoneName: "short" }).format(d);
  const pdf = await PDFDocument.load(original);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const script = await pdf.embedFont(StandardFonts.TimesRomanItalic);

  const stamp = safe(`${w.stamp} · ${w.code} ${e.verifyCode} · ${e.verifyUrl}`);
  for (const p of pdf.getPages()) {
    const { x, y } = p.getCropBox();
    p.drawText(stamp, { x: x + 16, y: y + 8, size: 6.5, font, color: gray });
  }

  let page: PDFPage = pdf.addPage(A4);
  let top = A4[1] - MARGIN;
  const room = (h: number) => { if (top - h < MARGIN) { page = pdf.addPage(A4); top = A4[1] - MARGIN; } };
  const line = (text: string, o: { size?: number; font?: PDFFont; color?: typeof dark; x?: number } = {}) => {
    const size = o.size ?? 9, f = o.font ?? font, x = o.x ?? MARGIN, max = A4[0] - MARGIN - x;
    let rest = safe(text);
    while (rest) {
      let n = rest.length;
      while (n > 1 && f.widthOfTextAtSize(rest.slice(0, n), size) > max) n--;
      if (n < rest.length) { const s = rest.lastIndexOf(" ", n); if (s > n / 2) n = s; }
      room(size + 4);
      top -= size + 4;
      page.drawText(rest.slice(0, n), { x, y: top, size, font: f, color: o.color ?? dark });
      rest = rest.slice(n).trimStart();
    }
  };
  const gap = (h: number) => { top -= h; };

  line("AXION Sign", { size: 11, font: bold, color: accent });
  line(w.report, { size: 18, font: bold });
  gap(8);
  for (const [k, v] of [[w.document, e.title], [w.file, e.fileName], [w.org, e.organization], [w.original, e.sha256], [w.chain, e.chain], [w.verify, `${e.verifyUrl} (${w.code} ${e.verifyCode})`]] as const) line(`${k}: ${v}`);
  gap(12);
  line(w.signers, { size: 12, font: bold });
  for (const s of e.signers) {
    room(120);
    gap(8);
    line(`${s.name} <${s.email}>`, { size: 10, font: bold });
    line(`${w[s.action]} ${w.at} ${fmt(s.signedAt)}${s.taxId ? ` · ${w.taxId} ${s.taxId}` : ""}`);
    line(`${w.ip} ${s.ip ?? "?"} · ${w.device}: ${s.userAgent ?? "?"}`, { size: 7.5, color: gray });
    line(s.emailVerified ? w.byCode : w.byLink, { size: 7.5, color: gray });
    if (s.signatureType === "drawn" && s.signatureData) {
      const img = await pdf.embedPng(s.signatureData);
      const k = Math.min(180 / img.width, 48 / img.height);
      room(img.height * k + 6);
      top -= img.height * k + 4;
      page.drawImage(img, { x: MARGIN, y: top, width: img.width * k, height: img.height * k });
    } else if (s.signatureType === "typed" && s.signatureData) {
      gap(4);
      line(s.signatureData, { size: 18, font: script });
    }
  }
  gap(14);
  line(w.events, { size: 12, font: bold });
  for (const ev of e.events) line(`${fmt(ev.at)}  ${(w.types as Record<string, string>)[ev.type] ?? ev.type}${ev.who ? ` · ${ev.who}` : ""}${ev.ip ? ` · ${w.ip} ${ev.ip}` : ""}`, { size: 7.5, color: gray });
  gap(12);
  line(w.legal, { size: 7.5, color: gray });
  return Buffer.from(await pdf.save());
}
