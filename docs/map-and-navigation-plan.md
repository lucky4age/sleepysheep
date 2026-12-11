# 小绵羊微缩牧场 — 真实几何 NavMesh 与数据驱动地图编辑方案

> 本文档为下一阶段「寻路根治 + 亲自编辑地图」的落地设计方案，供新会话直接读取并按阶段实施。
> 配套文档：[dev-plan.md](./dev-plan.md) · [ecology-design.md](./ecology-design.md) · [GEMINI.md](../GEMINI.md)

---

## 1. 背景与核心原则

- **坚持纯 Three.js 程序化路线**：不引入 Blender 外部建模管线，所有软陶/羊毛毡材质、草海、水体与有机羽化边缘均留在 Three.js 内完成。
- **拒绝双套数据分裂打架**：彻底告别「渲染用一套 3D Mesh、寻路另用代码手拼近似高度场 + 手算 `halfW/halfD/yaw` 静态碰撞框」的脆弱模式，全面转向**行业标准单一事实来源（Single Source of Truth）**。
- **采用业界成熟标准**：
  - 寻路层：`recast-navigation` + `@recast-navigation/three` 官方标准 **`threeToTileCache(staticMeshes)` + `Detour Crowd` + `Area Flags / QueryFilter`**；
  - 地图层：全球引擎通用的 **「Heightmap（高度图）+ Splatmap（地貌遮罩图）+ Objects JSON（地标配置）」** 数据驱动架构 + Three.js 官方 `TransformControls`。

---

## 2. 当前仓库状态基线（交接起点）

- **当前分支**：`feat/recast-detour-navigation`（尚未合并回 `main`，已通过 `npx tsc --noEmit` 与 `npm run build`）
- **已完成底座**：
  - 已安装 `recast-navigation` 与 `@recast-navigation/three`；
  - [src/core/pathfinding.ts](../src/core/pathfinding.ts) 已升级为 Recast TileCache + Detour Crowd + 3 套特质 `QueryFilter`（普通羊禁涉水 / 爱玩水低代价涉水 / 爱看风景偏爱小路与木桥）；
  - [src/entities/sheepAI.ts](../src/entities/sheepAI.ts) 已接入 Detour Crowd 权威驱动、Slot Reservation 目标槽位预约、非行走态 `teleport` 坐标同步与真实散养绵羊生理基准；
  - 调试台已具备「碰撞体积线框」「小羊行动路线」「NavMesh 网格」三合一 3D 可视化开关。
- **遗留待根治项**：当前 `pathfinding.ts` 仍用代码自拼地形三角网 + 桥面采样 + 手工桥护栏 `BoxObstacle`，尚未切换为 `threeToTileCache` 直读真实渲染 Mesh。

---

## 3. 阶段一：切到 `threeToTileCache` 直读真实场景 Mesh（在 `feat/recast-detour-navigation` 收口）

### 目标
实现寻路与视觉 100% **所见即所得**，彻底拔掉静态护栏/地形与 NavMesh 分裂穿帮的病根。

### 实施要点
1. **严格划分「静态环境 Mesh」与「动态障碍」**（遵守 `@recast-navigation/three` 官方最佳实践）：
   - **静态环境层（喂给 `threeToTileCache(staticMeshes, config)`）**：
     - 地形本体网格（`diorama.ts` 的地面 Mesh）；
     - 3 阶解锁后的真实小木桥木板 + 真实桥护栏 Mesh（`props.ts` 中 `bridgeGroup` 内可见的实体网格，给静态可走/阻挡 Mesh 统一打标 `userData.navStatic = true`）；
     - 其他不可移动的固定静态地景（如东北村口固定木指路牌/不可动天然边界）。
     - **关键**：进入静态 Mesh 的桥护栏不再重复加入动态 `TileCache` 障碍列表，彻底消除双份数据与角度符号错位；Recast 体素化会自动把真实护栏识别为不可跨越实体墙。
   - **动态可移动层（排除出 `staticMeshes`，走 `tileCache.addBoxObstacle / addCylinderObstacle`）**：
     - 玩家局内可摆放、搬家、收回或开关锁的物件：树、路灯、河石、风车、看板、推车、木篱笆段、上锁的小木门。
     - 每次增删/移动/开关锁门时差异化调用 `add/removeObstacle` + `tileCache.update(navMesh)`，毫秒级局部重切瓦片。
2. **保留 `TileCacheMeshProcess` 区域打标与特质 `QueryFilter`**：
   - 保持现有 3 套特质过滤器（`NORMAL` / `PLAYFUL` / `DREAMY`）与 `AREA_LAND / AREA_BRIDGE / AREA_WATER / AREA_PATH` 区域标签，继续支持普通羊禁涉水、爱玩水自由涉水、爱看风景偏爱小路与桥。
3. **验证与合并**：
   - 打开调试台「NavMesh 网格」+「小羊行动路线」，确认小木桥木板呈完整光滑青绿色通道、护栏处 100% 切死不可穿越、动态木篱笆/锁门实时挖洞正常；
   - `npx tsc --noEmit` 与 `npm run build` 通过后，将 `feat/recast-detour-navigation` 提交并合并回 `main`。

---

## 4. 阶段二：数据驱动地图架构与内置地图编辑器（新分支 `feat/data-driven-map-editor`）

### 目标
把第一章牧场从硬编码数学公式升级为**数据驱动地形**，并提供开发期内置可视化编辑器，支持亲自雕刻地形、绘制小溪/小路/轮廓、摆桥与地标，一键烘焙 NavMesh 并导出为正式地图资源。

### 4.1 标准地图数据格式（`src/world/maps/chapter1.json` 或配套纹理）
- **Heightmap（高度网格，如 `128×128` 浮点/16-bit 标量）**：决定缓坡、丘陵、河谷高度；
- **Splatmap（4 通道地貌遮罩，与 Heightmap 同分辨率）**：
  - `R`：岛屿有机轮廓权重（边缘羽化进暖米白 `#F7F4EC`）；
  - `G`：小溪河道与水深遮罩；
  - `B`：泥土小路遮罩；
  - `A`：自然树篱带 / 1·2·3 阶扩张区域归属；
- **Objects & Landmarks JSON**：
  - 小木桥起止锚点、桥宽与拱高；
  - 初始默认樱花树、绿树、路灯、雏菊、河石、心愿看板、园艺推车的坐标、朝向与 `seed`；
  - 1 / 2 / 3 阶扩张雾幕边界与镜头默认取景参数。
- **向下兼容**：首次启动时可由现有程序化公式自动采样烘焙出一份初始 `chapter1` 数据作为编辑起点，保证画面与现有版本零退化。

### 4.2 单一数据源串联全系统
所有子系统统一从 `MapData` 读取，不再各自重复算公式：
- `diorama.ts`：直接由 Heightmap + Splatmap 更新地形几何体顶点高度与地表 Shader 纹理；
- `props.ts`：草海密度、落樱/雏菊分布、水面 Mesh、小木桥自动随 `MapData` 重建；
- `ecologyField.ts`：水润度、丰茂度、岸边饮水点自动从 `MapData` 重算；
- `pathfinding.ts`：直接调用 `threeToTileCache(staticMeshes)` 从新生成的真实 3D 网格一键重烘焙 NavMesh。

### 4.3 开发期内置编辑器工具箱（平时 0 HUD，仅在调试台开关进入）
- **地形笔刷**：抬高 / 压低 / 平滑 / 整平（可调笔刷半径与强度，实时更新顶点法线）；
- **地貌画笔**：涂抹 / 擦除岛屿边界、小溪河道（可选联动自动下挖河床）、泥土小路、树篱与扩张阶次；
- **地标摆放（直接复用 Three.js 官方 `TransformControls`）**：点选小木桥或初始物件，直接拖拉移动/旋转，不手写自定义 Gizmo；
- **闭环工具栏**：
  - 「撤销 / 重做（Undo/Redo）」栈；
  - 「一键重烘焙 NavMesh」当场验收小羊走法；
  - 「导出地图文件（JSON / PNG）」与「导入本地地图文件」，导出的文件直接放入仓库即成为正式关卡；
  - 同时支持用 PS / Krita / Procreate 直接编辑导出的 Heightmap / Splatmap 图片后重新导入。

---

## 5. 新会话启动指引

新开会话时，可直接发送：
> 「请先阅读 `docs/map-and-navigation-plan.md` 和 `GEMINI.md`，我们先执行阶段一：在当前分支把 `pathfinding.ts` 切换为 `threeToTileCache` 直读真实场景 Mesh 并验证合并回 `main`。」

完成阶段一合并后，再切出 `feat/data-driven-map-editor` 分支按阶段二推进。
