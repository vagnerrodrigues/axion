import assert from "node:assert/strict";
import { test } from "node:test";
import { device, PHONE } from "./account.ts";

test("reconhece navegador e sistema da sessão", () => {
  assert.deepEqual(device("Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/131.0 Safari/537.36 Edg/131.0"), { browser: "Edge", os: "Windows" });
  assert.deepEqual(device("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Version/17.0 Mobile Safari/604.1"), { browser: "Safari", os: "iOS" });
  assert.equal(device("curl/8.0"), null);
  assert.equal(device(null), null);
});

test("telefone: mesma regra do servidor", () => {
  assert.ok(PHONE.test("+55 (11) 98888-7777"));
  assert.ok(!PHONE.test("abc"));
});
