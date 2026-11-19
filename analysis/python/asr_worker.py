"""Persistent local ASR worker. JSONL on stdin/stdout; model stays loaded between jobs."""
import contextlib
import importlib.util
import json
import os
from pathlib import Path
import sys
import time

os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
os.environ.setdefault("HF_HUB_OFFLINE", "1")
_model = None


def model_path():
    configured = os.environ.get("ASR_MODEL_PATH")
    if configured:
        return configured if Path(configured).is_dir() else None
    cache = Path(os.environ.get("HF_HOME", str(Path.home() / ".cache/huggingface"))) / "hub/models--Systran--faster-whisper-small/snapshots"
    if cache.is_dir():
        for folder in sorted(cache.iterdir()):
            if (folder / "model.bin").is_file():
                return str(folder)
    return None


def health():
    available = importlib.util.find_spec("faster_whisper") is not None
    return {"available": available and bool(model_path()), "packageInstalled": available, "modelCached": bool(model_path()), "engine": "faster-whisper-small", "device": "cpu", "loaded": _model is not None}


def transcribe(request):
    global _model
    status = health()
    if not status["available"]:
        raise RuntimeError("本机语音识别依赖或 Whisper small 模型未准备好，请运行语音环境安装脚本。")
    audio = Path(request["audioPath"])
    if not audio.is_file():
        raise RuntimeError("待转写音频不存在。")
    window_seconds = float(request.get("windowSeconds", 3))
    if window_seconds < 0 or window_seconds > 3600:
        raise RuntimeError("Invalid transcription range")
    # windowSeconds<=0 表示全片转写，不截断、不钳制时间戳。
    full_audio = window_seconds <= 0
    started = time.perf_counter()
    with contextlib.redirect_stdout(sys.stderr):
        if _model is None:
            from faster_whisper import WhisperModel
            _model = WhisperModel(model_path(), device="cpu", compute_type="int8", cpu_threads=int(os.environ.get("ASR_THREADS", "4")), local_files_only=True)
        segments, info = _model.transcribe(str(audio), language=request.get("language", "zh"), word_timestamps=True, vad_filter=True)
        output = []
        for segment in segments:
            start = float(segment.start)
            end = float(segment.end)
            if not full_audio:
                start = max(0.0, min(window_seconds, start))
                end = max(start, min(window_seconds, end))
            text = segment.text.strip()
            if text and (full_audio or start < window_seconds):
                words = []
                if not full_audio:
                    words = [{"word": word.word.strip(), "start": max(0.0, min(window_seconds, float(word.start))), "end": max(0.0, min(window_seconds, float(word.end)))} for word in (segment.words or []) if word.word.strip() and word.start < window_seconds]
                output.append({"id": "t" + str(len(output)), "start": round(start, 3), "end": round(end, 3), "text": text, "words": words})
    return {"segments": output, "elapsedMs": round((time.perf_counter() - started) * 1000), "engine": "faster-whisper-small", "language": str(getattr(info, "language", "zh")), "timestampsEstimated": True, "fullAudio": full_audio}


if "--health" in sys.argv:
    print(json.dumps(health(), ensure_ascii=False), flush=True)
else:
    for line in sys.stdin:
        try:
            request = json.loads(line)
            result = health() if request.get("action") == "health" else transcribe(request)
            print(json.dumps({"id": request.get("id"), "ok": True, "result": result}, ensure_ascii=False), flush=True)
        except Exception as error:
            print(json.dumps({"id": locals().get("request", {}).get("id"), "ok": False, "error": str(error)[:600]}, ensure_ascii=False), flush=True)
