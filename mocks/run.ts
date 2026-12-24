/** Start the mock providers on a fixed port for manual end-to-end runs: npm run mocks [-- --port 9990] */
import { startMock } from "./server.js";

const i = process.argv.indexOf("--port");
const port = i > 0 ? Number(process.argv[i + 1]) : Number(process.env.MOCK_PORT || 9990);
const m = await startMock(port);
console.log(`mock providers on ${m.url}
Run the app against them with (leave out SEED_DIR and CONFIG_DIR to start empty):
  SEED_DIR=${m.seed.dir} CONFIG_DIR=mocks/config X_API_BASE=${m.url} X_AUTH_BASE=${m.url} OPENAI_BASE=${m.url} GEMINI_BASE=${m.url} TYPESAFE_BASE=${m.url} PBS_BASE=${m.url} npm start
Control: POST ${m.url}/__control {"addNew":{"n":7}} · {"faults":{"openai.responses":[{"status":503,"times":4}]}} · {"noLogprobs":true}`);
