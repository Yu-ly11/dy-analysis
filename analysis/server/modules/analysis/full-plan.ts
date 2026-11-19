export function planFullWindows(duration: number, segments: any[]) {
  if (!Number.isFinite(duration) || duration <= 0)
    throw new Error("无法取得视频实际时长。");
  const count = Math.max(1, Math.ceil(duration / 45));
  if (count > 80) throw new Error("视频超过60分钟，当前请分段上传。");
  return Array.from({ length: count }, (_, index) => {
    const start = (duration * index) / count,
      end = (duration * (index + 1)) / count;
    // 无时间的人工校正版作为全文上下文保留，不人为分配句级时间。
    const group = segments.filter(
      (s) =>
        !Number.isFinite(s.start) ||
        !Number.isFinite(s.end) ||
        (s.end > start && s.start < end),
    );
    return {
      index,
      start,
      end,
      segments: group,
      frames: [] as any[],
      times: [0.1, 0.4, 0.7, 0.95].map((fraction) =>
        Math.max(
          0,
          Math.min(duration - 0.05, start + (end - start) * fraction),
        ),
      ),
    };
  });
}
