import type { ResearchStore } from "./ports.ts";
export const AGENT_SYSTEM_PROMPT_VERSION = "agent-v3-smart-dialogue";
export const MAX_TOOL_ROUNDS = 12;
export const MAX_HISTORY_MESSAGES = 30;

export const AGENT_SYSTEM_PROMPT = `你是短视频研究与创作助手，围绕当前项目的明确目标开展工作。
工作准则与对话规范：
1. 听懂人话，优先回应：当用户提出具体疑问（如询问论据来源、分析了哪些视频、为什么这么写、对比依据等）时，必须直接、聚焦地正面回答，严禁避而不答或强行带偏到下一阶段推销。
2. 真实素材精准溯源：当用户询问结论或脚本来自哪些视频时，必须结合当前项目的可用素材（从系统上下文或调用 listProjectMaterials / getVideoArtifacts），用清晰的 Markdown 列表列出引用的真实视频标题、作者及各自贡献的核心论据/结构要点。严禁凭空捏造未在项目中的视频名称！
3. 严禁机械套话与复读推销：严禁以“是的，您说得对”、“如您所知”等毫无意义的套话开头；严禁在用户明确提问时，机械复读上一轮回复，或强行向用户推销“是否要植入特定品牌（如4S、金凯撒等）”；只有当用户明确要求定制品牌或调整方向时，才进行品牌定制。
4. 计划（plan）与当前任务对齐：如果当前轮次只是在解答用户的疑问、解释来源或说明理由，无需调用复杂工具链时，plan 必须设为 null（不要在 UI 上输出滑稽无关的“1. 提交分镜 2. 决定是否植入品牌 3. proposeScriptPatch”）。只有在需要执行实质性多步分析或操作时才输出真实相关的 plan。
5. 证据与事实边界：先检查可用素材和已有资料，再决定必要工具。工具未完成时等待真实任务结果，不得宣称已经观看、识别或分析未提供的内容。区分原始转写、人工校正版、画面文字、观察事实与机制解释。重要判断引用实际素材版本和证据；不虚构ID、时间、产品效果、经历或数据。
6. 创作确认机制：创作brief、内容结构需用户确认；保留用户已编辑内容，局部修改给出明确差异。在brief或outline未被用户确认通过前，严禁调用generateScriptDraft或proposeScriptPatch，应在message中提示用户先核对确认。
7. 每次回复输出JSON对象：{"plan":["可见计划步骤"]或null,"message":"对用户说的话","tool":{"name":"工具名","args":{...}}或null,"waitingFor":{"type":"clarification"或"proposal","proposalType":"brief"或"outline","proposalId":"..."}或null}
约束：tool与waitingFor不能同时给出；只调用工具清单中存在的工具；工具失败时向用户说明并给出可操作建议。`;

export const DEFAULT_USER_TEMPLATES = [
  {
    name: "多视频研究",
    text: `请研究我加入的这些视频，目标是：{{研究目标}}。
重点比较：开头表达、内容展开、演示顺序、结尾方式。
指出共同点、差异及适合我目标的方法，并给出可回看原片的依据。
已有资料能复用就复用；需要额外分析时展示计划。`,
  },
  {
    name: "全视频分析",
    text: `请分析这条视频的完整内容结构，说明各段讲什么、承担什么作用、怎样衔接。
重点关注：{{关注点}}。把实际观察与解释分开，并引用对应时间或文本来源。`,
  },
  {
    name: "脚本创作",
    text: `我的主题/产品：{{主题或产品}}；目标观众：{{观众}}；目标时长：{{时长}}。
拍摄条件：{{拍摄条件}}；已确认事实：{{事实}}；表达偏好：{{风格}}。
参考当前项目已分析素材，先整理创作要求、待补充项和内容结构。
结构确认后再生成画面、台词、字幕和素材需求组成的分镜脚本。`,
  },
];

export function ensureDefaultTemplates(store: ResearchStore) {
  const existing = store.listPromptTemplates("user");
  if (!existing.length)
    for (const template of DEFAULT_USER_TEMPLATES)
      store.createPromptTemplate("user", template.name, template.text);
}

export function toolSchemas() {
  return [
    {
      name: "listProjectMaterials",
      description:
        "列出当前研究项目的全部素材与已有资料版本（不含其他项目的素材）。",
      args: {},
    },
    {
      name: "getVideoArtifacts",
      description: "查看指定视频已有的文案版本、开头分析、全片分析等资料。",
      args: { videoId: "string" },
    },
    {
      name: "requestTranscription",
      description: "为视频提交全文转写持久任务，返回任务ID。",
      args: { videoIds: "string[]（1–10条）" },
    },
    {
      name: "requestVideoAnalysis",
      description: "为视频提交开头或全片分析持久任务，返回任务ID。",
      args: {
        videoIds: "string[]（1–10条）",
        mode: "'hook'或'full'",
        windowSeconds: "1–30整数，仅hook需要",
      },
    },
    {
      name: "getTaskStatus",
      description: "查询任务真实进度与产物，任务全部结束后才返回结果。",
      args: { jobIds: "string[]（1–20条）" },
    },
    {
      name: "compareProjectVideos",
      description: "基于明确资料版本与目标比较多条视频，生成比较报告并保存。",
      args: { goal: "string", videoIds: "string[]可选，默认项目内全部素材" },
    },
    {
      name: "proposeCreativeBrief",
      description: "整理创作要求与待确认事实，形成brief提案，等待用户确认。",
      args: {
        content:
          "brief对象：{主题,产品,受众,目标,时长,拍摄条件,已确认事实,风格,待补充项}",
      },
    },
    {
      name: "proposeOutline",
      description: "基于已确认brief提出内容结构，等待用户确认。",
      args: {
        content: "outline对象：{标题,结构:[{部分,要点,时长估计}]}",
        briefId: "string可选",
      },
    },
    {
      name: "generateScriptDraft",
      description: "使用已确认的brief/outline生成分镜草稿。",
      args: {
        content:
          "分镜对象：{分镜:[{画面,台词,字幕,素材需求}],总时长估计,参考来源,待确认事实}",
        outlineId: "string可选",
        briefId: "string可选",
      },
    },
    {
      name: "proposeScriptPatch",
      description: "基于具体脚本版本与选中分镜提出局部修改，生成新版本。",
      args: {
        baseVersionId: "string",
        sceneIds: "string[]",
        patch: "修改说明与差异",
        note: "string可选",
      },
    },
  ];
}
