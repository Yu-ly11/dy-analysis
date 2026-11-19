import path from "node:path";
import { fileURLToPath } from "node:url";
import { createWorkbenchServer } from "./bootstrap/app.ts";
export { createWorkbenchServer } from "./bootstrap/app.ts";
export type { ServerOptions } from "./bootstrap/app.ts";

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const app = createWorkbenchServer();
  app.server.on("error", (error) => {
    console.error(`工作台启动失败：${error.message}`);
    process.exitCode = 1;
  });
  app.server.listen(app.port, "127.0.0.1", () => {
    console.log(`抖音分析助手 http://127.0.0.1:${app.port}`);
    app.startWorker();
    app.startAgentWorker();
  });
  const stop = () => {
    app.close().then(() => process.exit(0));
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}
