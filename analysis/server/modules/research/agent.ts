import type { AgentMessage } from "../../../contracts/types.ts";
import { projectContext } from "./context.ts";
import type { ResearchStore } from "./ports.ts";
import {
  AGENT_SYSTEM_PROMPT,
  MAX_HISTORY_MESSAGES,
  MAX_TOOL_ROUNDS,
  toolSchemas,
} from "./prompts.ts";
import { waitForJobs } from "./task-waiter.ts";
import type { ResearchToolDependencies } from "./tools.ts";
import { createResearchTools } from "./tools.ts";

import type { CompletionClient } from "../../../contracts/models.ts";
import type { ModelConfig } from "../../../contracts/types.ts";
export function createAgentRunner(
  dependencies: ResearchToolDependencies & {
    completion: CompletionClient;
    configForRole: (store: ResearchStore) => ModelConfig;
  },
) {
  const { completion, configForRole } = dependencies;
  const { runTool } = createResearchTools(dependencies);
  async function executeAgentRun(
    store: ResearchStore,
    runId: string,
    signal: AbortSignal,
    sleep: (ms: number) => Promise<void>,
  ) {
    const run = store.getRun(runId);
    if (!run || run.status !== "running") return;
    const currentAttempt = run.attempt;
    const stop = () => {
      if (signal.aborted) return true;
      const latest = store.getRun(runId);
      return (
        !latest ||
        latest.status !== "running" ||
        latest.attempt !== currentAttempt
      );
    };
    const config = configForRole(store);
    // 监听数据库取消/状态变更，立即中止正在进行的模型请求或任务等待
    const runAbort = new AbortController();
    const onParentAbort = () => runAbort.abort();
    if (signal.aborted) runAbort.abort();
    else signal.addEventListener("abort", onParentAbort, { once: true });
    const cancelWatcher = setInterval(() => {
      if (stop()) runAbort.abort();
    }, 150);
    const heartbeat = setInterval(() => {
      if (!stop()) store.updateRun(runId, { leaseUntil: Date.now() + 120000 });
    }, 15000);
    try {
      let rounds = 0;
      while (!stop() && rounds < MAX_TOOL_ROUNDS) {
        rounds++;
        const messages = store.runMessages(runId).slice(-MAX_HISTORY_MESSAGES);
        const context = projectContext(store, run.projectId);
        const history = messages.map((message) => {
          let textContent = "";
          if (message.kind === "plan") {
            textContent = `[计划] ${JSON.stringify(message.content)}`;
          } else if (message.kind === "proposal") {
            textContent = `[提案等待确认] ${JSON.stringify(message.content)}`;
          } else if (typeof message.content === "string") {
            textContent = message.content;
          } else if (
            message.content &&
            typeof message.content === "object" &&
            "text" in (message.content as any)
          ) {
            textContent = String((message.content as any).text);
          } else {
            textContent = JSON.stringify(message.content);
          }
          return {
            role:
              message.role === "user"
                ? "user"
                : message.role === "assistant"
                  ? "assistant"
                  : "user",
            content: textContent,
          };
        });
        const chat = [
          {
            role: "system",
            content: `${AGENT_SYSTEM_PROMPT}\n工具清单：${JSON.stringify(toolSchemas())}\n当前项目：${JSON.stringify({ goal: context.project?.goal || "", title: context.project?.title || "" })}\n可用素材与资料：${JSON.stringify(context.materials)}`,
          },
          ...(typeof run.promptSnapshot.renderedUserPrompt === "string"
            ? [{ role: "user", content: run.promptSnapshot.renderedUserPrompt }]
            : []),
          ...history,
        ];
        const lastMsg = messages[messages.length - 1];
        const isUserRecentQuestion =
          lastMsg &&
          lastMsg.role === "user" &&
          (lastMsg.kind === "chat" ||
            (lastMsg.content &&
              typeof lastMsg.content === "object" &&
              "text" in (lastMsg.content as any)));

        const promptInstruction = isUserRecentQuestion
          ? '优先针对用户最新提问/反馈做出清晰、专业的回答。如涉及素材溯源，请结合当前项目素材列出引用的视频标题、作者及论据贡献。如无需调用复杂工具，plan请设为null。仅返回控制JSON：{plan:null或数组,message:给用户的非空文字,tool:null或{name,args},waitingFor:null或{type:"clarification"}}。严禁答非所问，严禁盲目复读推销。'
          : '继续执行当前目标。仅返回控制JSON：{plan:null或数组,message:给用户的非空文字,tool:null或{name,args},waitingFor:null或{type:"clarification"}}。调用工具后等待真实结果。不要空对象结束。';

        chat.push({
          role: "user",
          content: promptInstruction,
        });
        const answer = await completion(config, chat, 4096, runAbort.signal);
        if (stop()) return;
        const parsed = answer.result;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
          throw new Error("Agent 输出不是 JSON 对象。");
        const plan = Array.isArray(parsed.plan)
          ? parsed.plan
              .filter(
                (step: unknown) => typeof step === "string" && step.trim(),
              )
              .slice(0, 8)
          : null;
        if (plan) {
          store.updateRun(runId, { plan: { steps: plan }, rounds });
          store.addRunMessage(runId, {
            role: "assistant",
            kind: "plan",
            content: { steps: plan },
          });
        }
        const text =
          typeof parsed.message === "string" && parsed.message.trim()
            ? parsed.message.trim().slice(0, 6000)
            : "";
        if (text)
          store.addRunMessage(runId, {
            role: "assistant",
            kind: "chat",
            content: { text },
          });
        const tool =
          parsed.tool &&
          typeof parsed.tool === "object" &&
          typeof parsed.tool.name === "string"
            ? parsed.tool
            : null;
        const waitingFor =
          parsed.waitingFor && typeof parsed.waitingFor === "object"
            ? parsed.waitingFor
            : null;
        if (tool) {
          if (stop()) return;
          const args =
            tool.args && typeof tool.args === "object" ? tool.args : {};
          const callId = store.addToolCall(runId, {
            tool: tool.name,
            inputSummary: args,
          });
          try {
            const outcome = await runTool(
              store,
              runId,
              tool.name,
              args,
              stop,
              sleep,
            );
            store.updateToolCall(callId, {
              status: "completed",
              outputSummary: outcome.output,
              productRefs: outcome.output,
            });
            store.addRunMessage(runId, {
              role: "system",
              kind: "notice",
              content: { tool: tool.name, result: outcome.output },
            });
            if (outcome.waitingFor) {
              store.updateRun(runId, { status: "waiting_for_input", rounds });
              store.addRunMessage(runId, {
                role: "assistant",
                kind: "proposal",
                content: { ...outcome.waitingFor, result: outcome.output },
              });
              return;
            }
          } catch (error) {
            const message =
              error instanceof Error ? error.message : "工具执行失败";
            store.updateToolCall(callId, { status: "failed", error: message });
            store.addRunMessage(runId, {
              role: "system",
              kind: "notice",
              content: { tool: tool.name, error: message },
            });
          }
          continue;
        }
        if (waitingFor) {
          if (waitingFor.type === "clarification") {
            store.updateRun(runId, { status: "waiting_for_input", rounds });
            return;
          }
          throw new Error(
            "waitingFor 只支持 clarification 或由工具生成的提案等待。",
          );
        }
        if (!text) {
          if (rounds >= 3)
            throw new Error(
              "模型连续未返回有效答复或工具调用，请检查Agent模型能力后继续。",
            );
          store.addRunMessage(runId, {
            role: "user",
            kind: "notice",
            content: {
              text: "上一轮返回空控制对象。请使用规定JSON给出message、tool或澄清请求，不能空对象结束任务。",
            },
          });
          continue;
        }
        // 没有工具也没有等待：本轮完成。
        const pendingJobs = store
          .toolCallsForRun(runId)
          .flatMap((call) =>
            Array.isArray(call.productRefs?.jobIds)
              ? call.productRefs.jobIds
              : [],
          )
          .filter((id: string) =>
            ["queued", "running"].includes(store.getJob(id)?.status || ""),
          );
        if (pendingJobs.length) {
          const results = await waitForJobs(store, pendingJobs, stop, sleep);
          store.addRunMessage(runId, {
            role: "user",
            kind: "notice",
            content: { tool: "getTaskStatus", results },
          });
          continue;
        }
        store.updateRun(runId, { status: "completed", rounds, error: null });
        return;
      }
      if (stop()) return;
      store.updateRun(runId, {
        status: rounds >= MAX_TOOL_ROUNDS ? "partial" : "failed",
        error:
          rounds >= MAX_TOOL_ROUNDS
            ? `已达到每轮${MAX_TOOL_ROUNDS}次工具调用上限，请查看已有产物后继续。`
            : "运行被停止。",
        rounds,
      });
    } catch (error) {
      if (!stop())
        store.updateRun(runId, {
          status: "failed",
          error:
            error instanceof Error
              ? error.message.slice(0, 2000)
              : "Agent 执行失败。",
        });
    } finally {
      clearInterval(cancelWatcher);
      signal.removeEventListener("abort", onParentAbort);
      clearInterval(heartbeat);
    }
  }

  return { executeAgentRun };
}
/** 用户在等待输入时继续：确认提案或追加消息都会让 run 重新排队执行。 */
export function resumeRun(
  store: ResearchStore,
  runId: string,
  message?: string,
): AgentMessage | null {
  const run = store.getRun(runId);
  if (!run) throw Object.assign(new Error("运行不存在"), { status: 404 });
  let saved: AgentMessage | null = null;
  if (message)
    saved = store.addRunMessage(runId, {
      role: "user",
      kind: "chat",
      content: { text: message },
    });
  if (
    [
      "waiting_for_input",
      "completed",
      "partial",
      "failed",
      "cancelled",
    ].includes(run.status)
  )
    store.updateRun(runId, { status: "queued", leaseUntil: null });
  return saved;
}
