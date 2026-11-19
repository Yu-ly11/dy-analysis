import { deflateSync } from "node:zlib";
import type { ModelConfig } from "../../../contracts/types.ts";
import { completion } from "./chat-client.ts";
function crc32(bytes: Uint8Array) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function redTestImage() {
  const chunk = (name: string, data: Buffer) => {
    const kind = Buffer.from(name);
    const size = Buffer.alloc(4);
    size.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([kind, data])));
    return Buffer.concat([size, kind, data, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(32, 0);
  header.writeUInt32BE(32, 4);
  header[8] = 8;
  header[9] = 2;
  const raw = Buffer.alloc((32 * 3 + 1) * 32);
  for (let y = 0; y < 32; y++)
    for (let x = 0; x < 32; x++) raw[y * 97 + 1 + x * 3] = 255;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
export async function testModelConnection(config: ModelConfig) {
  const started = Date.now();
  const { result, usage, model } = await completion(
    config,
    [
      {
        role: "user",
        content: [
          {
            type: "text",
            text: '观察这张纯色测试图片，判断主体颜色。只返回JSON对象{"color":"red|green|blue|other"}，不要根据文字猜颜色。',
          },
          {
            type: "image_url",
            image_url: {
              url: `data:image/png;base64,${redTestImage().toString("base64")}`,
            },
          },
        ],
      },
    ],
    150,
  );
  if (!["red", "红", "红色"].includes(String(result.color).toLowerCase()))
    throw new Error(
      "接口可访问，但未通过图像内容检查。请确认模型支持视觉输入。",
    );
  return {
    ok: true,
    imageSupported: true,
    model,
    elapsedMs: Date.now() - started,
    usage,
  };
}
