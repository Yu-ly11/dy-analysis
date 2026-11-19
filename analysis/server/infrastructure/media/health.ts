import path from "node:path";
import { projectRoot } from "../../bootstrap/paths.ts";
import { runProcess } from "./process.ts";
import { runtimePaths } from "./runtime.ts";
export async function detectRuntime() {
  const tools = runtimePaths();
  const check = async (command: string) => {
    try {
      await runProcess(command, ["-version"], 10000);
      return true;
    } catch {
      return false;
    }
  };
  const [ffmpeg, ffprobe] = await Promise.all([
    check(tools.ffmpeg),
    check(tools.ffprobe),
  ]);
  let asr: any;
  try {
    const { stdout } = await runProcess(
      tools.python,
      [path.join(projectRoot, "python/asr_worker.py"), "--health"],
      12000,
    );
    asr = JSON.parse(stdout.trim());
  } catch {
    asr = {
      available: false,
      packageInstalled: false,
      modelCached: false,
      error: "本机 Python 或语音依赖尚未准备好。",
    };
  }
  return { ffmpeg, ffprobe, asr, python: asr.packageInstalled ? true : false };
}
