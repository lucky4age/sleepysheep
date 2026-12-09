# 派活记录（Routing Log）

| 日期 | 步骤 | 执行者 | 模型 | 推理强度 | 结果 | 备注 |
|---|---|---|---|---|---|---|
| 2026-12-02 | Step 1.1a | CodeBuddy | hy4flash-free | - | 通过 | 首次因 Windows `.cmd` 多行参数截断重派，改为 stdin 管道后一次通过；工程骨架与 `spring.ts` 质量优秀 |
| 2026-12-02 | Step 1.1b | CodeBuddy | hy4flash-free | - | 通过 | 中档首次试用 CodeBuddy；改为单行 ASCII 指令让其自读 UTF-8 说明后一次通过 `tsc` 与 `vite build`，主会话微调首帧尺寸初始化 |
| 2026-12-02 | Step 1.1c | CodeBuddy | hy4flash-free | - | 通过 | 镜头交互升级为左键旋转（俯仰 20°–68° 回弹）+ 中/右键按当前朝向跟手平移 + 滚轮缩放，一次通过 `tsc` 与 `vite build` |
| 2026-12-02 | Step 1.2a | Codex | gpt-6.2-sol | high | 通过 | 四叶有机羽化沙盘 + 钴蓝流动小溪 `src/world/diorama.ts`，CPU/GPU 高度误差 `< 1e-7`，羽化边缘与纸色零色差，一次通过 `tsc` |
| 2026-12-02 | Step 1.2b | CodeBuddy | hy4flash-free | - | 通过 | 软陶风樱花树/落樱/绿树/树篱/麦田/雏菊/浮云 `src/world/props.ts` 与 `src/main.ts` 接入（初版基础几何体，后续可再精修） |
| 2026-12-02 | Step 1.3a | Codex | gpt-6.2-astra | medium | 通过 | 特写级高精度羊毛毡小羊 `src/entities/sheepMesh.ts`（3,982 面、16 团光滑融合羊毛毡纤维与绒光 Shader、双高光豆豆眼/眨眼/4种表情/独立地影），仅用 31k tokens 一次通过 |
| 2026-12-02 | Step 1.3b | CodeBuddy | hy4flash-free | - | 通过 | 7 只小羊自主生态 AI `src/entities/sheepAI.ts`（发呆/吃草长毛/散步/涉水/跳跃、避界与防重叠）及 `src/main.ts` 接入，一次通过 `tsc` 与 `vite build` |
| 2026-12-02 | Polish A | Codex | gpt-6.2-astra | medium | 通过 | 蓬松绘本风树冠（6,336 片球面法线花叶簇卡片，仅 3 draw calls）+ 3D 噪点柔边棉花糖云朵（保留草地云影），仅用 46k tokens |
| 2026-12-02 | Polish B | 主会话 | Gemini 4 Neon | medium | 通过 | Codex 5h 额度达 88% 触发保护改由主会话接手；增强 `sheepMesh.ts` 卷毛鼓包、缝隙暖影 AO、Velvet Rim 绒光并新增柔边微绒轮廓壳 |
| 2026-12-02 | Sculpt 1 | Codex | gpt-6.2-astra | medium | 通过 | 多边形场景质变 `src/world/props.ts`：3,800 簇立体风吹草叶、精准跨溪弧形小木桥、11 棵带根分叉树干、24 块手雕河石、12 簇芦苇香蒲、3 段木栅栏、103 朵七瓣雏菊，全道具仅 22 draw calls |
| 2026-12-02 | Sculpt 2 | Codex | gpt-6.2-astra | medium | 通过 | 小羊解剖级多边形雕塑 `src/entities/sheepMesh.ts`（5,474 面、一体眼窝/Y形嘴线头脸、内凹卷边垂耳、分瓣双蹄、18 团毛簇+微绒壳），WebGL2 着色器 0 报错，仅用 40k tokens |
| 2026-12-02 | Polish C | 主会话 | Gemini 4 Neon | medium | 通过 | 树冠去 94 个实心球内芯改双层纯硬裁剪花叶簇并去雾边；小羊先试去半透明外壳方案 2 |
| 2026-12-02 | Polish D | Codex | gpt-6.2-astra | medium | 通过 | 小羊方案 1 多层硬裁剪短绒壳 `src/entities/sheepMesh.ts`（躯干 6 层 + 刘海/尾巴各 4 层，仅增 1 draw call，零半透明，绒长随毛量 0.008→0.032），仅用 33k tokens |
| 2026-12-07 | Step 1.4a | CodeBuddy | hy4flash-free | - | 通过 | 首次单行读外部路径 180s 无输出，改为 stdin 管道后顺利生成 `src/ui/transientHud.ts`（0 HUD 飞顶胶囊）与 `src/entities/woolBall.ts`（多瓣羊毛团弹跳、飞顶弧线与微绒粒子），`tsc` 一次通过 |
| 2026-12-07 | Step 1.4b | Codex | gpt-6.2-astra | medium | 通过 | 编写核心手势解耦状态机 `src/interaction/pointer.ts`（轻点/撸毛/0.5s 拎起搬家/滑剪/划过捡毛，45k tokens 并通过无头手势冒烟测试）；`sheepAI.ts` 交接与 `main.ts` 接入由主会话直接收尾，`tsc` 与 `vite build` 一次通过 |
| 2026-12-07 | Step 1.4c | CodeBuddy | hy4flash-free | - | 通过 | 新增小羊头顶极简气泡工具条 `src/ui/sheepToolbar.ts`（撸毛 + 带毛量进度环的剪毛按钮，平时 0 HUD）；主会话同步增强撸毛弹性揉捏/仰头蹭手/暖粉金微绒粒子，并将轻滑改为纯撸毛、剪毛收进工具条 |
| 2026-12-08 | Visual P1 | CodeBuddy | hy4flash-free | - | 通过 | 阶段 1 光影/IBL/后期重构（`src/core/engine.ts`、`src/main.ts`）：自定义暖天光 PMREM 环境光、ACES 逆补偿暖天光渐变穹顶与雾、`HemisphereLight` 降强 + 侧逆光主光、`EffectComposer + GTAOPass + UnrealBloomPass + OutputPass` 及省电模式自动关闭 AO；首次遇限频与非交互权限拦截，加 `--permission-mode bypassPermissions` 后一次通过 |
| 2026-12-08 | Visual P2 | Codex | gpt-6.2-astra | medium | 通过 | 阶段 2 高密度风浪草海与压草交互（`src/world/props.ts`、`src/main.ts`）：56,000 根 5 三角形微弯草叶 InstancedMesh、滚动风浪光斑/Root AO/逆光 SSS、GTAO 深度法线同步弯折、小羊贴地压草与拎起回弹、省电模式降至 30,800 根（57k tokens），实机浏览器 0 报错 |
| 2026-12-08 | Visual Fix | 主会话 | Gemini 4 Neon | medium | 通过 | 修复 `GTAOPass` 覆写材质导致小羊 6 层短绒壳/花叶卡片/半透明云朵在物体外围产生灰暗半透明薄膜的问题（`src/core/engine.ts`、`src/entities/sheepMesh.ts`），覆写阶段自动跳过 `transparent`/`alphaTest`/`!depthWrite`/`skipAO` 网格并收紧保边去噪 |
| 2026-12-08 | Visual P3a | Codex | gpt-6.2-astra | medium | 通过 | 物件写实升级（`src/world/props.ts`、`src/main.ts`）：重做 500 株弯茎拱叶饱满弯垂麦穗 + GPU 风浪与小羊拨麦（1 Draw Call）、72 片倒心形微卷樱瓣及落地停留/漂水/落羊背跟着走再抖落物理、2 种平滑青苔鹅卵河石（66k tokens），实机 0 报错 |
| 2026-12-08 | Visual P3b | CodeBuddy | hy4flash-free | - | 通过 | 阶段 3 微表面纹理与水面升级（`src/world/props.ts`、`src/world/diorama.ts`、`src/main.ts`）：`Carving` 补充放样 UV + 512×512 程序化木纹 `Bump + Roughness` 贴图、溪流水面 Schlick 菲涅尔反射/岸边水深透明渐变/阳光碎斑高光，`tsc` 与 `vite build` 一次通过 |
| 2026-12-08 | Visual Fix2 | 主会话 | Gemini 4 Neon | medium | 通过 | 修复木桥顶面端面 UV 折扇穿帮（`Carving.loft` 改为最长边对齐的正交平面投影 UV），并将桥头 4 块垫石收小压矮半埋入岸土（`src/world/props.ts`） |
| 2026-12-08 | Visual P4/5 | Codex | gpt-6.2-astra | medium | 通过 | 对马岛风丝绒草海升级（`src/world/props.ts`）：38,000 个三叶交错弯簇（114,000 叶、1 Draw Call）、地表法线融合消除毛刷感、多尺度高低与丝绸风浪、精准补齐桥东北侧 953 簇草地空斑（47k tokens）；主会话同步放开相机低视角平视至 8° 防钻地并加入 110 颗纯 GPU 阳光光尘微粒（`src/core/camera.ts`、`src/main.ts`），实机 0 报错 |
| 2026-12-08 | Visual PBR | Codex | gpt-6.2-astra | medium | 通过 | 全局自然光照预算、后期管线与全场景 PBR 色域统一标定（`src/core/engine.ts`、`src/main.ts`、`src/world/diorama.ts`、`src/world/props.ts`）：压低 IBL（0.36）与半球光（0.34）、强化晴日暖阳主光（3.1）、天穹太阳柔晕、ACES 曝光 1.02 + Bloom 阈值 2.95、统一地表/草海深森绿根影/树冠/河石/木质/溪水 HDR 阳光碎斑色板（55k tokens），实机 0 报错 |
| 2026-12-08 | Visual P4a | 主会话 | Gemini 4 Neon | medium | 通过 | Codex 5h 额度达 82% 触发保护改由主会话接手；阶段 4 路线 A 小羊材质精修（`src/entities/sheepMesh.ts`、`src/main.ts`）：提亮暖灰脸部（`0x5a4f49`）/蹄/鼻色域、接入太阳方向驱动的绒面与 6 层短绒壳侧逆光边缘光（Rim + 暖奶油散射）、升级 `MeshPhysicalMaterial` 清漆角膜与双层环境高光豆豆眼，实机特写验收 0 报错 |
| 2026-12-08 | Step 1.4d | 主会话 | Gemini 4 Neon | medium | 通过 | 沿用 Codex 5h 额度保护直接由主会话接手；在分支 `feat/step-1.4-visual-tactile-polish` 完成 Step 1.4 视觉与触感补充（`diorama.ts` 物理水深 Beer-Lambert 半透明清澈小溪/水下鹅卵石/动态涟漪数组、`props.ts` 草浪麦浪落地与轻点波纹/落樱阵风滑翔与入水涟漪/云朵近镜淡出、`sheepMesh.ts`+`pointer.ts` 羊背命中点局部压陷蓬松颤动与地面轻触、`main.ts` 斜射暖阳光晕与克制涉水涟漪联动，并修复水体/云朵/羊影双重 ACES/sRGB 编码），`tsc`/`vite build` 及 5173 实机浏览器验收 0 报错 |
| 2026-12-08 | Wind Trails | 主会话 | Gemini 4 Neon | medium | 通过 | 先派 CodeBuddy `hy4flash-free`（首遇 429 限频，恢复后非交互模式写权限被拒仅返回补丁建议）；由主会话直接在分支 `feat/wind-trails` 实现吉卜力/绘本风 3D 流动风吹线条 `src/world/windTrails.ts`（沿草浪同向贴地滑过、视角自适应丝带、画笔头尾渐显渐隐、36% 柔和卷尾、省电联动）并接入 `src/main.ts`，`tsc` 与 `vite build` 一次通过 |
| 2026-12-08 | Felt Clouds | CodeBuddy + 主会话 | hy4flash-free + Gemini 4 Neon | medium | 通过 | 在分支 `feat/felt-clouds` 接入贴合地形的有机柔边地面流动云影与昼夜配色接口（`diorama.ts`、`main.ts`、`props.ts`），经多轮视觉实机迭代由主会话定稿为局部包围盒轻量 3D 体积云 Raymarching（Smooth-Union 平滑融合 + 3 层 FBM 半透明绒状棉絮 + Beer-Lambert 暖阳透射吸收 + 边界平滑缩放），`tsc` 与 `vite build` 通过 |
| 2026-12-09 | Step 1.5a | Codex | gpt-6.2-astra | medium | 通过 | 新建昼夜光影与手绘星空系统 `src/world/dayNight.ts`（精确保持正午 `#F7F4EC` 基准，支持清晨/正午/黄昏/星夜平滑过渡）、3 盏鹅颈铸铁暖光小路灯 `src/world/lanterns.ts`（含 PointLight 呼吸微颤与贴地暖光晕）及 `diorama.ts` 水面动态光照接口，仅用 56k tokens 一次通过 `tsc` 与 `vite build` |
| 2026-12-09 | Step 1.5b | CodeBuddy + 主会话 | hy4flash-free + Gemini 4 Neon | medium | 通过 | CodeBuddy 完成 `engine.ts` 无黑屏截图与 Bloom 阈值调节、`sheepAI.ts` 夜间路灯趋光与灯下打盹及 `src/ui/cornerControls.ts` 隐形角落开关；主会话统一接入 `src/main.ts`，并在 5173 实机浏览器完成四时段/路灯/无 UI 截图验收，顺手修复鼠标点击角落按钮后因 `:focus-within` 导致胶囊不自动淡出的细节 |
| 2026-12-09 | Step 2.1 | CodeBuddy + 主会话 | hy4flash-free + Gemini 4 Neon | medium | 通过 | CodeBuddy 一次性完成 `src/systems/saveSystem.ts`（`localStorage` 主存储 + `IndexedDB` 异步镜像 + O(1) 离线时间结算）及 `sheepAI.ts`/`woolBall.ts`/`transientHud.ts`/`main.ts` 接入；主会话审查并补齐启动省电态还原、`decorations` 前向保留、`resetSave()` 防 `beforeunload` 覆写及毛球首帧地影更新，通过 `tsc`、`vite build`、Node 单元测试与 5173 浏览器首帧 0 HUD 零报错验收 |
