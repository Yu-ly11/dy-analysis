import { asr } from "../infrastructure/asr/local.ts";
import {
  chunkAudio,
  extractFullAudio,
  mediaVersionOf,
} from "../infrastructure/media/files.ts";
import { transcribeApi } from "../infrastructure/models/asr-api.ts";
import { createTranscriptionService } from "../modules/analysis/transcript.ts";
export const { runFullTranscription } = createTranscriptionService({
  media: { extractFullAudio, chunkAudio },
  asr,
  transcribeApi,
});
export const sourceMediaVersion = mediaVersionOf;
