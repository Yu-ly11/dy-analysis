export type { ModelConfig } from "./types.ts";
export type Transcript = {
  id: string;
  start: number;
  end: number;
  text: string;
  words?: unknown[];
};
export type FrameInput = {
  id: string;
  time: number;
  path: string;
  url: string;
};
export type HookReport = {
  hookTypes: string[];
  headline: string;
  summary: string;
  evidence: {
    id: string;
    time: number;
    kind: "visual" | "speech" | "text";
    title: string;
    description: string;
    observation?: string;
    mechanism?: string;
    frameIds: string[];
    transcriptIds: string[];
  }[];
  coordination: string;
  takeaways: string[];
  limitations: string[];
  transferablePatterns?: { text: string; evidenceIds: string[] }[];
  hookSpans?: { start: number; end: number; evidenceIds: string[] }[];
};
export type FullWindowSegment = {
  id: string;
  start?: number;
  end?: number;
  role: string;
  observation: string;
  interpretation: string;
  frameIds: string[];
  transcriptIds: string[];
};
export type FullAnalysisReport = {
  overview: { topic: string; contentType: string; organization: string };
  segments: {
    id: string;
    start?: number;
    end?: number;
    timingPrecision: "none" | "chunk" | "segment" | "word";
    role: string;
    observation: string;
    interpretation: string;
    frameRefs: string[];
    transcriptRefs: string[];
  }[];
  structureSummary: string;
  transitions: string[];
  ending: string;
  reusablePatterns: { text: string; segmentRefs: string[] }[];
  uncertainties: string[];
  observedRange?: { start: number; end: number; note?: string };
};
