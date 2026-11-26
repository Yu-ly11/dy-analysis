<div align="center">

<h1>🎬 抖音分析助手 · Douyin Analysis Workbench</h1>

<p><strong>面向短视频研究者与创作者的本地化视频拆解、口播提取与 AI 脚本创作工作台</strong></p>

<p>集 <strong>Chrome/Edge 旁路采集插件</strong>、<strong>本地高速语音转写</strong>、<strong>多模态视觉结构拆解</strong>、<strong>多视频 Agent 对比研究</strong> 与 <strong>分镜脚本创作</strong> 于一体，全流程数据私有化存储在本地。</p>

<p>
  <a href="https://nodejs.org/"><img src="https://img.shields.io/badge/Node.js-24%2B-339933?logo=nodedotjs&logoColor=white" height="22" alt="Node.js 24+" /></a>
  <a href="https://www.python.org/"><img src="https://img.shields.io/badge/Python-3.12-3776AB?logo=python&logoColor=white" height="22" alt="Python 3.12" /></a>
  <a href="https://react.dev/"><img src="https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black" height="22" alt="React 19" /></a>
  <a href="./extension/manifest.json"><img src="https://img.shields.io/badge/Extension-MV3-4285F4?logo=googlechrome&logoColor=white" height="22" alt="Manifest V3" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-yellow.svg" height="22" alt="License: MIT" /></a>
</p>

<!-- TODO: 替换为工作台主界面全景截图 -->
<!-- <img src="./docs/images/workbench-overview.png" width="100%" alt="工作台主界面" /> -->

</div>

---

## ✨ 为什么选择「抖音分析助手」？

做爆款拆解和内容研究时，传统流程往往需要「刷视频 → 手动记笔记 → 找工具下视频 → 传网盘转文字 → 复制给 AI 总结」，步骤割裂、耗时极长且数据分散。本项目将整条链路打通为**极速、私密、可沉淀的本地工作流**：

| 核心优势 | 实现方式与实际体验 |
| :--- | :--- |
| ⚡ **分析速度快、Token 省** | **不上传整段视频**：FFmpeg 精准抽取关键时间点代表帧，搭配局部/全片转写文本送入视觉模型，大幅降低网络传输与模型推理耗时，显著节省 API 费用。 |
| 🎙️ **常驻本地极速语音转写** | 内置基于 `faster-whisper`（CTranslate2 `int8` 量化 + VAD 静音过滤）的**常驻 Python 推理进程**，模型加载后常驻内存无需反复冷启动；也支持随时切换云端 ASR API。 |
| ♻️ **全链路缓存与断点复用** | 媒体帧提取缓存、ASR 结果缓存、同媒体版本文案自动复用；全片分窗分析支持**窗口级 Checkpoint**，单个窗口失败重试时直接复用已完成窗口，不从头重跑。 |
| 🛡️ **旁路采集，风控无感** | 浏览器插件在真实页面主世界旁路截获响应，**不自行拼装请求、不向任何云端发送抖音 Cookie**；同步时仅传元数据，分析时才按需下载视频。 |
| 🔒 **纯本地私有化架构** | 任务队列、分析结果、历史版本全部存在本地 `SQLite`，音视频与抽帧存于本地目录。无需 Redis 或外部数据库，关闭网页也不中断后台分析任务。 |
| 🤖 **从拆解到创作的完整闭环** | 不止于看单条视频——支持 AI Agent 跨视频横向对比、提炼可复用结构，并直接生成可逐条编辑、局部 AI 改写的分镜脚本。 |

---

## 🎯 核心功能全景

### 1. 浏览器采集插件：`DY 采集助手 · 本地版`

位于 [`extension/`](./extension) 目录，基于 Chrome / Edge **Manifest V3** 原生构建，零外部运行依赖，支持侧边栏面板（`Ctrl+Shift+Y`）常驻操作与快捷键启停（`Ctrl+Shift+K`）。

<!-- TODO: 替换为插件采集与数据管理截图 -->
<!-- ![插件侧边栏面板](./docs/images/extension-panel.png) -->

- **多模式精准采集**
  - **关键词搜索采集**：支持批量输入多个关键词，自定义每词采集条数（1–500），支持按**综合 / 最多赞 / 最新**排序，以及按**一天内 / 一周内 / 半年内 / 不限**筛选发布时间。
  - **指定链接采集**：批量粘贴视频链接或达人主页链接，自动识别类型并排队采集。
  - **被动采集（可选）**：开启后在日常刷抖音时自动将刷到的视频静默入库。
  - **防风控调度**：支持自定义请求最小/最大间隔、单页超时、补滚次数、后台静默标签页打开；也可按需切换快速模式。
- **插件内数据管理与批处理**
  - 分类浏览**视频 / 达人 / 评论 / 素材库**，支持关键词、排序、筛选（全部 / 仅本次采集 / 分组 / 审核状态）。
  - 批量操作：**收藏入库、通过/拒绝状态标记、补全数据、重采、网页截图（打包 ZIP）、下载视频/全部素材、导出评论（可设每条视频导出条数）、复制链接**。
- **多格式独立导出**
  - 即使不连接工作台，插件本身也可独立导出 **Excel (`.xlsx`) / CSV (`.csv`) / JSON (`.json`)**，支持自由勾选导出列、按「本次采集 / 全部历史 / 指定批次」过滤，还支持**一键复制 TSV 直接粘贴进 Excel**。
- **一键增量同步至工作台**
  - 在工作台「设置 → 插件连接」获取配对码后，可在插件中**一键连接本机工作台**。首次同步全量历史，后续自动增量同步新增与更新；工作台离线时自动暂存待发队列，恢复后自动补传。

---

### 2. 本地研究与创作工作台

位于 [`analysis/`](./analysis) 目录，采用 **React 19 + TypeScript + SQLite + 独立 Worker 进程**构建。

#### 📚 素材库管理
- 自动汇总插件增量同步的视频、达人、评论与批次信息，支持离线补传、多维度筛选、JSON 导入以及**本地视频直接上传**。
- 仅在发起转写或分析时按需获取媒体；若原视频链接过期，后端可自动向在线插件发起媒体地址刷新请求。

#### 📝 完整口播文案与校对
- 支持**本地 Whisper 模型**或**云端 ASR API** 一键提取带时间戳的完整口播文案。
- 提供**完整视频播放器与文案时间轴联动定位**，支持一键复制/导出、人工在线校正并保留多版本历史。

<!-- TODO: 替换为文案与视频联动界面截图 -->
<!-- ![口播文案与视频联动](./docs/images/transcript-workspace.png) -->

#### ⏱️ 黄金开头（Hook）深度拆解
- 聚焦决定完播率的黄金开头：默认分析前 **5 秒**，支持自由设定 **1–30 秒**窗口。
- 将开头视频切片、高密度关键帧、开头语音转写与视觉模型报告依据联动呈现，清晰还原「前几秒用什么画面/话术留住用户」。

<!-- TODO: 替换为开头分析截图 -->
<!-- ![黄金开头分析](./docs/images/hook-analysis.png) -->

#### 🎞️ 全片结构化拆解
- 自动提取或复用同媒体版本的口播文案，按 **45 秒时间窗**智能切分全片（最高支持 60 分钟视频），每窗精准抽取 4 个关键代表帧。
- 先分窗观察画面与台词，再全局归纳：**主题与内容类型、整体组织方式、分段结构作用、段间衔接手法、结尾方式与可借鉴结构**。
- 支持段落折叠浏览、点击时间戳定位视频、证据帧与依据联动，以及**失败窗口单独重试与成功窗口断点复用**。

<!-- TODO: 替换为全片结构分析截图 -->
<!-- ![全片结构分析](./docs/images/full-analysis.png) -->

#### 🤖 多视频 Agent 研究与分镜脚本创作
- **研究 Agent**：可自主查阅素材库已有资料、按需自动提交缺失的视频分析任务、横向对比多条爆款视频的结构差异与共性规律。
- **分镜脚本工作台**：确认创作要求与参考结构后自动生成分镜脚本；支持人工逐条编辑调整，以及**选中指定分镜进行局部 AI 改写**，不破坏其余段落。

<!-- TODO: 替换为 Agent 研究与脚本创作截图 -->
<!-- ![Agent研究与分镜脚本](./docs/images/research-and-script.png) -->

#### 🔑 灵活的模型与密钥管理
- 支持在工作台自由添加服务连接、模型配置与用途绑定（**视觉分析模型 / Agent 模型 / 云端 ASR**），可共享或分别配置 API Key。
- 适配 OpenAI 兼容 `Chat Completions` 及音频 `transcriptions` 接口；所有 Key 由本机后端**加密存储**，不暴露给前端或代码仓库。

---

## 🏗️ 系统架构

```mermaid
flowchart LR
  P["🧩 浏览器插件<br/>(MV3 旁路采集)"] -->|配对与增量同步| A["⚡ 本机 TypeScript API<br/>(HTTP / SSE)"]
  W["🖥️ React 工作台<br/>(127.0.0.1:4173)"] <-->|REST & SSE 实时推送| A
  A <--> D[("🗄️ SQLite<br/>(任务/素材/版本)")]
  J["⚙️ 任务 Worker"] <--> D
  G["🤖 Agent Worker"] <--> D
  J --> M["🎞️ FFmpeg & 常驻 Whisper ASR"]
  J --> V["👁️ 用户视觉模型"]
  G --> L["🧠 用户 Agent 模型"]
```

### 运行机制与分层设计

- **单体业务服务 + 独立处理进程**：任务队列、分析结果、SSE 事件和历史版本统一保存在本地 `SQLite`，音视频与抽帧保存在本地目录，**不依赖 Redis 或外部数据库**。页面关闭不会终止后台任务，只需保持本机服务运行即可。
- **清晰的分层与依赖注入**：前端操作与研究 Agent 复用同一套任务提交服务；启动层（`bootstrap/`）将存储、模型与媒体适配器注入执行器；SQL 语句集中在 `infrastructure/sqlite/` 分模块仓储，而提示词与报告校验规则（`modules/`）与模型 HTTP 传输层解耦。`server/index.ts` 及少量顶层导出保留用于旧启动方式与脚本兼容，新实现均按下列目录划分维护。

### 目录结构与模块说明

```text
.
├── analysis/                   # 本地研究与创作工作台
│   ├── web/                    # React 19 前端
│   │   ├── app/                # 路由、状态与页面装配
│   │   ├── features/           # 素材库、任务、分析、研究、脚本、文案与设置
│   │   └── shared/             # 共享 UI 组件、请求客户端与类型
│   ├── server/                 # TypeScript 后端与 Worker
│   │   ├── bootstrap/          # 服务装配与子进程管理
│   │   ├── transport/http/     # 请求解析、Range 播放与 HTTP 边界
│   │   ├── modules/            # 分析、研究、创作、同步等业务模块
│   │   ├── infrastructure/     # SQLite 仓储、模型、媒体与密钥适配
│   │   └── workers/            # 任务认领、续租、执行与停机
│   ├── contracts/              # 共享类型与能力接口契约
│   ├── python/                 # 常驻 faster-whisper 语音推理
│   ├── scripts/                # 启动、自检、架构与公开文件检查
│   └── tests/                  # 自动化测试与合成测试素材
├── extension/                  # 原生 JS MV3 采集插件
│   ├── ui/                     # 侧边栏面板与快捷弹窗
│   ├── lib/                    # 本地存储、导出与工作台同步
│   ├── background.js           # 后台调度与同步队列
│   ├── content.js              # 页面通信桥接
│   └── injected.js             # 页面主世界旁路截获
└── .github/workflows/          # 构建与核心测试 CI
```

---

## 🚀 快速开始

### 前置依赖

请确保本机已安装以下基础环境，并已将 `ffmpeg` 与 `ffprobe` 加入系统 `PATH`：
- **Node.js** `>= 24.0.0`
- **Python** `3.12`
- **FFmpeg & ffprobe**（可通过 `winget` / `brew` / `apt` 等系统包管理器安装）

> 本仓库不包含二进制可执行文件与 Whisper 模型权重。

### 1. 安装并启动工作台

```sh
cd analysis
npm ci
npm run setup:asr   # 创建本机 Python 虚拟环境并下载 faster-whisper-small（首次需联网）
npm run doctor      # 检查 Node / Python / FFmpeg / Whisper 环境是否就绪
npm run start       # 类型检查、构建并启动 API 与后台 Worker
```

启动成功后，浏览器访问 **`http://127.0.0.1:4173`** 即可进入工作台。

> **开发模式**：运行 `npm run dev` 启动热更新开发服务器（前端 `5173` 端口代理到 API `4173`）。注意：修改后台 Worker 或 Agent 进程代码后需重启服务。
> **自定义环境**：若已有 Python 或模型路径，可复制 `.env.example` 为 `.env`，配置 `WORKBENCH_PYTHON`、`ASR_MODEL_PATH`、`FFMPEG_PATH` 与 `FFPROBE_PATH`。

### 2. 加载并连接采集插件

1. 打开 Chrome 或 Edge，进入 `chrome://extensions/`（或 `edge://extensions/`），开启右上角 **开发者模式**。
2. 点击 **加载已解压的扩展程序**，选择本仓库中的 [`extension/`](./extension) 目录。
3. 打开工作台 **设置 → 插件连接**，点击复制本机地址与配对码。
4. 点击浏览器工具栏的「DY 采集助手」图标打开右侧面板，进入 **设置** 页填入配对码，点击 **一键连接本机工作台**（或保存并测试连接）。
5. 刷新抖音网页即可开始采集，数据将自动增量同步至工作台。

> **升级提示**：已有插件用户升级时请在原目录点击「重新加载」，避免卸载或更换目录导致扩展 ID 变化、丢失本地历史记录。

### 3. 配置 AI 模型

在工作台 **设置 → 模型配置** 中依次完成：
1. **添加服务连接**：填入 OpenAI 兼容服务商的 `Base URL` 与 `API Key`（本机后端加密保存）。
2. **添加模型与用途绑定**：分别为「视觉分析」「研究 Agent」「云端 ASR（可选）」绑定对应模型并点击测试连接。

> ⚠️ AI 请求会将分析所需的代表帧、文本或音频发送至您配置的模型服务商，并可能产生对应的 API 调用费用。当前**开头分析的转写**固定使用本地 Whisper 模型，**全文转写与全片分析**支持自由选择本地模型或云端 ASR API。

---

## 🧪 开发、自检与测试

```sh
cd analysis

npm run build               # TypeScript 类型检查 + 前端生产构建
npm run check:architecture  # 检查分层依赖边界与运行时循环依赖
npm run test:core           # 运行核心测试（SQLite/HTTP、插件同步、模型协议、窗口重试等，不调用付费 API）
npm test                    # 完整测试（需先就绪本地 Whisper 模型）
npm run check:public        # 审查公开文件清单，校验本地数据/密钥排除规则
```

---

## 📌 当前限制与说明

- **视觉输入边界**：视觉模型基于**离散代表帧 + 转写文本**进行分析，而非逐帧视频流或原始音频，因此暂不评价背景音乐、音色情绪或精确动态运镜节奏。
- **文本识别说明**：目前未接入独立画面 OCR 校对，ASR 与画面文字读取均可能存在误差；对产品效果类描述仅代表视频本身宣称，不构成事实验证。
- **媒体与时长限制**：全片分析按时间分窗，最长支持 **60 分钟**；**图集作品**暂不支持分析。抖音登录态、风控或媒体链接过期可能影响视频获取。
- **已知开发依赖**：当前 `npm audit` 会报告 Vite 开发依赖链中 `picomatch` 的上游问题（仅影响开发依赖，不影响本地运行），可执行 `npm audit` 核对实际结果。
- **数据备份**：默认数据目录位于 `analysis/data/`（可通过环境变量 `ANALYSIS_DATA_DIR` 覆盖）。备份或迁移时请先停止服务，完整备份整个数据目录（包含加密配置所需的密钥文件）。

---

## 📄 开源协议

本项目基于 [MIT License](./LICENSE) 开源。
