import type { ReactNode } from "react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { api, errorText } from "../shared/api";
import type { Dashboard } from "../shared/types";

type AppContext = {
  revision: number;
  refresh: () => void;
  notify: (text: string) => void;
  dashboard?: Dashboard;
  dashboardError: string;
  streamReady: boolean;
};
const Context = createContext<AppContext | null>(null);
export function WorkbenchProvider({ children }: { children: ReactNode }) {
  const [revision, setRevision] = useState(0);
  const [dashboard, setDashboard] = useState<Dashboard>();
  const [dashboardError, setDashboardError] = useState("");
  const [streamReady, setStreamReady] = useState(false);
  const [message, setMessage] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const refresh = useCallback(() => setRevision((value) => value + 1), []);
  const notify = useCallback((text: string) => {
    setMessage(text);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setMessage(""), 5500);
  }, []);
  useEffect(() => {
    const abort = new AbortController();
    api<Dashboard>("/api/dashboard", { signal: abort.signal })
      .then((value) => {
        setDashboard(value);
        setDashboardError("");
      })
      .catch((error) => {
        if (!abort.signal.aborted) setDashboardError(errorText(error));
      });
    return () => abort.abort();
  }, [revision]);
  useEffect(() => {
    const stream = new EventSource("/api/events");
    let refreshTimer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(refresh, 180);
    };
    stream.onopen = () => {
      setStreamReady(true);
      refresh();
    };
    stream.addEventListener("update", schedule);
    stream.onerror = () => setStreamReady(false);
    const reconnectCheck = setInterval(() => {
      if (stream.readyState !== EventSource.OPEN) refresh();
    }, 10000);
    const focus = () => refresh();
    window.addEventListener("focus", focus);
    return () => {
      stream.close();
      clearTimeout(refreshTimer);
      clearTimeout(timer.current);
      clearInterval(reconnectCheck);
      window.removeEventListener("focus", focus);
    };
  }, [refresh]);
  return (
    <Context.Provider
      value={{
        revision,
        refresh,
        notify,
        dashboard,
        dashboardError,
        streamReady,
      }}
    >
      {children}
      <div
        className={`toast ${message ? "visible" : ""}`}
        role="status"
        aria-live="polite"
      >
        {message}
      </div>
    </Context.Provider>
  );
}
export function useWorkbench() {
  const context = useContext(Context);
  if (!context) throw new Error("缺少工作台上下文");
  return context;
}
export function useResource<T>(path: string | null) {
  const { revision } = useWorkbench();
  const [data, setData] = useState<T>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(!!path);
  const previousPath = useRef(path);
  useEffect(() => {
    if (!path) {
      setData(undefined);
      setLoading(false);
      setError("");
      return;
    }
    const abort = new AbortController();
    if (previousPath.current !== path) {
      setData(undefined);
      previousPath.current = path;
    }
    setLoading(true);
    api<T>(path, { signal: abort.signal })
      .then((value) => {
        setData(value);
        setError("");
      })
      .catch((error) => {
        if (!abort.signal.aborted) setError(errorText(error));
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, [path, revision]);
  return { data, error, loading };
}
const historyStack: string[] = [
  typeof location !== "undefined"
    ? location.hash.slice(1) || "library"
    : "library",
];

export function useRoute() {
  const [route, setRoute] = useState(() => location.hash.slice(1) || "library");
  useEffect(() => {
    const changed = () => {
      const current = location.hash.slice(1) || "library";
      setRoute(current);
      if (historyStack[historyStack.length - 1] !== current) {
        if (
          historyStack.length > 1 &&
          historyStack[historyStack.length - 2] === current
        ) {
          historyStack.pop();
        } else {
          historyStack.push(current);
        }
      }
      window.scrollTo(0, 0);
    };
    window.addEventListener("hashchange", changed);
    return () => window.removeEventListener("hashchange", changed);
  }, []);
  return route;
}
export const go = (route: string) => {
  if (location.hash.slice(1) !== route) {
    location.hash = route;
  }
};
export const goBack = (fallback = "library") => {
  if (historyStack.length > 1) {
    historyStack.pop();
    const prev = historyStack[historyStack.length - 1];
    if (prev) {
      location.hash = prev;
      return;
    }
  }
  if (window.history.length > 1) {
    window.history.back();
  } else {
    location.hash = fallback;
  }
};
export const getBackLabel = (fallback = "library") => {
  const prev =
    historyStack.length > 1 ? historyStack[historyStack.length - 2] : "";
  const page = (prev || fallback).split("/")[0];
  const map: Record<string, string> = {
    library: "返回视频库",
    tasks: "返回分析任务",
    results: "返回批次结果",
    projects: "返回研究项目",
    project: "返回研究项目",
    evaluation: "返回评测",
    settings: "返回设置",
  };
  return map[page] || "返回上一页";
};
export const date = (value?: number) =>
  value
    ? new Intl.DateTimeFormat("zh-CN", {
        month: "numeric",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }).format(new Date(value))
    : "—";
export const quantity = (value?: number) =>
  value == null || !Number.isFinite(Number(value))
    ? "—"
    : value >= 10000
      ? `${(value / 10000).toFixed(1)}万`
      : new Intl.NumberFormat("zh-CN").format(value);
export const duration = (ms?: number) =>
  ms == null || ms <= 0
    ? "—"
    : `${String(Math.floor(ms / 60000)).padStart(2, "0")}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;
export const statusLabel = (status: string) =>
  ({
    unanalysed: "未分析",
    queued: "排队中",
    running: "分析中",
    completed: "已分析",
    failed: "分析失败",
  })[status] || status;
export const statusClass = (status: string) =>
  status === "completed" ? "done" : status;
export const modeLabel = (mode?: string) =>
  ({ hook: "开头分析", transcript: "全文转写", full: "全片分析" })[
    mode || "hook"
  ] || "分析";
export const stageNames = [
  "获取视频",
  "截取所选开头",
  "提取画面与口播",
  "分析钩子",
  "保存结果",
];
export const stageKeys = [
  "acquiring",
  "extracting",
  "transcribing",
  "analyzing",
  "saving",
];
export const stageNamesByMode: Record<string, string[]> = {
  hook: ["获取视频", "截取所选开头", "提取画面与口播", "分析钩子", "保存结果"],
  transcript: ["获取视频", "提取全片音频", "分块转写", "整理全文", "保存版本"],
  full: [
    "获取视频",
    "补齐转写",
    "内容分段",
    "提取代表帧",
    "分段观察与归纳",
    "保存结果",
  ],
};
export const stageKeysByMode: Record<string, string[]> = {
  hook: ["acquiring", "extracting", "transcribing", "analyzing", "saving"],
  transcript: ["acquiring", "audio", "transcribing", "transcribing", "saving"],
  full: [
    "acquiring",
    "transcribing",
    "segmenting",
    "frames",
    "analyzing",
    "saving",
  ],
};
export const runStatusLabel = (status: string) =>
  ({
    queued: "排队中",
    running: "执行中",
    waiting_for_input: "等待确认",
    completed: "已完成",
    partial: "部分完成",
    failed: "失败",
    cancelled: "已暂停",
  })[status] || status;
