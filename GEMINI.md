# 小绵羊微缩牧场（108.sheep）— 项目协作与开发规范

## 项目概览

- **技术栈**：Vite + TypeScript + Three.js（后续桌面版计划使用 Tauri）
- **核心文档**：
  - 设计总纲：`docs/game-design.md`
  - 生态轻经营核心设计：`docs/ecology-design.md`
  - 开发路线与验收清单：`docs/dev-plan.md`
  - 派活记录：`docs/routing-log.md`

## 核心工程约束

- **视觉与交互底线**：暖米白画布背景 `#F7F4EC`，全屏无滚动条，平时保持 0 HUD；所有落位动作采用单次克制微过冲（4%–6%）的 Tactile Snap 弹簧，拒绝廉价多次果冻晃动。
- **统一 3D 交互指示规范**：所有物件摆放、搬家、转向、拉墙篱笆与耕地划块的 3D 空间指示器，一律复用 `src/interaction/gizmo.ts` 的「方案 B：4 枚立体圆角弯月软陶括弧 + 中心小定位豆 + 立体转向箭标」视觉语言（嫩绿合法 / 珊瑚红非法 / 暖金回收与转向）。
- **省电要求**：监听 `visibilitychange` 切后台立即暂停渲染；预留 30fps 省电模式与像素比上限配置。
- **GTAO 渲染与 `skipAO` 铁律**：严禁对大面积不透明前景物体（尤其是带风弯/顶点位移的草海、麦穗、农作物）简单打 `userData.skipAO = true`，否则 GTAO 深度通道会直接采样其背后的物体并把暗色接触阴影“透印”到前景，造成半透明穿帮；凡带顶点位移的不透明网格，必须参照 `props.ts` 草海/麦穗做法，为 `MeshNormalMaterial` 覆写通道同步注入同款顶点变形；仅真正的半透明特效（云、水、光晕、风线、细小飘瓣、UI/Gizmo、隐藏碰撞盒）允许使用 `skipAO = true`。
- **远程仓库**：`https://gitee.com/alia_oJO/sheep.git`
- **分支策略**：每个新阶段/步骤从 `main` 切出独立分支开发，验证通过后再合并回 `main`（外部 CLI 执行期间仍严禁自行切分支、提交或推送，由主会话统一管理分支与合并）。
- **本地预览服务（固定单实例）**：本项目开发预览固定使用 `http://localhost:5173/`。需要预览前先检查本机 `5173` 端口是否已在运行本项目 Vite 服务——若已在运行则直接复用，**禁止**重复启动新端口（5174 等）；仅在未运行时再以 `--port 5173 --host localhost --strictPort` 启动唯一实例。
- **最小验证命令**：每次改动完成后至少通过 `npx tsc --noEmit` 与 `npm run build`。

---

## 子代理和模型分流

本节补充全局分流规则，适用于 `108.sheep` 仓库：

### 派活记录与收活基线

- 派活记录统一写入 `docs/routing-log.md`（记录时间、步骤、执行者、模型、推理强度、结果与备注）。
- 外部 CLI 严禁执行 `git commit`、`git push` 或切分支；主会话收活时通过 `git status --short`、`git diff` 核对改动并亲自跑 `npx tsc --noEmit` 与 `npm run build`。
- 视觉与手感类步骤（Phase 1 各步）在构建通过后，由主会话启动本地预览并核对交互与画面表现。

### 核心原则：设计与编码分离

- **尽量不让 Astra / 主会话（Gemini 4 Neon Medium）写常规代码**：美术设计、视觉方案、着色器/建模技术选型与复杂架构拆解由 **Codex `gpt-6.2-astra (medium)`** 或主会话负责；凡是能抽离出清晰、可执行实现方案的纯开发任务，一律交给 **CodeBuddy** 编写。
- **例外**：当某项任务（如复杂自定义 GLSL Shader、精密程序化 3D 拓扑建模）把方案写细反而比直接写代码更耗额度或更易失真时，直接由 `gpt-6.2-astra (medium)` 编写代码。

### 本项目分档映射

| 档位 | 执行者与模型 | 适用任务与兜底策略 |
|---|---|---|
| 查找 / 轻 / 中 | ① CodeBuddy `hy4flash-free` → ② ZCode `GLM-5.3-Flash`（**仅周末使用**）→ ③ CodeBuddy `deepseek-v4.1-flash` | 只读检索、样板/样式/工具、常规模块（`engine.ts`、`camera.ts`、`props.ts`、`sheepAI.ts`、HUD、存档、音效等）及所有已拆清方案的纯开发任务。**三步均不行时直接告知用户并中断任务，不擅自升档。** |
| 重 / 美术与核心视觉 | Codex `gpt-6.2-astra`（`medium`） | 美术与视觉方案设计、复杂自定义 Shader（`diorama.ts`）、特写级程序化 3D 建模（`sheepMesh.ts`）、高难度手势与跨系统核心逻辑（`pointer.ts`）。**Codex 额度用完后，直接换主会话（Gemini 4 Neon Medium）接手。** |
