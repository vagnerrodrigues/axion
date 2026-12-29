export type SignStatus = "draft" | "pending" | "completed" | "refused" | "cancelled" | "expired";
export type SignAction = "sign" | "approve" | "witness";

export interface SignRow {
  id: string; title: string; status: SignStatus; createdAt: string; completedAt: string | null; deadlineAt: string | null;
  clientName: string | null; total: number; signed: number;
}
export interface SignerRow {
  id: string; name: string; email: string; action: SignAction; status: "pending" | "signed" | "refused"; turn: boolean; emailVerified: boolean;
  viewedAt: string | null; signedAt: string | null; refusedAt: string | null; refuseReason: string | null;
}
export interface SignDetail {
  id: string; title: string; message: string | null; fileName: string; pageCount: number; status: SignStatus; sequential: boolean;
  deadlineAt: string | null; verifyCode: string; sha256: string; signedSha256: string | null; mail: boolean; trailValid: boolean;
  signers: SignerRow[]; events: { type: string; at: string; who: string | null; ip: string | null }[];
}
export interface PublicDocument {
  organization: string; title: string; message: string | null; fileName: string; status: SignStatus; refusable: boolean; requireCode: boolean;
  deadlineAt: string | null; verifyCode: string; turn: boolean;
  signer: { name: string; email: string; action: SignAction; status: "pending" | "signed" | "refused" };
  others: { name: string; action: SignAction; status: "pending" | "signed" | "refused" }[];
}
export interface Verification {
  organization: string; title: string; status: SignStatus; completedAt: string | null; sha256: string; signedSha256: string | null; trailValid: boolean;
  signers: { name: string; action: SignAction; status: "pending" | "signed" | "refused"; signedAt: string | null }[];
}

export const signUrl = (locale: string, token: string) => `${location.origin}/${locale}/sign#${token}`;

export async function sha256Hex(data: ArrayBuffer) {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", data))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const STATUS_TONE: Record<SignStatus, string> = {
  draft: "bg-ax-surface-2 text-ax-muted", pending: "bg-ax-warning/15 text-ax-warning", completed: "bg-ax-success/15 text-ax-success",
  refused: "bg-ax-danger/15 text-ax-danger", cancelled: "bg-ax-surface-2 text-ax-muted", expired: "bg-ax-danger/15 text-ax-danger",
};
