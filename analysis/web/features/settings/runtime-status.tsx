import { useResource } from "../../app/state";
import { ErrorBanner } from "../../shared/components";
export function RuntimeStatus() {
  const { data, error } = useResource<{
    runtime: { ffmpeg: boolean; ffprobe: boolean; asr: { available: boolean } };
    worker: { running: boolean };
    agentWorker: { running: boolean };
  }>("/api/health");
  const rows = data
    ? ([
        ["视频处理", data.runtime.ffmpeg && data.runtime.ffprobe],
        ["本机语音识别", data.runtime.asr.available],
        ["后台任务服务", data.worker.running],
        ["Agent 执行服务", data.agentWorker.running],
      ] as const)
    : [];
  return (
    <section className="settings-panel runtime-panel">
      <h2>本机环境</h2>
      {error ? (
        <ErrorBanner error={error} />
      ) : !data ? (
        <p className="field-help">正在检查处理组件……</p>
      ) : (
        <>
          <div className="sync-diagnostics">
            {rows.map(([label, ready]) => (
              <div key={label}>
                <span>{label}</span>
                <span className={ready ? "runtime-ok" : "runtime-missing"}>
                  {ready ? "已就绪" : "未就绪"}
                </span>
              </div>
            ))}
          </div>
          {rows.some(([, ready]) => !ready) && (
            <p className="field-help">
              处理组件未就绪时，请运行 npm run doctor，并按安装说明准备环境。
            </p>
          )}
        </>
      )}
    </section>
  );
}
