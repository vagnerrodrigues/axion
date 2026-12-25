import assert from "node:assert/strict";
import { test } from "node:test";
import { bodyMesh, faceVertices, headMesh, random, sampleSurface, subdivide, vertexNormals, type Mesh } from "./ai-avatar/geometry.ts";

/** Arestas sem par no sentido oposto: zero significa superfície fechada e orientada de forma coerente. */
const openEdges = ({ t }: Mesh) => {
  const edges = new Set(t.flatMap(([a, b, c]) => [`${a},${b}`, `${b},${c}`, `${c},${a}`]));
  return [...edges].filter((e) => !edges.has(e.split(",").reverse().join(","))).length;
};

test("a cabeça é uma superfície fechada, antes e depois de suavizar", () => {
  const head = headMesh();
  assert.equal(openEdges(head), 0);
  assert.equal(openEdges(subdivide(head)), 0);
});

test("o rosto é simétrico", () => {
  const v = faceVertices();
  for (const p of v) assert.ok(v.some((q) => Math.hypot(q[0] + p[0], q[1] - p[1], q[2] - p[2]) < 0.05), `sem par para ${p}`);
});

test("as normais apontam para fora (nariz para a frente)", () => {
  const head = headMesh();
  assert.ok(vertexNormals(head)[1]![2] > 0.5);
});

test("o sorteio de pontos é determinístico e sem valores inválidos", () => {
  const m = bodyMesh(), n = vertexNormals(m);
  const a = sampleSurface(m, n, 500, random()), b = sampleSurface(m, n, 500, random());
  assert.deepEqual(a.position, b.position);
  assert.ok([...a.position, ...a.normal].every(Number.isFinite));
});
