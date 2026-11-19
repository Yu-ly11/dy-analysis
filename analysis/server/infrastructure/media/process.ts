import { spawn } from "node:child_process";
import path from "node:path";
const mediaProcesses = new Set<ReturnType<typeof spawn>>();
export function stopMediaProcesses() {
  for (const child of mediaProcesses) child.kill();
}
export function runProcess(
  command: string,
  args: string[],
  timeoutMs = 45000,
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    mediaProcesses.add(child);
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      mediaProcesses.delete(child);
      clearTimeout(timer);
      error ? reject(error) : resolve({ stdout, stderr });
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(
        new Error("本地媒体处理超时，请检查视频是否损坏或处理工具是否可用。"),
      );
    }, timeoutMs);
    child.stdout.on("data", (bytes) => {
      stdout += bytes.toString();
      if (stdout.length > 5_000_000) {
        child.kill();
        finish(new Error("媒体处理输出超出限制。"));
      }
    });
    child.stderr.on("data", (bytes) => {
      stderr = (stderr + bytes.toString()).slice(-5000);
    });
    child.on("error", () =>
      finish(
        new Error(
          `无法启动 ${path.basename(command)}，请运行环境检查或安装依赖。`,
        ),
      ),
    );
    child.on("close", (code) =>
      finish(
        code === 0
          ? undefined
          : new Error(
              `媒体处理失败（${path.basename(command)}，退出码 ${code}）：${stderr.slice(-1000)}`,
            ),
      ),
    );
  });
}
