import { createApp } from "./app.factory.js";

const app = await createApp();
const port = Number(process.env.API_PORT ?? 4000);
await app.listen(port);
console.log(`AXION API em http://localhost:${port}/v1`);
