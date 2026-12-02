# 小绵羊微缩牧场（108.sheep）— 项目协作与开发规范

## 项目概览

- **技术栈**：Vite + TypeScript + Three.js（后续桌面版计划使用 Tauri）
- **核心文档**：
  - 设计总纲：`docs/game-design.md`
  - 开发路线与验收清单：`docs/dev-plan.md`
  - 派活记录：`docs/routing-log.md`

## 核心工程约束

- **视觉与交互底线**：暖米白画布背景 `#F7F4EC`，全屏无滚动条，平时保持 0 HUD；所有落位动作采用单次克制微过冲（4%–6%）的 Tactile Snap 弹簧，拒绝廉价多次果冻晃动。
- **省电要求**：监听 `visibilitychange` 切后台立即暂停渲染；预留 30fps 省电模式与像素比上限配置。
- **远程仓库**：`https://gitee.com/alia_oJO/sheep.git`
- **分支策略**：每个新阶段/步骤从 `main` 切出独立分支开发，验证通过后再合并回 `main`（外部 CLI 执行期间仍严禁自行切分支、提交或推送，由主会话统一管理分支与合并）。
- **最小验证命令**：每次改动完成后至少通过 `npx tsc --noEmit` 与 `npm run build`。

---

## 子代理和模型分流

本节补充全局分流规则，适用于 `108.sheep` 仓库：

### 派活记录与收活基线

- 派活记录统一写入 `docs/routing-log.md`（记录时间、步骤、执行者、模型、推理强度、结果与备注）。
- 外部 CLI 严禁执行 `git commit`、`git push` 或切分支；主会话收活时通过 `git status --short`、`git diff` 核对改动并亲自跑 `npx tsc --noEmit` 与 `npm run build`。
- 视觉与手感类步骤（Phase 1 各步）在构建通过后，由主会话启动本地预览并核对交互与画面表现。

### 本项目分档映射

| 档位 | 执行者与模型 | 适用任务 |
|---|---|---|
| 查找 | ① CodeBuddy `hy4flash-free` → ② ZCode `GLM-5.3-Flash` → ③ CodeBuddy `deepseek-v4.1-flash` | 跨目录只读检索、模块结构梳理 |
| 轻 | 同查找档 ①→②→③；均不对再派 Codex `gpt-6-luna`（`medium`） | Vite/TS/Three.js 工程样板、样式与配置、`spring.ts` 等纯数学工具、品种数据表、文档同步、机械修改 |
| 中 | 先试 CodeBuddy `hy4flash-free`（做不对再 fallback `deepseek-v4.1-flash` 或升 Codex `gpt-6.2-sol` `medium`） | `engine.ts`、`camera.ts`、`props.ts`、`dayNight.ts`、`woolBall.ts`、瞬时 HUD、存档/音效模块、一般功能与 bug 修复 |
| 重 | Codex `gpt-6.2-sol`（`high`） | `diorama.ts`（有机羽化地形 Shader）、`sheepMesh.ts`（特写级羊毛毡小羊建模与材质）、`pointer.ts`（手势解耦与 0.5s 蓄力拎起/滑剪）、复杂生态 AI、跨系统联调 |
| 特重 | Codex `gpt-6.2-astra`（`high`） | 仅在重档失败一次后，或大型跨系统重构前征得用户同意后再用 |
