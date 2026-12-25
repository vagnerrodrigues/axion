// Copia para public/vad o detector de voz (Silero) e o ONNX Runtime. Tudo servido pelo próprio AXION, sem CDN.
import { copyFileSync, mkdirSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const web = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(web, "public", "vad");
mkdirSync(out, { recursive: true });
for (const [pkg, files] of Object.entries({
  "@ricky0123/vad-web": ["bundle.min.js", "vad.worklet.bundle.min.js", "silero_vad_v5.onnx"],
  "onnxruntime-web": ["ort.wasm.min.js", "ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm"],
})) for (const file of files) copyFileSync(join(realpathSync(join(web, "node_modules", pkg)), "dist", file), join(out, file));
