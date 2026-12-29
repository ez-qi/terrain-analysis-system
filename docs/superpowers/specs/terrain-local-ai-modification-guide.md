# 本地 AI 修改指令手册（terrain-analysis-system 演示优化）

> 用法：每个阶段一段提示词，整段复制给本地 AI（如 Cursor / Claude Code / 通义灵码等能改本地仓库的工具），在本地仓库根目录执行。一次只做一个阶段，本地看效果、跑测试，满意再提交，然后做下一阶段。
> 通用纪律（每段提示词已内含）：先建分支、只改本阶段范围、改完跑 `cd client && npm test && npm run build`、汇报改了哪些文件和关键数值、不要自动合并到 main。

## 第 0 步：先提交基线（手动或让本地 AI 做）

本地有侧边栏精简整合的 6 个未提交文件（`client/index.html`、`css/style.css`、`js/main.js`、`js/demoPanel.js`、`js/rainSystem.js`、`js/render3d.js`）。先单独提交一次并推送，作为基线；否则后面所有阶段的 diff 都会和它混在一起，无法回退对比。

顺带两个安全提醒（与本轮优化无关但重要）：README 里曾出现的 DeepSeek key 建议尽快在 DeepSeek 控制台轮换并改成占位符；`server/.env` 里的 key 不要提交进仓库。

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

## 阶段 4：FS 标定收尾（阶段 1 做完、看过效果再决定做不做）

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

## 阶段 5：演示与地形关联（A′ + B + D）

**复制给本地 AI 的提示词：**

```
在仓库 terrain-analysis-system 中把侧边栏滑坡演示与主界面所选地形关联起来，
做三件事，不要改 FS 模型公式与剧情数值。先 git checkout -b feat/demo-terrain-link。

A′ 代表坡角来自真实地形：
- 地形生成后，用 aSlopeDeg 统计山地部分（高程高于选区中位数的顶点）
  的坡度 P70 作为代表坡角、P90 作为最陡参考；
- client/js/demoPanel.js 在换地形时把面板坡角设为该 P70（钳制在滑杆范围内），
  界面显示「本区典型坡度 xx°（山地P70），最陡P90 xx°」；
- 用户手动拖动坡角后标记「手动」，同一地形内不再自动覆盖；换地形恢复自动。

B 降雨落到坡面上：
- client/js/rainSystem.js 粒子初始化/重生时，按 (u,v) 查预计算高度网格
  （地形生成时存一份高度数组供查询，不要每帧逐粒子插值），
  粒子 y = 地表高 + 余量，x/z 限定在地形范围内，下落着地即在坡面重生；
- 粒子数量/速度随演示雨强分档（0 无粒子，8/25/60 肉眼可分）。

D 点击地形取样：
- 复用已有 Raycaster 点击逻辑，取交点处坡度（aSlopeDeg 插值）/坡向/高程，
  面板显示「该点坡度 xx°、坡向 xx、高程 xxm」，提供一键设为代表坡角，
  并在 3D 中加一个标记点。

改完运行 cd client && npm test && npm run build，汇报：
切换泰山/华山/富士山时面板坡角与提示文案的变化数值、
雨强四档粒子表现、点击陡坡/缓坡读数与 aSlopeDeg 的一致性。
```

**暂缓项**：TWI 沟谷汇水（等 DEM 分辨率提高后再做，否则沟谷是插值造的）；坡向蒸发耦合（系数任意、答辩不好解释，不建议做）；2D 地图选区边框随 FS 变色（有余力再加）。

---

## 阶段 6：失稳后曲线冻结（FS 跌破 1 后不再继续变化）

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

## 阶段 7：三维视口相机边界 —— 解决滚轮无限后退导致地形消失（2026-12-30 追加）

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

## 每阶段通用验收清单

- [ ] 在独立分支上改，main 不动；本地效果满意再合并
- [ ] `cd client && npm test` 全过（剧情数值断言不被改动）
- [ ] `cd client && npm run build` 成功
- [ ] 三地（泰山 36.25,117.10 / 华山 34.48,110.08 / 富士山 35.3606,138.7274）同参数截图对比
- [ ] 量化指标留档（对齐误差、FS<1 面积占比、重建耗时）——论文实验章节现成数据
- [ ] 无 token / 断网时降级路径仍可用（纯 FS 图 + 本地规则解析）
