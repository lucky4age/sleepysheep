# 派活记录（Routing Log）

| 日期 | 步骤 | 执行者 | 模型 | 推理强度 | 结果 | 备注 |
|---|---|---|---|---|---|---|
| 2026-12-02 | Step 1.1a | CodeBuddy | hy4flash-free | - | 通过 | 首次因 Windows `.cmd` 多行参数截断重派，改为 stdin 管道后一次通过；工程骨架与 `spring.ts` 质量优秀 |
| 2026-12-02 | Step 1.1b | CodeBuddy | hy4flash-free | - | 通过 | 中档首次试用 CodeBuddy；改为单行 ASCII 指令让其自读 UTF-8 说明后一次通过 `tsc` 与 `vite build`，主会话微调首帧尺寸初始化 |
| 2026-12-02 | Step 1.1c | CodeBuddy | hy4flash-free | - | 通过 | 镜头交互升级为左键旋转（俯仰 20°–68° 回弹）+ 中/右键按当前朝向跟手平移 + 滚轮缩放，一次通过 `tsc` 与 `vite build` |
| 2026-12-02 | Step 1.2a | Codex | gpt-6.2-sol | high | 通过 | 四叶有机羽化沙盘 + 钴蓝流动小溪 `src/world/diorama.ts`，CPU/GPU 高度误差 `< 1e-7`，羽化边缘与纸色零色差，一次通过 `tsc` |
| 2026-12-02 | Step 1.2b | CodeBuddy | hy4flash-free | - | 通过 | 软陶风樱花树/落樱/绿树/树篱/麦田/雏菊/浮云 `src/world/props.ts` 与 `src/main.ts` 接入（初版基础几何体，后续可再精修） |
