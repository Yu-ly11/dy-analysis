import { existsSync } from "node:fs";
import path from "node:path";
import { projectRoot } from "../../bootstrap/paths.ts";
function firstExisting(candidates: string[]) {
  return candidates.find((p) => p && existsSync(p));
}
export function runtimePaths() {
  const python =
    firstExisting([
      process.env.WORKBENCH_PYTHON || "",
      path.join(projectRoot, "python/.venv/Scripts/python.exe"),
      path.join(projectRoot, "python/.venv/bin/python"),
    ]) || (process.platform === "win32" ? "python" : "python3");
  const pythonHome = path.resolve(path.dirname(python), "..");
  const bin = path.join(pythonHome, "Lib/site-packages/ffmpeg/binaries/bin");
  const suffix = process.platform === "win32" ? ".exe" : "";
  const ffmpeg =
    firstExisting([
      process.env.FFMPEG_PATH || "",
      path.join(projectRoot, "bin", `ffmpeg${suffix}`),
      path.join(bin, `ffmpeg${suffix}`),
      path.join(path.dirname(python), `ffmpeg${suffix}`),
    ]) || "ffmpeg";
  const ffprobe =
    firstExisting([
      process.env.FFPROBE_PATH || "",
      path.join(path.dirname(ffmpeg), `ffprobe${suffix}`),
      path.join(bin, `ffprobe${suffix}`),
    ]) || "ffprobe";
  return { python, ffmpeg, ffprobe };
}
