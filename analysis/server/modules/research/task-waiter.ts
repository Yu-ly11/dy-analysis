import type { ResearchStore } from "./ports.ts";
export async function waitForJobs(
  store: ResearchStore,
  jobIds: string[],
  stop: () => boolean,
  sleep: (ms: number) => Promise<void>,
): Promise<any[]> {
  const started = Date.now();
  const results: any[] = [];
  const pending = new Set(jobIds);
  while (pending.size && Date.now() - started < 20 * 60 * 1000) {
    if (stop()) throw new Error("运行已停止。");
    for (const id of [...pending]) {
      const job = store.getJob(id);
      if (!job) {
        pending.delete(id);
        results.push({ jobId: id, status: "missing" });
        continue;
      }
      if (["completed", "failed"].includes(job.status)) {
        pending.delete(id);
        results.push({
          jobId: id,
          status: job.status,
          mode: job.mode,
          error: job.error,
          artifacts: job.artifacts,
        });
      }
    }
    if (pending.size) await sleep(1500);
  }
  if (pending.size)
    for (const id of pending) results.push({ jobId: id, status: "timeout" });
  return results;
}
