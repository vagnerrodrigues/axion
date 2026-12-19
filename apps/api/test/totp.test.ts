import { describe, expect, it } from "vitest";
import { base32Decode, base32Encode, hotp, open, seal, verifyTotp } from "../src/auth/totp.js";

// Vetores do RFC 6238 (SHA-1, segredo ASCII "12345678901234567890"), truncados para 6 dígitos.
const SECRET = base32Encode(Buffer.from("12345678901234567890"));

describe("TOTP", () => {
  it("bate com os vetores do RFC 6238", () => {
    expect(hotp(SECRET, Math.floor(59 / 30))).toBe("287082");
    expect(hotp(SECRET, Math.floor(1111111109 / 30))).toBe("081804");
    expect(hotp(SECRET, Math.floor(1234567890 / 30))).toBe("005924");
    expect(hotp(SECRET, Math.floor(2000000000 / 30))).toBe("279037");
  });

  it("aceita ±1 passo e recusa reuso do mesmo passo", () => {
    const now = 1111111109_000;
    const step = Math.floor(now / 30_000);
    expect(verifyTotp(SECRET, hotp(SECRET, step), null, now)).toBe(step);
    expect(verifyTotp(SECRET, hotp(SECRET, step - 1), null, now)).toBe(step - 1);
    expect(verifyTotp(SECRET, hotp(SECRET, step + 2), null, now)).toBeNull();
    expect(verifyTotp(SECRET, hotp(SECRET, step), step, now)).toBeNull();
    expect(verifyTotp(SECRET, "12345", null, now)).toBeNull();
  });

  it("base32 ida e volta; cifra detecta adulteração", () => {
    const b = Buffer.from("qualquer coisa");
    expect(base32Decode(base32Encode(b)).equals(b)).toBe(true);
    const key = Buffer.alloc(32, 7);
    const s = seal("SEGREDO", key);
    expect(open(s, key)).toBe("SEGREDO");
    const parts = s.split(".");
    parts[3] = Buffer.from("outro").toString("base64url");
    expect(() => open(parts.join("."), key)).toThrow();
  });
});
