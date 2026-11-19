import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { unlink } from "node:fs/promises";
import path from "node:path";
import type { ModelConfig } from "../../../contracts/types.ts";
import { projectRoot } from "../../bootstrap/paths.ts";
import { fail } from "../../modules/shared/validation.ts";
import { runProcess } from "../media/process.ts";
import { runtimePaths } from "../media/runtime.ts";
import { transcribeApi } from "./asr-api.ts";
import { completion } from "./chat-client.ts";
import { testModelConnection } from "./probe.ts";
export async function testCapability(
  config: ModelConfig,
  capability: string,
  dataDir: string,
) {
  if (capability === "vision") return testModelConnection(config);
  if (capability === "asr") {
    const source = path.join(projectRoot, "tests/fixtures/media/sample.mp4");
    if (!existsSync(source))
      throw fail("缺少测试音频样本 tests/fixtures/media/sample.mp4");
    const temporary = path.join(dataDir, `asr-test-${randomUUID()}.wav`);
    await runProcess(
      runtimePaths().ffmpeg,
      [
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-i",
        source,
        "-t",
        "5",
        "-vn",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-c:a",
        "pcm_s16le",
        temporary,
      ],
      30000,
    );
    try {
      const outcome = await transcribeApi(config, { audioPath: temporary });
      return {
        ok: true,
        asrSupported: true,
        textPreview: outcome.text.slice(0, 80),
        elapsedMs: outcome.elapsedMs,
        model: config.model,
      };
    } finally {
      await unlink(temporary).catch(() => {});
    }
  }
  const answer = await completion(
    config,
    [{ role: "user", content: '只返回JSON对象{"ok":true}' }],
    100,
  );
  return {
    ok: true,
    [capability === "agent" ? "agentFormatSupported" : "textSupported"]: true,
    model: answer.model,
    elapsedMs: 0,
    usage: answer.usage,
  };
}
