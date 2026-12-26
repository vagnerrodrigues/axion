/** Roda a extração fora do processo principal de eventos: arquivo grande não trava a API. */
import { parentPort, workerData } from "node:worker_threads";
import { ExtractError, extractText, type FileType } from "./extract.js";

const { type, data } = workerData as { type: FileType; data: Uint8Array };
try {
  parentPort!.postMessage(await extractText(type, Buffer.from(data)));
} catch (e) {
  parentPort!.postMessage({ error: e instanceof ExtractError ? e.code : "corrupt_file" });
}
