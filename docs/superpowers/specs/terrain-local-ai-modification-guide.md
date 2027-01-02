# 本地 AI 修改指令手册（terrain-analysis-system 演示优化）

> 用法：每个阶段一段提示词，整段复制给本地 AI（如 Cursor / Claude Code / 通义灵码等能改本地仓库的工具），在本地仓库根目录执行。一次只做一个阶段，本地看效果、跑测试，满意再提交，然后做下一阶段。
> 通用纪律（每段提示词已内含）：先建分支、只改本阶段范围、改完跑 `cd client && npm test && npm run build`、汇报改了哪些文件和关键数值、不要自动合并到 main。

## 阶段状态总览（2027-01-02 更新；详细设计与原因见 `docs/superpowers/plans/2026-12-29-terrain-demo-polish-plan.md`）

| 阶段 | 内容 | 状态 |
|---|---|---|
| — | **立即项：轮换 DeepSeek key + 阶段 1 改前基线复测（`git worktree b9cfbbc`）** | ✅ 已完成（2026-12-30；基线见 `docs/screenshots/demo-polish/metrics/stage1-baseline.json`，旧 key 残留已删） |
| 0 | 基线（侧边栏精简） | ✅ 已合并（`b9cfbbc`） |
| 1 | 坡度尺度修正 `aSlopeDeg` | ✅ 已合并（`75bfa1e`） |
| 2 | 卫星贴图对齐（地面正方形选区+UV 子窗口） | ✅ 已合并（`9af2950`） |
| 3 | 地形光滑与加载（SRTM 48×48 / 双三次 / Uint32） | ✅ 已合并（`eb293b7`） |
| 4 | FS 标定收尾（厚度耦合 k / >55° 基岩掩膜 / FS<1 占比） | ✅ 已合并（`fabd18a` → `760b467`；归档 `docs/screenshots/fs-calibration/`） |
| 10 | 大模型接入（**已落地：腾讯云 TokenHub 混元 `hy4-flash` 主 + DeepSeek 兜底**） | ✅ 已合并（`70ffd60` → `760b467`；server 单测 20/20，实测 `provider=hunyuan`） |
| 5A | 坡体点选 + AB 剖面 + 代表坡角（只读，合并原 A′/D） | ✅ 已合并（`fc112ec` → `caf9006`；含 FS 曲线量程、坡面 β 联动、读数口径与答辩素材） |
| 5B | 局部坡体形变（拖坡角→该山体真变形，含 LLM 指令联动；验收修订：滑杆按原始 β 自适应量程 ±15°、形变下限 min(orig,2°)） | ✅ 已合并 main（`feat/patch-deform` → `4283ef1`；单测 53/53，实测归档 `docs/screenshots/patch-deform/`） |
| 5C | 雨粒子落到坡面（原 B，读当前 mesh 高度；统一全局雨层顶面） | ✅ 已合并并推送（`2b910d8` → merge `e735356`；单测 64/64，实测归档 `docs/screenshots/rain-on-slope/`） |
| 6 | 三维植被小树（新增，用户想法②；仅选中 A—B 圆域内显示，单球/双球重叠两类树冠，形变后重贴地） | ✅ 已合并 main：`47d8af5`（提交 `353ff09`；单测 72/72，实测归档 `docs/screenshots/veg-instancing/`；未推送远端） |
| 7 | 失稳后 FS 曲线冻结（原阶段 6 顺延） | 🟡 已实现待验收（`fix/fs-freeze-after-failure`；单测 75/75，实测归档 `docs/screenshots/fs-freeze-after-failure/`） |
| 12 | 对比模式：两组方案 FS 双曲线 + 失稳时刻差 | ⬜ 待办（`feat/compare-mode`），**必须在阶段 7 之后** |
| 8 | 三维视口相机边界 | ✅ 已合并（`e8ba135`） |
| 9 | 左侧功能栏浮动可拖动（新增，用户想法③；只改布局不改配色） | ⬜ 最后做（`feat/floating-panels`） |
| 11 | 安全收尾：`/api/proxy/ai` IP 限流 + 仅本地 CORS | ⬜ 答辩前（`chore/proxy-security`；key 轮换已在立即项完成） |
| 13 | 模型说明/公式出处面板（公式+可核查出处+教学约定+边界声明） | ⬜ 答辩前（`feat/model-notes-panel`） |
| — | 小地图标记裂图修复 / 等高线数值闪烁修复 | ✅ 已合并（`bb69bdc` / `5604ca1`） |

> **执行顺序**（与计划书第 9/11.6 节一致）：立即项 → 阶段 4 验收提交 → **10** → 5A → 5B → 5C → 6 → 7 → **12** → 9 → **11 + 13**。
> 每阶段完成后除截图外，还要把量化指标 JSON 归档到 `docs/screenshots/<阶段名>/metrics/`（规范见计划书第 10 节：JSON 顶层含 `phase/gitCommit/date/params/nodeVersion/browserVersion/offlineOrFallback/demSource`）。

## 第 0 步：立即项与基线提交

**立即（用户本人，5 分钟，不等任何阶段）**：

1. **轮换 DeepSeek key**：**git 历史里曾有 key 被提交进 `js/config.js`**（`537a53c 修复api泄露` 之前的版本）；公开 GitHub 仓库的旧提交任何人可检出，删文件不等于清历史。本机根目录 `.env` 是当前生效 key；未入库的 `js/config.local.js` 是已无代码引用的旧 key。做法：DeepSeek 控制台删除旧 key → 新建一把填入根目录 `.env` 的 `DEEPSEEK_API_KEY` → 删除 `js/config.local.js`。README 当前已是占位符，无 key。
2. **复测阶段 1 改前基线**：`git worktree add ../tas-baseline b9cfbbc` 检出阶段 1 之前版本，装依赖后跑同一套三地测量脚本，把「改前 FS<1 占比」写入 `docs/screenshots/demo-polish/metrics/stage1-baseline.json`（不要凭记忆填）。

**基线提交**：侧边栏精简的 6 个未提交文件（`client/index.html`、`css/style.css`、`js/main.js`、`js/demoPanel.js`、`js/rainSystem.js`、`js/render3d.js`）已作为 `b9cfbbc` 提交，无需重复；`server/.env` 与 `js/config.local.js` 不入库。

---

## 阶段 1（最先做）：坡度尺度修正 —— 解决初始全红

**背景数值**：选区实际覆盖约 11.13 km（南北 0.1°），地形平面只有 2400 单位、高程用真实米数，水平被压缩 4.64 倍。shader 只用 `uExaggeration=1.5` 校正垂直夸张，真实 10° 坡被算成约 39°，所以 FS 初始全红。

**复制给本地 AI 的提示词：**

```
在仓库 terrain-analysis-system 中修复三维地形 FS 上色的坡度尺度错误，只做这一件事。

背景：选区实际覆盖约 11.13km（halfDeg=(meshSize/2400)*0.05 度，默认南北 0.1°），
但地形平面边长只有 meshSize=2400 单位，顶点高度是真实高程米数乘 exaggeration。
shader 目前只用 uExaggeration 校正垂直夸张，没校正水平方向 11130/2400≈4.64 倍的压缩，
导致真实 10° 坡被算成约 39°，FS 初始全红。

要求：
1. 先 git checkout -b fix/slope-scale，不要直接改 main。
2. 方案：在 client/js/terrainWorker.js 生成几何体时，用高度函数中心差分 +
   地面实际间距（选区边长米数 / gridSize）计算每顶点真实坡角（度），
   作为新顶点属性 aSlopeDeg 输出；client/js/terrainEngine.js 的主线程回退
   buildTerrainGeometrySync 同步实现，保持一致。
   选区边长米数需要从调用方传入 worker（注意 meshSize 变化时选区边长按
   halfDeg 公式同步变化：边长米数 = 2*(meshSize/2400)*0.05*111320）。
3. client/js/shaders.js 中 FS 计算改用 aSlopeDeg 作为坡角 β，
   不再从视觉法线反推；光照仍用原法线。uExaggeration 若不再被 FS 使用可保留但注明。
4. client/js/main.js 创建 BufferGeometry 时挂上 aSlopeDeg 属性；
   地形重建、材质切换后属性不丢失。
5. 加单元测试：构造线性倾斜的合成高程网格（已知真实坡度 10°/20°/30°），
   断言算出的坡角误差 < 0.5°。测试放 client/test/，并入 npm test。
6. 不要改 slopeModel.js 的面板模型和剧情数值，不要改着色阈值。
7. 改完运行 cd client && npm test && npm run build，汇报：
   改动文件清单、合成坡面测试结果、泰山/华山/富士山三地初始 FS<1 面积占比
   （按顶点统计，不要按屏幕像素）的改前/改后对比。
```

**本地验收**：打开系统切 FS 风险图模式，富士山/华山初始不应再整屏红，绿黄为主、最陡处橙红；播放默认剧情，红色随饱和度扩大，面板 17h 跌破 1 与 3D 变红时序一致。

---

## 阶段 2：卫星贴图贴合 —— 解决「湖贴在山坡上」

**背景数值**：富士山被强制 zoom=12，天地图静态图覆盖 31.9 km，选区只有 11.1 km，远处湖泊被压缩 2.9 倍落进山体；选区东西 9.07 km vs 南北 11.13 km，正方形网格把东西向拉宽 1.23 倍。

**复制给本地 AI 的提示词：**

```
在仓库 terrain-analysis-system 中修复卫星贴图与地形的贴合，只做这一件事。

背景：client/js/main.js 的 loadSatelliteTexture 把天地图静态图（1024×1024）
整图 0-1 UV 贴满地形。富士山被 isOverseas 强制 zoom=12，静态图实际覆盖约
31.9km，而选区只有约 11.1km，远处湖泊被压缩进山体（湖贴在山坡上）；
国内默认 zoom=14 覆盖 7.9km 小于选区，边缘被拉伸；
选区经纬度半宽都是 0.05°，地面上是 11.1×9.1km 矩形，与正方形网格各向异性。

要求：
1. 先 git checkout -b fix/satellite-alignment。
2. 选区改地面正方形：halfLonDeg = halfLatDeg / cos(centerLat)，
   三处同步：server/src/services/demService.js、client/js/terrainEngine.js
   的 Open-Meteo 回退、client/js/map2d.js 选框。demCache 的 key 加版本号，
   避免旧形状缓存串扰。
3. zoom 由选区边长反推：z = floor(log2(156543*cos(lat)*1024/L))，
   L 为选区边长米数，floor 保证覆盖>=选区；国内封顶 18，国外先实测
   天地图高 zoom 是否空白再定上限，不要写死 12。
4. UV 子窗口映射：把选区四角经纬度转 Web Mercator 世界像素（z 级），
   与静态图左上角像素求差得到 uvMin/uvMax，经新 uniforms
   uSatUvOffset/uSatUvScale 传给 client/js/shaders.js，
   卫星采样改为 texture2D(uSatelliteTex, vUv*uSatUvScale+uSatUvOffset)。
   注意 v 方向与 flipY 的关系。
5. UV 方向必须验证：富士山北侧河口湖应出现在锥体北侧而不是南侧，
   东西向同理。用不对称地标确认没有镜像。
6. 天地图返回空白/占位图时（检测图像方差或文件大小异常）走现有降级，
   切回纯 FS 图，不要贴白图。
7. 改完运行 cd client && npm test && npm run build，汇报改动文件、
   富士山/泰山两地贴图地标（山顶、湖心）对齐情况。
```

**本地验收**：富士山卫星叠加模式下湖面不再出现在山体上、方位正确；泰山对齐正确、边缘无拉伸条纹。注意富士山 z12 裁剪后有效像素约 356×356，对齐但偏糊属预期；想更清晰再做瓦片拼接（复用 `/api/tiles/:z/:x/:y` 拼 1024² 离屏 canvas）或 Esri World Imagery 代理，注意使用条款与署名。

---

## 阶段 3：地形光滑 + 加载优化

**背景**：高程只有 10×10 控制点（每格 1.24 km）+ 双线性插值折痕 + 35 m 高频噪声；gridSize=256 时 Uint16 索引溢出。

**复制给本地 AI 的提示词：**

```
在仓库 terrain-analysis-system 中提升三维地形光滑度与加载速度，只做这一件事，
改动逐项进行、每项单独汇报效果，不要一次全改完。

背景：client/js/terrainEngine.js 中 elevationGridSize=10，interpolateHeight
为双线性插值，10×10 控制点跨 11km 产生方向性折痕；worker 与主线程回退还叠加
fbm(u*15,v*15)*35m 高频噪声；法线为面法线累加；gridSize=256 时顶点数
257²=66049 超过 Uint16 索引上限，索引溢出。

要求（按顺序，每步可独立回退）：
1. 先 git checkout -b feat/terrain-smooth。
2. 先评估 DEM 采样从 10×10 提高到 20×20/30×30 的可行性：
   Open-Meteo 单请求点数上限与延迟、后端 demService 采样成本。
   能提则提（elevationGridSize 改为可配置，默认新值），汇报延迟变化；
   不能提则说明原因，保持 10×10。
3. interpolateHeight 双线性改 Catmull-Rom 双三次，带过冲钳制
   （结果钳在邻域 4 个控制点高程 min/max 内）；
   client/js/terrainWorker.js 与 buildTerrainGeometrySync 同步。
4. fbm 噪声幅度 35m 降到约 12m 并按高度自适应，频率 15 降到 9。
5. 法线改高度函数中心差分解析计算（与阶段1的 aSlopeDeg 同源）。
6. 索引按顶点数选 Uint16Array/Uint32Array，修 gridSize=256；
   注意 Three 0.128/WebGL1 的 OES_element_index_uint 支持，
   若目标浏览器不支持则把 gridSize 上限降为 192 并在界面注明。
7. 加载：DEM 与卫星图请求并行发起（Promise.all）；
   快速切换地点时用递增请求序号丢弃过期结果，防旧请求覆盖新地形；
   几何参数滑杆加 120ms 防抖；前端 DEM 响应内存缓存
   （key 含 lat/lon/size/resolution）。
8. 不要做 Taubin/Laplacian 平滑（先看前几步效果再决定），
   不要改 slopeModel.js。
9. 改完运行 cd client && npm test && npm run build，汇报：
   每步改动文件、泰山/富士山截图对比说明、地形重建耗时改前/改后、
   gridSize=256 是否正常。
```

**本地验收**：128 档无 10 宫格折痕、无锯齿轮廓；256 档可正常生成；重复生成同一地点明显更快；山顶高程不被平滑改变超过约 1%。

---

## 阶段 4：FS 标定收尾（阶段 1 做完、看过效果再决定做不做）— 🟡 已实现，待验收提交（`feat/fs-calibration`）

> 2026-12-30 状态：代码已完成（新增 `js/fsField.js`、`test/fsField.test.mjs`，改 `shaders.js / main.js / demoPanel.js / index.html / package.json`；`npm test` 39/39 通过、构建通过；三档 k 量化数据在 `C:\Users\qi\Desktop\65sgq\s4-experiment-results.json` 与 `s4-bedrock-check.json`）。**尚未 git commit**，验收后再提交并归档到 `docs/screenshots/fs-calibration/`。

阶段 1 修完尺度后，先看三地初始态：如果已是绿黄为主、仅最陡处橙红，本阶段可跳过或只做掩膜。不要为了调绿堆参数。

**复制给本地 AI 的提示词（按需）：**

```
在仓库 terrain-analysis-system 中做 FS 上色的标定收尾，只做这一件事。
前提：坡度尺度已按地面真实间距修正（aSlopeDeg）。

要求：
1. 先 git checkout -b feat/fs-calibration。
2. 坡度-土层厚度耦合：在 client/js/shaders.js 中对像素有效 γz 乘厚度系数
   f = clamp(1 - k*(β - β_ref), 0.4, 1.25)，β 为 aSlopeDeg，
   β_ref 取当前场景标定坡角（残积土32°/黄土38°/缓坡24°，经 uniform 传入，
   不要用面板当前坡角），k 先取 0.01，u 与 γz 同步缩放。
   k 做成可调 uniform，方便本地试 0/0.01/0.02 三档对比。
3. 可选掩膜：坡角 > 55° 的像素标为基岩/非土质边坡灰色，不参与 FS 上色，
   图例同步说明。
4. 不要改着色阈值（1.0 失稳线的物理含义不变），不要改 slopeModel.js
   面板数值与单元测试断言。
5. 界面加一句语义说明：面板 FS 为代表坡面读数，3D 为逐像素分布；
   显示本区 FS<1 面积占比（按顶点统计）并随播放更新。
6. 改完运行 cd client && npm test && npm run build，汇报三地初始
   FS<1 面积占比在 k=0/0.01/0.02 三档下的对比。
```

---

## 阶段 5A：坡体点选 + AB 剖面 + 代表坡角（只读联动；合并原 A′ 与 D）

> 对应计划书第 8.1 节。先做只读联动，验证剖面采样、坡角拟合、点选交互都正确，再做 5B 的形变。

**复制给本地 AI 的提示词：**

```
在仓库 terrain-analysis-system 中实现「三维坡体点选 + AB 剖面 + 代表坡角联动」，只做这一件事（只读联动，不做地形形变）。
先 git checkout -b feat/patch-profile；前提：阶段 4（feat/fs-calibration）已验收提交并合入 main。

背景：侧边栏「滑坡机理演示」的坡角滑块 S.beta 与三维地形完全无关联（纯手拖，换地区也不变）；
demoPanel.js::drawSection 画的是理想化直线坡，不是所选地形的真实剖面；
render3d.js::onCanvasClick 已有 Raycaster，但只更新 measureHeight。

要求：
1. 新增纯函数模块 client/js/patchProfile.js（不依赖 DOM/THREE，可单测）：
   - sampleProfile(heights, gridSize, size, centerUV, dirUV, halfLen, N)：沿方向采样 N=64 个点，
     水平距离按选区地面边长（spans.x/spans.z 米）换算成米，输出真实高程（不乘 exaggeration）；
   - fitSlopeDeg(profile)：线性回归拟合坡角（度）；
   - mountainP70(slopeDegArr, heights)：高程高于中位数的顶点坡角 P70（同时返回 P90 最陡参考）；
   - aspectFromGradient(dhdx, dhdz)：坡向 8 方位（N/NE/...）。
   单元测试 client/test/patchProfile.test.mjs 并入 npm test：合成斜面的 fitSlopeDeg 误差 <1°；
   P70 对已知分布正确；sampleProfile 端点等于对应网格真实高程。
2. 点击选点：扩展 render3d.js::onCanvasClick，命中 terrainMesh 时记录 activePatch（由交点 x/z 反算 u,v），
   在三维中画：半径 R=0.15*size（默认，面板可调 5%~30%）的圆环 + 沿最陡下降方向 ±R 的 A—B 线
   + 两端 A/B 文字 Sprite（depthTest:false，仿等高线标注）；保留原测高读数。暴露 window.clearPatchSelection()。
3. 剖面图：demoPanel.js::drawSection 有选中坡体时改画真实 A—B 剖面折线（横轴水平距离 m、纵轴真实高程 m，
   坐标自适应），叠加拟合坡面直线（显示 β=xx°）、红色虚线滑动面、蓝色饱和水位线（S.m）、A/B 端点；
   无选中时退回原示意图并注明「示意图：点击三维地形选择坡体」。
4. 坡角联动：选中后 S.beta = fitSlopeDeg(profile)（钳到滑杆 20~45°）；用户手动拖滑杆后标「手动」，
   同一坡体内不再覆盖；无选中时换地形自动取 mountainP70；换地形/换选区清除选中态。
   不要改阶段 4 的 uBetaRef（仍为场景标定坡角 32/38/24），不要改 slopeModel.js 数值与断言。
5. 面板显示：选中信息行「该点坡度 xx° · 坡向 xx · 高程 xx m · 拟合坡角 xx°」+ 半径滑杆 + 「清除选中」按钮。
6. 改完运行 cd client && npm test && npm run build，汇报：改动文件、测试结果、
   泰山/华山/富士山三地各点选山坡与平原点的 {elev, slopeDeg, aspect, fitBeta, p70, p90} 数值、
   显示坡度与 aSlopeDeg 插值误差、选中前后剖面截图（存 docs/screenshots/patch-profile/ 或 C:\Users\qi\Desktop\65sgq\）。
```

---

## 阶段 5B：局部坡体形变（拖坡角滑块 → 被选中的那块山体真变陡/变缓）

> 对应计划书第 8.2 节。这是对「拖坡角三维没变化」的正面解决；必须先有 5A 的选中态与剖面采样。

**复制给本地 AI 的提示词：**

```
在仓库 terrain-analysis-system 中实现「局部坡体形变：拖动面板坡角滑块，让被选中的山体真实变陡/变缓」，只做这一件事。
先 git checkout -b feat/patch-deform（基于已含 5A 的 main），不改 main。

背景：5A 已能点选坡体、显示真实 AB 剖面并把该坡拟合坡角填入面板，但拖 demoBeta 滑块只改 2D 读数，
三维 mesh 不动。本阶段让 S.beta 驱动选中坡体（圆形区域）的网格高度、aSlopeDeg 与法线变化。

要求：
1. 基线快照：地形生成完成时保存 window.terrainBaseline = { positions: Float32Array 副本,
   slopeDeg: Float32Array 副本, minH, maxH }，随地形重建刷新；不修改 fetchedElevationGrid。
2. 新增纯函数模块 client/js/slopePatch.js：
   deformPatch({ baselinePositions, baselineSlopeDeg, gridSize, size, spans, exaggeration,
                 centerUV, radiusMeters, origBetaDeg, targetBetaDeg, maxDeltaDeg=15 }) ->
   { positions, slopeDeg, changedVertices, maxDeltaH, volumeDeltaM3, fitBetaAfter }
   - 局部坐标：圆心为原点，坡向单位向量 t（梯度下降方向），顶点沿坡向投影 s，权重 w(d)=1-smoothstep(0,1,d/R)；
   - 高度调整 Δh = w(d)*(tan(target)-tan(orig))*s（真实米，乘 exaggeration 写入 position.y）；
   - target 夹在 [orig-15, orig+15] 且 [12,60]；|Δh| 超过 0.25*(maxH-minH) 整块钳制；
   - 圆边 w=0 无缝衔接、圆外顶点零改动；圆内重算 slopeDeg（中心差分+地面间距，与 terrainField 同公式）与法线；
   - fitBetaAfter 用 5A 的 fitSlopeDeg 对变形后剖面重拟合；
   - 单测 client/test/slopePatch.test.mjs：target==orig 时 positions 与基线逐字节相等；圆外顶点位移=0；
     合成斜面从 30° 调到 40° 后 fitBetaAfter 误差 <2°；钳制边界不越界。
3. 联动：demoBeta 滑块 input（50ms 防抖）→ deformPatch → 写回 geometry.attributes.position /
   aSlopeDeg / normal，needsUpdate=true，computeBoundingSphere()；重新调用 applyDemoUniforms 与
   updateFsStatsReadout；重画 AB 剖面与 FS 曲线。切换选区/网格精度/夸张系数/重建地形时丢弃变形、
   重置 S.beta、清空选中态。
4. 恢复：面板加「恢复原始地形」按钮，把 baseline 写回并还原 S.beta；点选新山体时先还原旧坡体。
   状态行显示「已选坡体：中心(经,纬) · 半径 xx m · 原始 β xx° → 当前 β xx°」，
   并注明「局部坡体形变为教学演示，非实测地形」。侧壁若明显露缝，可调用 buildTerrainSidesAndBottom 重建侧壁。
4b. 卫星贴图与显示模式（准确性口径）：卫星纹理 UV 挂在网格 vUv 上，形变只改顶点 y，贴图不会整体错位，
    而是在形变圆域内沿坡向被纵向拉伸（坡越陡纹理拉得越长）。因此进入形变（首次拖动坡角产生非零形变）时
    自动切换到 riskMap（FS 风险图）显示，并记住用户进入前的贴图模式；点「恢复原始地形」或形变回到原始值时
    切回原模式（默认仍为 satelliteFs，不要改阶段 2 的默认设置）。截图留档须注明「形变演示，riskMap 模式」。
4c. 大模型指令联动：window.applyDemoCommand(cmd)（demoPanel.js）收到 beta 变化且当前存在选中坡体时，
    同步触发对应坡体的形变（与拖滑杆同一条链路、同样钳制 20~45° 与 ±15°）；无选中坡体时只改面板读数不形变。
5. 不要改 shaders.js 的 FS 公式与 1.0 阈值，不要改 slopeModel.js。
6. 改完运行 cd client && npm test && npm run build，汇报：改动文件、单测结果、
   三地 × 目标坡角(orig-10/orig/orig+10) 的 {origBeta, targetBeta, fitBetaAfter, changedVertices,
   fsFailRatioBefore, fsFailRatioAfter} 表格、圆外顶点最大位移（应为 0）、形变时显示模式切换
   （satelliteFs→riskMap→恢复后切回）实测、有/无选中坡体下 AI 指令「把这块坡变陡 5 度」的表现、
   改前/改后截图（存 docs/screenshots/patch-deform/metrics/ 与 png）。
```

---

## 阶段 5C：雨粒子落到坡面（原手册阶段 5 之 B，保留）

> **状态（2027-01-02）**：✅ 已验收、合并并推送 `main`（提交 `2b910d8`，合并提交 `e735356`）。
> 对应计划书第 8.3 节；与 5B 共用高度查询。

**复制给本地 AI 的提示词：**

```
在仓库 terrain-analysis-system 中让演示降雨粒子真正落到所选地形坡面上，只改这一件事。
先 git checkout -b feat/rain-on-slope（基于最新 main）。

背景：client/js/rainSystem.js 的粒子在包围盒 (±halfSize, 50~heightRange, ±halfSize) 均匀随机撒点，
不认地表；demoPanel.js 已有 setIntensity / setOpacity 联动。

要求：
1. 地形生成后保存可查询的高度网格（按网格顶点 y/exaggeration 或 baseline 高度数组，按 (u,v) 双线性查询，
   不要把逐粒子插值放到每帧）。**高度查询必须读当前 terrainMesh 的实时顶点高度，不要读 baseline 快照**：
   5B 局部形变后坡面高度已变，粒子仍须贴在变形后的坡面上（在形变结束时刷新查询缓存）。
2. rainSystem.js：粒子初始化与着地重生时 y = 地表高 + 余量，x/z 限定在地形范围内（u,v∈[0,1]）；
   下落着地即重生在坡面；粒子数/速度随 S.rainRate 分档（0/8/25/60 肉眼可分）。
3. 不改 shaders.js 与 slopeModel.js；保留现有 window.rainSystemInstance 接口。
4. 改完运行 cd client && npm test && npm run build，汇报：改动文件、
   随机抽 100 个粒子 y≥对应地表高的比例（应 100%）、雨强 0/8/25/60 四档粒子数与截图
   （存 docs/screenshots/rain-on-slope/）。
```

**暂缓项**：TWI 沟谷汇水（等 DEM 分辨率提高后再做，否则沟谷是插值造的）；坡向蒸发耦合（系数任意、答辩不好解释，不建议做）；2D 地图选区边框随 FS 变色（有余力再加）。

---

## 阶段 6：三维植被小树（新增，用户想法②：用三维小树体现植被疏密度）

> **状态（2027-01-02，含验收修订）**：🟡 已实现待验收（分支 `feat/veg-instancing`，未 commit）。新增 `client/js/vegetation3d.js` + `client/test/vegetation3d.test.mjs`（8 条圆域测试），改 `main.js / demoPanel.js / package.json`。**验收修订**：植被不铺满全地形，**仅显示在用户选中的 A—B 圆形坡体内**（未选中 0 棵）；树冠拆为**单球形树冠**与**两个球形重叠树冠**两类交替（两个 InstancedMesh）。单测 **72/72**、`npm run build` 通过；真实 Terrarium DEM（泰山 5000 m，`gridSize=128`）实测：未选中 → 0 棵、mesh 不可见；选中 (0.5,0.5)、半径 15%（圆心 (0,0)、`radiusWorld=750`、`fitBetaRaw≈3.94°`）圆内上限 **38 棵**，veg 0/30/60/100 → **0/11/23/38** 棵（单球/双球 0+0 / 6+5 / 12+11 / 19+19），最远树距/圆半径 = 0/0.8964/0.9425/0.9463（全部在圆内），全部可见树贴地最大误差 **≤0.000086** 世界单位（Float32 矩阵精度），树点最大坡度 29.72°/29.94°/30.67°（<50°），draw call **23→25（树贡献 0/+2）**，`setVegetation3D` 切换 ≤0.0008 ms；硬件 GPU（D3D11）30% 圆（上限 150 棵）四档 0/45/90/150 棵帧率 **164.2–165.5 fps**（四档基本持平）；两 mesh `raycast` 禁用，默认射线会命中 2 实例而业务命中 0，真实鼠标点击 (1210,741) 成功改选新坡体（新圆内 38 棵）；5B 形变（25% 圆 104 棵）后 **102/104 棵** 移位（|Δy|>2，maxDy 506.77），贴地最大误差 **0.000154**、x/z 漂移 **0**、站点不重抽（rebuildCount 298→298），恢复原地形 `maxDiffToBeforeY=0`；4000 m 选区重建后无选中 0 棵、再选 15% 圆 veg=30 → 11 棵（6+5）贴地正常。归档见 `docs/screenshots/veg-instancing/README.md`。
> 对应计划书第 8.4 节。放在 5C 之后做（与 5C 共用高度贴地采样）。

**复制给本地 AI 的提示词（2027-01-02 验收修订版，已执行）：**

```
在仓库 terrain-analysis-system 中修改三维植被小树（阶段 6，分支 feat/veg-instancing，基于最新 main），只做下面两处修订，不改 main：
背景：初版已在全地形铺 150 棵锥形树，现按验收意见修订。

要求：
1. 植被不铺满全地形：仅当用户选中了 A—B 剖面坡体（getPatchSelection().active 且 patch.radiusPct>0）时，
   仅在以选中点 (u,v) 为圆心、半径 = patchRadius% * meshSize（与 A—B 圆环高亮同口径）的圆形范围内显示树；
   未选中/清空选区时不显示任何树（mesh.visible=false，不产生 draw call）。
   选点（selectPatchAtUV）、改半径（patchRadius 滑杆）、清选（clearPatchSelection）后都要重新采样站点；
   换地形/重建时按当前选区重新生成。站点用圆盘低差异序列（Halton + 抖动，半径 R*0.96*sqrt(a)），
   跳过出地形边界和坡度 aSlopeDeg>50° 的点。圆内棵数上限随半径平方缩放：
   clamp(round(150*(r/0.30)^2), min(4,150), 150)（30%→150、25%→104、15%→38、10%→17、5%→4），
   实际棵数 = round(maxCount * veg/100)。
2. 树冠改为两类交替显示：偶数站点=单球形树冠，奇数站点=两个球形重叠树冠；用两个 InstancedMesh
   （各容量 75）分别渲染，材质/顶点色/非索引逐面法线沿用初版；树干不变。
   raycast 仍需禁用，frustumCulled=false。
3. 保留 5B 形变联动：形变/恢复时若圆域未变，只重写实例矩阵 y（不重抽站点、不重建矩阵 x/z）；
   圆域变化时才重建站点。
4. 同步更新 client/test/vegetation3d.test.mjs（覆盖圆内站点、半径-棵数上限、两类树形分配、写矩阵）、
   实测脚本 docs/screenshots/veg-instancing/verify-6.mjs（未选中 0 棵、选中 15% 圆四档、两类树近景、
   5B 形变/恢复、4000m 重建、硬件 GPU fps）并重跑，汇报量化对比与截图，归档到 docs/screenshots/veg-instancing/。
```

**本地验收**：未选坡体时三维地形无树；点选 A—B 坡体后，拖「植被覆盖」滑块 0→30→60→100，树只在 A—B 圆内线性增多（15% 圆 0/11/23/38 棵），两类球形树冠肉眼可辨、全部贴地、不卡顿；点地形测高/选坡体不被树挡住；改圆半径/改选点/重建地形后树随新圆重新分布；5B 局部形变/恢复后树同步贴合新地表且留在圆内。

---

## 阶段 7：失稳后曲线冻结（FS 跌破 1 后不再继续变化）【原阶段 6 顺延】

> **状态（2027-01-02）**：🟡 已实现待验收（分支 `fix/fs-freeze-after-failure`，基于 `main` `47d8af5`，未 commit）。改 `client/js/slopeModel.js`（首次 `fs<1` 记录 `failT` 与快照 `{m,u,fs}`，此后 `series` 点 `fs/m/u` 冻结并带 `failed:true`；判定条件、0.1h 步长、公式与 `SCENARIOS` 未变）、`client/js/demoPanel.js`（失稳段红色水平虚线 + 失稳点红点/竖虚线 + 文字「已失稳 17.0h」；读数区 `0.999`/`已失稳`/「已于 17.0 小时失稳（曲线已冻结）」；播放到 failT 自动停在 failT、清雨粒子、按钮「▶ 重新播放」，再点播放从 0 重播；`getDemoState` 增 `tNow/fsAtFail`）。单测 **75/75**（原有 6 条未改全过 + 新增 3 条冻结/小雨回升/failT 首越断言）、`npm run build` 通过。实测（泰山 Terrarium DEM，无头 Chrome，`consoleErrors=0`）：默认 25mm/h 剧情 `failT=17.0h`（与改前一致）、`fsAtFail=0.9994`（m=0.7335、u=18.112），失稳后 551/721 点 `failed=true` 且 `max|Δfs|=max|Δm|=max|Δu|=0`（24/48/72h FS 全 0.9994，不再回升）；面板自动停在 17h（FS 大数字 0.999、已失稳、▶ 重新播放、雨粒子停），再点播放从 0 重播（2s 时 t=2h 播放中）；8mm/h 小雨 `failT=null`，24→48→72h FS 1.1599→1.1699→1.1794（回升 +0.0195，教学点保留）。**口径注意**：旧版「最低 FS 0.88 @24h、72h 回升到 0.93」是失稳后继续推饱和度的产物；按本阶段「首次 fs<1 即定格」规则，新最低 FS = 失稳时刻值 0.9994（0.88 不再出现）。归档见 `docs/screenshots/fs-freeze-after-failure/README.md` 与 `metrics/s7-results.json`。
> 对应计划书第 10 节指标表阶段 7 行与 11.6 排期表。

**背景**：`client/js/slopeModel.js` 的 `simulateSlope` 在 `failT`（首次 FS<1）之后仍继续迭代饱和度 m：雨停或开排水后 m 下降，FS 会重新回升，界面上表现为 FS 曲线在失稳后继续上升/波动。但物理上 FS<1 意味着边坡已经失稳滑动，此后的降雨—入渗—强度链条对「这个已经滑掉的坡」不再适用；教学演示里失稳后曲线应定格在失稳时刻的数值（水平线 + 失稳标记），不应出现失稳后回升。注意保留原有教学点：**未失稳**（全程 FS≥1）的边坡雨停后 FS 仍缓慢恢复，这一条不受本阶段影响。

**复制给本地 AI 的提示词：**

```
在仓库 terrain-analysis-system 中修复 FS 曲线失稳后继续变化的问题，只做这一件事。
先 git checkout -b fix/fs-freeze-after-failure，不改 main。

背景：client/js/slopeModel.js 的 simulateSlope 在 failT 之后仍继续更新饱和度 m，
雨停/排水使 m 下降后 FS 会重新回升，面板 FS 曲线在失稳后继续上升；
物理上 FS<1 已失稳滑动，曲线应定格在失稳时刻数值。

要求：
1. slopeModel.js：模拟到首次 fs < 1（failT）时记录该时刻 fs/m/u，
   此后所有时间步的 series 点保持冻结值（fs、m、u 都不变），
   并给 series 点（或返回值）加 failed 标记；不要改变 failT 判定条件
   fs < 1 与 0.1h 步长，不要改任何场景参数（SCENARIOS）。
2. 面板（client/js/demoPanel.js）：
   - FS 曲线在 failT 之后画成水平线，并在失稳点加标记与文字「已失稳」；
   - FS 大数字/demoStatus/demoVerdict 在 tNow ≥ failT 后定格为失稳读数；
   - 播放到 failT 时自动停在 failT（不继续播到 72h），重置回到 0；
   - 面板雨强/时长/植被等参数改动后重新从 0 模拟，行为与之前一致。
3. 未失稳（failT === null）的场景保持原有行为：雨停后 m 缓慢消退、FS 缓慢回升
   （教学点「雨后滑坡/雨停不立刻恢复」仍在）。
4. 单元测试（client/test/slopeModel.test.mjs）：
   - 原有 6 条剧情数值断言保持不变并全部通过；
   - 新增：默认残积土剧情 25mm/h×24h 在 failT 之后所有 series 点的 fs 都严格
     等于 failT 时刻的值（不回升、不变动）；failT ≈ 17h、最低 FS ≈ 0.88 仍成立；
   - 新增：8mm/h 小雨（不失稳）在 24h 雨停后 72h 时 fs 高于 24h 时的 fs（恢复仍生效）。
5. 不要改着色阈值、aSlopeDeg 计算和 3D 上色逻辑；不改 slopeModel 的公式本身。
6. 改完运行 cd client && npm test && npm run build，汇报：
   改动文件、默认剧情失稳后曲线是否水平、失稳前谱系（1.29→17.0h→0.88）
   是否仍一致、失稳后 FS 回升消失的测试结果。
```

**本地验收**：默认剧情播放到 17h 跌破 1 后自动停住，曲线前半段照常下滑、失稳点起为水平线并标「已失稳」，重置后从头播放；切到 8mm/h 小雨不失稳场景，雨停后 FS 仍缓慢回升；`npm test` 全过。

---

## 阶段 8：三维视口相机边界 —— 解决滚轮无限后退导致地形消失（2026-12-30 追加）— ✅ 已完成并合并（`e8ba135`）

**背景**：`client/js/render3d.js` 创建 `OrbitControls` 未设 `minDistance/maxDistance`（默认 0 / Infinity），滚轮向外可无限拉远；同时 `PerspectiveCamera` 的 `far` 固定 10000，而默认选区改为 5000 后初始机位距目标已有约 7157，稍一后退就越过远裁剪面被裁掉。实测向外滚 60 次视距 7157→155344、地形只占视口 4.2% 且画布全黑。

**复制给本地 AI 的提示词：**

```
在仓库 terrain-analysis-system 中修复三维地形界面鼠标滚轮无限后退导致地形逐渐消失的问题，只做这一件事。
先 git checkout -b fix/camera-zoom-limits，不改 main。

背景：client/js/render3d.js 的 OrbitControls 未设置 minDistance/maxDistance（Three r128 默认 0/Infinity），
滚轮向外可无限拉远；PerspectiveCamera far 固定 10000，默认 meshSize=5000 时初始视距约 7157，
稍一后退就越过远裁剪面被整块裁掉。

要求：
1. 不要写死单个距离值：按选区边长 size 与地形高差动态计算（新建纯函数模块 client/js/cameraBounds.js，
   不依赖 DOM/THREE，便于单测）：
   - maxDistance = 3.2 * size（此时地形仍占视口高度约 37.7%）；
   - minDistance = 0.05 * size；
   - far = maxDistance + boundingRadius*1.15 + 0.1*size，boundingRadius 为目标点到地形底面角点
     （baseHeight=min(-150, minH-250)）与最高点的包围球半径，保证退到最远四角也不被裁；
   - near = max(0.5, 0.001*size)；
   - 平移 target 夹在 x/z∈±0.5*size、y∈[底面高, 最高顶点]。
2. render3d.js：initThree 后按当前 meshSize 初始化一次；新增 window.updateViewportBounds(size, minH, maxH)
   设置 controls 的 min/maxDistance、camera.near/far 并 updateProjectionMatrix，越界机位夹回；
   animate 每帧夹紧平移 target 并同步平移相机。
3. main.js：每次地形生成设置默认机位后调用 window.updateViewportBounds(size, minHeight*exaggeration, maxHeight*exaggeration)。
4. 不改 OrbitControls 源码与 zoomSpeed；不改着色、DEM、动画逻辑。
5. 单测 client/test/cameraBounds.test.mjs（并入 npm test）：maxDistance 有限且线性随 size；最远时地形占视口 >30%；
   far > maxDistance + boundingRadius 且 5000 选区下超过旧值 10000；平移限制范围正确。
6. 改完运行 cd client && npm test && npm run build，汇报改动文件、测试结果、
   无头 Chrome 实测向外滚 60/120 次后的视距、地形投影占视口比例、角点是否全在视锥内，以及改前/改后截图。
```

**本地验收**：连续向外滚轮，地形最多缩小到约 37% 视口高度即停住、始终完整可见；向内滚有近距边界；右键拖动不会把地形拖丢；切换选区范围/夸张系数重新生成后边界自动生效。

---

## 阶段 9：左侧功能栏浮动可拖动（新增，用户想法③；最后做）

> 对应计划书第 8.5 节。**排最后做**：它重构 `#sidebar` 的 DOM 层级与 CSS，若早做，5A/5B/阶段 6/12 的侧栏控件都要跟着重排。**只改布局与交互，不改现有深色配色与控件样式**（测绘风配色改版已否决删除，v3.1 §3.3 确认）。

**复制给本地 AI 的提示词：**

```
在仓库 terrain-analysis-system 中把左侧功能栏拆成浮动于三维视口上层、可拖动、可折叠、可记忆位置的面板，
只改布局与交互，不改任何业务逻辑。先 git checkout -b feat/floating-panels（基于最新 main），不改 main。

背景：client/index.html 的 #appContainer 是 flex 布局，#sidebar 固定 380px 宽、左侧挤压三维视口；
内部 4 个区块（选址与地形 / 滑坡机理演示 / AI 模拟助手 / 视图细节设置）用 toggleMenu() 折叠，
还有 #sidebarResizer 拖宽条；#measurementPanel 已是右下绝对定位。

要求：
1. index.html：保留 #sidebar id，但改为铺满视口的透明容器（position:fixed; inset:0; pointer-events:none;
   background:none; overflow:visible）；4 个 .collapsible-menu 加 class="floating-panel" 与
   data-panel="site|demo|ai|view"，每个面板头部统一为 .panel-header（标题 + 折叠按钮 + 拖拽手柄）；
   移除 #sidebarResizer；页面加「重置面板布局」小按钮。
2. 默认布局（面板宽约 340~360px，max-height 超出视口时内部滚动）：
   site 左上 (16,16)；demo 左侧 site 下方；ai 右上 (right:16, top:16)；view 右上 ai 下方（默认折叠）；
   measurementPanel 保持右下。面板 pointer-events:auto，背景保持现有半透明深色与边框。
3. 新增 client/js/panelLayout.js：纯函数 clampPanelPosition(x,y,w,h,vw,vh)（至少保留标题栏
   60×28px 在视口内）、serializeLayout/deserializeLayout（schema {v:1, panels:{site:{x,y,collapsed},...}}），
   并写单测 client/test/panelLayout.test.mjs 并入 npm test。事件：.panel-header pointerdown 用
   setPointerCapture 拖动、pointermove 更新位置、pointerup 写入 localStorage；折叠状态也写 localStorage；
   双击标题栏复位该面板；「重置布局」清 localStorage 回默认；点击某面板时抬升其 z-index 到最上层。
4. 兼容：toggleMenu 保留并同步 collapsed 状态；Leaflet 小地图所在面板首帧定位后调
   window.mapInstance?.invalidateSize()（map2d.js 暴露 mapInstance）；窄屏 @media (max-width:900px)
   回退为底部抽屉/固定底栏，不做自由拖动；demoSection/demoChart 逻辑像素不变，靠 CSS 缩放。
5. 不要改 shaders.js、slopeModel.js、三级地形生成与 FS 统计逻辑；不改任何元素 id。
6. 改完运行 cd client && npm test && npm run build，汇报：改动文件、单测结果、
   4 个面板拖动与折叠/刷新恢复/重置布局实测结果、三维视口宽度占比改前/改后、截图
   （默认布局 vs 拖开后，存 docs/screenshots/floating-panels/）。
```

**本地验收**：4 个面板可自由拖动/折叠/展开；刷新后位置与折叠状态保留；重置布局回默认；拖动面板时相机不转、小地图正常显示；三维视口铺满全屏；窄窗口不遮挡、可滚动。

---

## 阶段 10：免费大模型接入（智谱 GLM 主 + DeepSeek 兜底 + 本地规则最后兜底）— 执行序 2（紧随阶段 4）

> 对应计划书第 11.1 节。**2026-12-30 已按腾讯云 TokenHub 混元落地**（`HUNYUAN_API_KEY` / `HUNYUAN_BASE_URL=https://tokenhub.tencentmaas.com/v1` / `HUNYUAN_MODEL=hy4-flash`，DeepSeek 兜底；`server/src/services/llmService.js` 顺序调用 + 超时 + 400 去 `response_format` 重试，`server/test/llmService.test.mjs` 9 条，实测 `provider=hunyuan`）。以下提示词保留为参考，其中“智谱 GLM”按“TokenHub 混元”替换即可；验收后再建分支提交。

**背景（已核实）**：`server/src/routes/proxy.js` 是 DeepSeek 单供应商直连 `https://api.deepseek.com/chat/completions`（`model:'deepseek-chat'`、`response_format:{type:'json_object'}`、systemPrompts 含 `geo/eco/command/explain`，仅 `router.post('/ai')`）；`server/src/config/index.js` 读 `process.env.DEEPSEEK_API_KEY / TDT_TK / PORT` 并用 `dotenv.config({path: root/.env})`。前端解析失败时已有本地规则兜底（`client/js/commandParser.js`）。

**复制给本地 AI 的提示词：**

```
在仓库 terrain-analysis-system 中为 AI 代理接口增加免费大模型主供应商与自动降级，只做这一件事（只改 server 与 .env，不动 3D 与前端 DOM）。
先 git checkout -b feat/llm-provider-fallback（基于最新 main），不改 main。

背景：server/src/routes/proxy.js 目前只调 DeepSeek（https://api.deepseek.com/chat/completions，model deepseek-chat，
response_format:{type:'json_object'}），配置来自 server/src/config/index.js（读 DEEPSEEK_API_KEY / TDT_TK / PORT，
dotenv 加载根目录 .env）。需要：智谱 GLM 免费模型为主 → DeepSeek 兜底 → 前端本地规则最后兜底。

要求：
1. server/src/config/index.js 增加 ZHIPU_API_KEY（可为空）、ZHIPU_MODEL（默认按智谱控制台实际免费模型名，如 glm-4.7-flash，
   实现前先在 README/注释里写明该 model 名以控制台为准）、ZHIPU_TIMEOUT_MS（默认 12000）。
   在 .env.example（若存在）与 README 写占位符，禁止写真实 key。
2. server/src/routes/proxy.js 抽出 chatWithFallback(messages, opts)：
   a) 若配置了 ZHIPU_API_KEY：调用智谱 OpenAI 兼容接口（base https://open.bigmodel.cn/api/paas/v4/chat/completions），
      带 response_format JSON（先确认所选免费模型支持 JSON 模式；不支持则退化为提示词约束 + 宽松 JSON 解析）；
   b) 智谱超时/网络错误/401/429/5xx/欠费/返回非 JSON → 记录原因并自动切 DeepSeek（保留现有逻辑与 key）；
   c) DeepSeek 也失败 → 返回 HTTP 200 带 { fallback: true, provider: 'none', error: '...' }（或按现有前端约定），
      让前端走现有本地规则解析，不要 500 卡死界面；
   d) 日志输出 provider（zhipu/deepseek/local），不打印任何 key 与用户全文。
3. 不要把“provider=zhipu 且计费为 0”写死在代码里糊弄；要真实调用并在返回中透传 provider 字段。
4. 单测（server 现有测试器优先，没有则用 node:test 放 server/test/ 或 server/src/routes/proxy.test.mjs）：
   mock 全局 fetch：智谱成功只调一次；智谱 500/超时后调 DeepSeek 成功；都失败返回 fallback 标记；无 ZHIPU_API_KEY 直接走 DeepSeek。
5. 不要改 systemPrompts 的语义、不要改 /api/tiles 与 DEM 逻辑、不要在前端内嵌任何 key。
6. 改完运行 cd server && npm test（如有）与 cd client && npm test && npm run build，汇报：
   改动文件、单测结果、三条代表性答辩指令（选地区/改参数/问原理）的日志 provider 与耗时、故意改错智谱 key 后自动切 DeepSeek 的日志、
   断网时前端走本地规则的实测结果。
```

**本地验收**：正常提问日志 `provider=zhipu`，智谱控制台当天计费为 0；把 `ZHIPU_API_KEY` 改错后仍能回答（日志 `provider=deepseek`）；断网后仍能通过本地规则改参数。

**论文数据（可选）**：固定 50 条自然语言指令标注集（指令文本 + 期望字段），统计字段级解析准确率 GLM vs DeepSeek，写入 `docs/screenshots/llm-provider/metrics/`。

---

## 阶段 11：安全收尾（IP 限流 + 仅本地 CORS）— 答辩前（执行序 10）

> 对应计划书第 11.2 节。**key 轮换已在“立即项”完成，本阶段不重复**（已核实：`537a53c 修复api泄露` 之前的 git 历史里曾有 key 提交在 `js/config.js`；本机 `.env` 为当前生效 key；`js/config.local.js` 为无引用旧 key，均已列入立即项清理。

**复制给本地 AI 的提示词：**

```
在仓库 terrain-analysis-system 中为 AI 代理接口收紧访问面，只做这一件事。
先 git checkout -b chore/proxy-security（基于最新 main），不改 main。

背景：server/src/routes/proxy.js 的 /api/proxy/ai 无鉴权、无限流、CORS 未收紧；本系统只用于本机答辩演示。
前端内嵌共享 token 防不住刷，本机演示按 IP 限流更实际。

要求：
1. 在 /api/proxy/ai 前加简单内存限流中间件：按 IP 计数，默认 30 次/分钟（环境变量 AI_RATE_LIMIT_PER_MIN 可配），
   超限返回 429 + { error: 'rate_limited' }；支持按窗口滑动清零，不引入新依赖。
2. CORS 默认只允许 http://localhost:* 与 http://127.0.0.1:*（开发端口），拒绝其他 Origin；
   保持与现有 express 配置兼容，不影响 /api/tiles 与 /api/dem 的现有使用。
3. 不改 systemPrompts 与模型调用逻辑；不在代码/日志里输出 key。
4. 单测：限流阈值内放行、超过返回 429、窗口重置后恢复；CORS 非本地 Origin 被拒。
5. 改完运行 cd server（如有测试）与 cd client && npm test && npm run build，汇报：改动文件、单测结果、
   限流触发实测（第 31 次返回 429）、非 localhost Origin 被拒实测。
```

---

## 阶段 12：对比模式 —— 两组方案 FS 双曲线 + 失稳时刻差（**必须在阶段 7 之后**）

> 对应计划书第 11.3 节。典型问题「如果植被全没了呢」：保存方案 A（有植被）与 B（无植被）两次 run 的 `{params, fsCurve, failT}`，同图双线并标注失稳时刻差。
> **现状（已核实）**：`docs/superpowers/specs/2026-12-27-landslide-demo-design.md` 第 106/111 行 command schema 有 `"compare": null`、142/167 行为二期候选；但 `server/src/routes/proxy.js` 的 command 提示词与 `client/js/commandParser.js` **都还没有 compare 支持**，`demoPanel.js::drawChart` 是单曲线单 series。

**复制给本地 AI 的提示词：**

```
在仓库 terrain-analysis-system 中实现「对比模式」：两组参数方案的 FS 曲线同屏双线显示并对比失稳时刻，只做这一件事。
先 git checkout -b feat/compare-mode（基于已含阶段 7 失稳冻结的 main），不改 main。

背景：slopeModel.js::simulateSlope 返回 {params, fsCurve/series, failT}（阶段 7 后失稳后冻结）；
demoPanel.js::drawChart 现在是单曲线单 series；设计文档 command schema 有 "compare": null 字段（docs/superpowers/specs/2026-12-27-landslide-demo-design.md 第 106/111/142/167 行），
但 server/src/routes/proxy.js 的 command 提示词与 client/js/commandParser.js 目前都不识别对比指令。

要求：
1. server/src/routes/proxy.js 的 command 系统提示词：允许输出 {"compare": null} 或
   {"compare": {参数对象（与主 params 同 schema）、label: "方案B"}}；只解析自然语言里的对比意图（「如果植被全没了呢/对比一下/没有植被会怎样」），
   不改变现有字段含义。
2. client/js/commandParser.js：解析 compare 字段并做范围校验（与现有参数校验同一套函数）；
   本地规则也能识别「有/无植被」「植被 0%」这类对比语句（断网兜底）。
3. client/js/llmPanel.js → window.applyDemoCommand(cmd)：当 cmd.compare 存在时进入对比分支（见第 4 条），并在 AI 气泡里说明方案 A/B 参数。
4. client/js/demoPanel.js：
   - 新增对比状态 compareState = {A: {params, fsCurve, failT}, B: {params, fsCurve, failT}}；
   - 进入对比时：先按当前参数跑 A（无对比时的当前方案），把 cmd.compare 的参数叠加到当前参数跑 B，两者都用 simulateSlope；
   - drawChart 支持双 series：A 蓝色实线、B 橙色虚线（或否则区分配色），图例显示方案摘要；失稳点各加标记并标注 failT_A / failT_B / 差值 Δt（若一方未失稳显示「未失稳」）；
   - 提供「退出对比」按钮/切换参数改动后自动退出对比回到单曲线；3D 地形不因对比模式改两套，只显示当前主方案；
   - 单测：给两组已知参数（如植被 80% vs 0%）验证两者 failT 差值与 simulateSlope 独立调用一致。
5. 不要改 slopeModel.js 公式与数值断言（阶段 7 冻结逻辑保留），不要改 3D 着色与 5A/5B 形变逻辑。
6. 改完运行 cd client && npm test && npm run build（server 测试如有也跑），汇报：改动文件、单测结果、
   在 AI 助手输入「如果植被全没了呢」的返回 JSON 与界面双曲线截图（存 docs/screenshots/compare-mode/）、
   方案 A/B 的 {params, failT, Δt} 数据 JSON。
```

**本地验收**：AI 助手输入「如果植被全没了呢」→ 同一坐标系出现两条 FS 曲线（蓝/橙）并标出各自失稳时刻与差值；与手动分别跑两遍结果一致；退出对比恢复单曲线；断网本地规则也能识别该对比语句。

---

## 阶段 13：模型说明 / 公式出处面板 — 答辩前（执行序 10）

> 对应计划书第 11.4 节。参考 geo-sandbox 的「公式与出处」单一真源做法——**只借想法不抄代码**（其许可证含 NO CLAUDE 条款）。

**复制给本地 AI 的提示词：**

```
在仓库 terrain-analysis-system 中增加「模型说明 / 公式出处」信息面板，只做这一件事（静态说明，不改任何计算）。
先 git checkout -b feat/model-notes-panel（基于最新 main），不改 main。

要求：
1. 在现有侧栏/浮动面板内增加一个折叠区块或按钮弹出的说明面板（复用现有 panel/menu 样式，不改配色），内容单一真源
   （如 client/js/modelNotes.js 导出结构化数据，UI 只渲染它），包含：
   a) 无限边坡安全系数公式（FS = [c' + (γz - γw·hw)·cos²β·tanφ'] / (γz·sinβ·cosβ) 形式，按 slopeModel.js 实际实现写），
      出处选可核查的经典文献（如 Taylor 1948、Skempton & DeLory 1957 或通用土力学教材，先核对真实再写，不要编造）；
   b) 场景参数（c'/φ'/γ/土层厚度等）注明为教学典型量级；
   c) 降雨/植被/排水等模糊量映射表（如「暴雨 ≈ 25 mm/h」），并明确标注「教学约定，非气象/工程标准」；
   d) 阶段 4 的坡度-土层厚度耦合系数 k 与默认值说明，基岩掩膜阈值 55° 说明；
   e) 边界声明：「本系统为教学演示，不用于工程预测」。
2. 不改 shaders.js、slopeModel.js、任何数值与 3D 渲染逻辑；不改任何 DOM id。
3. 改完运行 cd client && npm test && npm run build，汇报：改动文件、面板截图（存 docs/screenshots/model-notes/）、
   公式与出处的逐条清单（确保文献真实可核查）。
```

---

## 每阶段通用验收清单

- [ ] 在独立分支上改，main 不动；本地效果满意再合并
- [ ] `cd client && npm test` 全过（剧情数值断言不被改动）
- [ ] `cd client && npm run build` 成功
- [ ] 三地（泰山 36.25,117.10 / 华山 34.48,110.08 / 富士山 35.3606,138.7274）同参数截图对比
- [ ] 量化指标留档（对齐误差、FS<1 面积占比、重建耗时、形变前后坡角、树数/帧率等）——按计划书第 10 节归档到 `docs/screenshots/<阶段名>/metrics/*.json` + `README.md`，JSON 顶层含 `phase/gitCommit/date/params/nodeVersion/browserVersion/offlineOrFallback/demSource`，论文实验章节现成数据
- [ ] 截图是加载遮罩关闭后的画面，三地统一参数（5000m / gridSize 128 / exaggeration 1.5 / 统一机位）
- [ ] 无 token / 断网时降级路径仍可用（纯 FS 图 + 本地规则解析）
- [ ] 涉及密钥/模型的阶段（10/11/13）：日志不打印 key、文档不写 key 全文、文献出处真实可核查不编造
