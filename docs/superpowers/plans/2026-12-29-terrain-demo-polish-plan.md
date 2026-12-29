# 演示系统优化计划书（卫星贴图贴合 / 地形光滑与加载 / 陡坡 FS 失稳 / 演示与地形关联）

- **日期**: 2026-12-29
- **仓库**: `C:\Users\qi\Desktop\65sgq\65上官琦\terrain-analysis-system`（main，HEAD `027a170`）
- **依据**: `docs/superpowers/specs/2026-12-27-landslide-demo-design.md`
- **状态**: 仅计划，未改代码；待确认后按 P1→P4 逐条执行
- **说明**: 工作区现有侧边栏精简整合的 6 个未提交改动（`client/index.html`、`css/style.css`、`js/main.js`、`js/demoPanel.js`、`js/rainSystem.js`、`js/render3d.js`），建议作为基线先提交一次，再开始本计划。

---

## 0. 先看结论：四个问题的根因都在代码里能算出来

| # | 问题 | 根因（已定位） | 核心方案 |
|---|---|---|---|
| 1 | 卫星图「湖贴在山坡上」 | 贴图覆盖范围与 DEM 选区范围不一致：富士山被强制 `zoom=12`，一张图实际覆盖 **31.9 km**，而地形只覆盖 **11.1 km**，远处湖泊被压缩 2.9 倍后落进山体；且选区是「经纬度各 0.1°」的矩形，东西向实际只有南北向的 cos(纬度)=0.815，与正方形网格/正方形贴图各向异性 | 选区改为**地面正方形（等距）**；按纬度与选区实际边长算 zoom；按 Web Mercator 计算 UV 裁剪窗口对齐选区 bbox；可选升级为瓦片拼接提清晰度 |
| 2 | 模型多尖角 | 高程只有 **10×10** 个控制点，用双线性插值 → C0 不连续，每条网格折线上都是折痕；再叠一层 35m 的高频 fbm 噪声；法线由面法线累加；`gridSize=256` 时 `Uint16` 索引溢出（257²=66049 > 65535） | 双线性→Catmull-Rom 双三次 + 轻度平滑；高频噪声改为高度自适应衰减；法线改解析中心差分；索引改 `Uint32`；加载优化：裁剪/复用 BufferGeometry、DEM 与卫星图并行、内存缓存 |
| 3 | 富士山/华山初始全红 | 3D 逐像素按**自身坡角**算 FS，而场景参数只按预设坡角标定：残积土场景 β=32° 时 FS=1.28，但 β=45° 时 FS≈0.94、β=50° 时 FS≈0.83 —— 陡于约 43° 的像素干态就 <1；DEM 插值+噪声还会造出虚假陡面 | 引入**坡度—土层厚度耦合**（陡坡土层薄、黏聚力占比高）：`z_eff = z·clamp(1 − 0.02·(β−β_ref), 0.4, 1.25)`，β_ref 取面板当前坡角；同时修 #2 的折痕/噪声；标定三地初态与降雨后对比 |
| 4 | 演示动画与选区无关 | 面板 `S.beta` 纯手拖，与地形零耦合；降雨粒子在整个地形包围盒里均匀 `Math.random()` 撒点，不认地表 | 给出 6 个易实现方向，见第 5 节（推荐 A+B+E） |

---

## 1. 问题 1：卫星贴图贴合精度

### 1.1 根因（带数值）

当前链路：`main.js::loadSatelliteTexture` → `/api/tiles/static?lon&lat&zoom`（天地图静态图，1024×1024）→ 整张图作为 `uSatelliteTex`，着色器用 `texture2D(uSatelliteTex, vUv)` 把 **0–1 整幅图**贴到 **整块地形** 上。

- 天地图静态图覆盖边长（Web Mercator，1024px）≈ `156543 × cos(纬度) × 1024 / 2^zoom = 1.603×10⁸·cosφ / 2^zoom` 米；`zoom` 每加 1 覆盖减半。
- 地形选区（`demService.js`、`terrainEngine.js` Open-Meteo 回退、`map2d.js` 选框三处同一公式）：`halfDeg = (meshSize/2400)×0.05°`，默认 `meshSize=2400` → 南北 0.1°≈**11.13 km**，东西 0.1°≈**9.07 km**（富士山纬度 35.36°）。
- 富士山当前被 `isOverseas` 强制 `zoom=12` → 贴图覆盖 156543×0.815×1024/4096 = **31.9 km**，是选区的 **2.87 倍**；河口湖/山中湖在富士山顶约 10–20 km 外，被压到选区 1/3~2/3 处 → 正好落在锥体山坡上（用户看到的「湖斜贴在山侧面」）。
- 国内也不准：`optimalZoom = round(log2(360×111000/meshSize))` 默认算出 14 → 覆盖 **7.9 km**，小于选区的 11.1 km → 四周裁掉/边缘拉伸（Three 默认 ClampToEdge）。
- 各向异性：选区经度、纬度半宽都取 0.05°，在地面上是 11.1×9.1 km 的矩形，而网格平面是 2400×2400 的正方形 → 东西向被拉宽 1/cosφ = **1.23 倍**（富士山）。
- 另：天地图 `staticimage` 的 `center` 是图像中心，图是 Mercator 投影的方形，理论上「以选区中心为中心、正方形覆盖」才对得上，UV 必须是图中对应选区的**子窗口**而不是整图 0–1。

### 1.2 方案

**第一步（必做，纯对齐修正）**

1. **选区改地面正方形**：`halfLonDeg = halfLatDeg / cos(centerLat)`，三处同步：`server/src/services/demService.js`、`client/js/terrainEngine.js`（Open-Meteo 回退）、`client/js/map2d.js`（选框）。地形平面正方形 ↔ 地面正方形 ↔ Mercator 贴图近似正方形（11 km 尺度 Mercator 畸变可忽略），各向异性消除。
2. **zoom 由选区边长反推**：`z = floor(log2(156543 × cos(lat) × 1024 / L))`，`L = 2×halfLatDeg×111320`；国内封顶 18、富士山等国外仍先按 12（天地图国外高 zoom 空白，接受模糊但**对齐**），z 下限 10。
3. **UV 子窗口映射**（`main.js` 拿到 JSON `{zoom, centerLon, centerLat, width, height}` 或直接由参数算出）：
   - 把选区四角经纬度转 Web Mercator 世界像素（z 级），与静态图左上角像素求差，得 `uvMin/uvMax`；
   - 传给 shader 新 uniforms `uSatUvOffset, uSatUvScale`，`vec2 uv = vUv * uSatUvScale + uSatUvOffset`；v 方向注意图片行 0 在顶部（`flipY`）。
   - 若天地图国外 z12 实际返回空白/低清占位，则保留降级路径（现有降级逻辑不动）。
4. 备注：修改 `halfLonDeg` 后 `demCache` 是内存 LRU，旧条目形状不同，需在 key 里加 `bboxHash` 或版本号（改 `buildCacheKey`）。

**第二步（可选，提清晰度）**：把 `/api/tiles/static` 换成「按 bbox 拼瓦片」：复用已有 `/api/tiles/:z/:x/:y` + 磁盘缓存，按选区长边与 1024 目标像素选 z（国内可到 16~17，≈3–4 m/px），把覆盖 bbox 的瓦片画到 1024×1024 离屏 canvas，再按 Mercator 子窗口作为纹理。国外天地图瓦片空白问题保留 static 兜底，或后续接 Esri World Imagery 代理（无 key，可选）。

### 1.3 改动文件

- `client/js/main.js`（`loadSatelliteTexture`：zoom 公式、UV offset/scale 传参）
- `client/js/shaders.js`（卫星采样 `texture2D` 用子窗口 UV，仅 `uTextureMode>0.5` 两处）
- `server/src/services/demService.js`、`client/js/terrainEngine.js`、`client/js/map2d.js`（地面正方形选区）
- `server/src/routes/tiles.js`（可选：静态图返回 bbox 元数据 / 新增 mosaic 接口）
- 文档：`docs/superpowers/specs/2026-12-27-landslide-demo-design.md` 第 8 节「风险与限制」更新（对齐从「近似」改为「选区 bbox + Mercator UV 精确对齐」）

### 1.4 验收

- 富士山（35.3606, 138.7274）`satelliteFs` 模式：贴图湖面不再出现在山体网格内；选区外缘无重复拉伸条纹。
- 泰山（36.25, 117.10）国内：对齐正确，清晰度不低于当前（第一步），若做第二步明显更清晰。
- 无头 Chrome 截图对比；`npm run build` 通过；无 token 时降级模式仍可切回 `riskMap`。

---

## 2. 问题 2：三维模型更光滑 + 加载速度优化

### 2.1 根因

- `client/js/terrainEngine.js`：`elevationGridSize = 10`，`interpolateHeight` 为双线性；10×10 控制点跨 11 km → 每格 1.24 km，网格每条 10 宫格折线上出现方向性折痕（这就是「尖角」主要来源）。
- `terrainWorker.js` / `buildTerrainGeometrySync`：高程之上再叠 `fbm(u*15, v*15) * 35m * min(1, h/1000)` → 在 35m 幅度、15 周期的高频锯齿，山越高越明显。
- 法线 = 面法线累加归一（`computeVertexNormals`），在折痕处法线突变，光照下更「碎」。
- `gridSize=256` 时顶点数 257²=66049 超过 `Uint16Array` 索引上限 → 索引回绕，高精度档实际是坏的（目前默认 128 没暴露）。
- 加载慢的来源（并非网格计算本身）：DEM 请求与卫星图请求**串行**（先等几何体、再 `await loadSatelliteTexture`）；每次重建都重新 `dispose` + 新建几何体和材质；滑块 `change` 即重建，无防抖；DEM 只有服务端缓存、前端无缓存。

### 2.2 方案（我选的组合，不靠堆网格数）

**光滑度（不显著加顶点）**
1. **插值升级**：`interpolateHeight` 双线性 → **Catmull-Rom 双三次**（在 10×10 控制网上做，C1 连续，折痕消失）；`terrainWorker.js` 与 `buildTerrainGeometrySync` 同步改，保持一致。
2. **去噪**：高频 fbm 改为「低幅 + 高度自适应」：`amp = 12m × clamp(h/1500, 0, 1)`，频率 15→9，或做 3 次幂平滑；避免制造假陡坡（同时服务问题 3）。
3. **一次轻量 Taubin/Laplacian 平滑**（worker 内，λ≈0.35，1–2 轮，边界锁定），把剩余小折角抹平；平滑后再算高度极值/等高线间距。
4. **法线解析**：用高度函数中心差分（`∂h/∂x, ∂h/∂z`）直接给顶点法线，代替面法线累加 → 光照平滑、坡度计算也更准（服务问题 3）。
5. **索引类型**：按顶点数自动选 `Uint16Array / Uint32Array`（`gridSize≥255` 用 Uint32），修掉 256 档溢出。

**加载/性能**
6. **并行**：`generate3DTerrain` 同时发起 DEM 与卫星图请求（拿到中心点/尺寸就先 `loadSatelliteTexture`），`Promise.all` 后再收尾，少一个网络串行段。
7. **防抖 + 复用**：几何参数 `input` 拖动结束 `change` 已有，再给 120ms 防抖；重建时复用同一个 `ShaderMaterial`（只更新 uniforms）与 `BufferGeometry`（属性长度不变时 `set()` 更新），减少 WebGL 资源重建。
8. **前端缓存**：DEM 响应按 `lat,lon,size,resolution` 存内存 `Map`（切回已看过地点秒开）；卫星贴图 URL 交给浏览器缓存 + 服务端已有磁盘缓存。
9. worker 常驻（已有），提示「Worker 失败回退主线程」逻辑保留。

### 2.3 改动文件

`client/js/terrainEngine.js`、`client/js/terrainWorker.js`、`client/js/main.js`（并行加载/防抖/复用）；可选 `client/index.html`（gridSize 上限保持 256，修好后可用）。

### 2.4 验收

- 128 档泰山/富士山：截图对比无明显 10 宫格折痕、无锯齿状轮廓；`gridSize=256` 可正常生成（无索引错乱）。
- 无头 Chrome 测 `performance.now()`：地形重建从请求到上屏不慢于当前（目标 ≤ 当前耗时）；重复生成同一地点命中缓存明显更快；主线程无长任务卡顿（worker 生成）。
- `npm test`（slopeModel 6 + commandParser 7）全过，`npm run build` 成功。

---

## 3. 问题 3：陡峭地区初始 FS 失稳、热力图全红

### 3.1 根因（算过数）

`shaders.js` 逐像素用「自身坡角 β」代入无限边坡公式；`demoPanel.js::applyDemoUniforms` 下发的 `uSoilC / uTanPhi / uGammaZ / uWaterRatio` 取的是当前场景参数。以默认残积土（c+root=13.6 kPa, φ=28°, γz=59.5 kPa, m₀=0.15）为例：

| 像素坡角 β | 干态 FS | 颜色 |
|---|---|---|
| 32°（场景标定值） | 1.28 | 绿 |
| 40° | 1.04 | 橙 |
| 45° | 0.94 | 红 |
| 50° | 0.83 | 红 |

即 **坡角超过约 43° 的像素在初始状态就 FS<1**。富士山锥体上部、华山花岗岩崖壁大量 >45°；同时 #2 的折痕+35m 噪声还会制造 60°+ 的虚假小陡面，于是整屏爆红。根子在于：场景参数是按一个坡角标定的「土质边坡」，而真实陡壁是「薄层风化土覆盖的基岩」，把 3.5 m 厚土硬套在 60° 崖壁上不符合物理，也不符合「平时稳定、下雨才危险」的教学常识。

### 3.2 方案

1. **坡度—土层厚度耦合（核心）**：现实里越陡的地方风化土层越薄。在 shader 里对像素有效 `γz` 乘一个厚度系数：
   ```
   f = clamp(1 − k·(β − β_ref), 0.4, 1.25)   // 初定 k = 0.02 /度
   γz_eff = γz × f                            // u 与之同步缩放（u 本身就 ∝ γz）
   ```
   `β_ref` 取面板当前坡角 `S.beta`（经 `uBetaRef` uniform 传入），这样：面板拖大坡角时整体 FS 下降、3D 同步变红，**四处仍一致**；地形自身更陡处土层更薄、稳定些。
   验算（残积土，k=0.02，β_ref=32°）：β=45° → f=0.74 → 干态 FS≈**1.10**，饱和 m=1 时 **≈0.84**（失稳）；β=55° → f=0.54 → 干态≈1.24、饱和≈1.06（维持在临界带，正好对应「悬崖薄土平时不滑、极端降雨才危险」）。
2. **去掉虚假陡面**：由 #2 的「去噪 + 平滑 + 解析法线」解决，shader 法线再按 `uExaggeration` 还原真实坡角（现有逻辑保留）。
3. **初始态阈值核对**：着色阈值（1.3/1.1/0.9）按新初态微调（备选：安全绿降到 1.15，黄 1.05，红 ≤0.95），以三地初态截图肉眼「绿黄为主、仅最陡崖壁橙红」为准。
4. **测试与文档**：`slopeModel.test.mjs` 锁的是面板曲线（单一坡角 `S.beta`），**不涉及 z_eff**，预期不改；新增一条 shader 侧参数（`SLOPE_THICKNESS_K`）写入设计文档 3.1/3.2 与论文「模型修正」小节；`README`/界面「教学演示」标注保留。

### 3.3 改动文件

`client/js/shaders.js`（`uBetaRef`、`f`、`γz_eff`）、`client/js/demoPanel.js`（`applyDemoUniforms` 下发 `uBetaRef`）、`client/js/main.js`（uniform 初值）、设计文档同步。

### 3.4 验收（三地：泰山 / 华山 / 富士山）

- 默认加载（残积土场景，25 mm/h × 24 h 未播放）：3D 地形 FS≥1.1 的像素面积 ≥ **85%**，全红面积 < 5%（仅极陡崖壁）；不再是整屏红。
- 点击播放默认剧情：随饱和度上升，陡坡区变橙变红、23h 后红色面积显著扩大且 FS 曲线在 17h 跌破 1；面板读数、曲线、剖面图与 3D 上色一致。
- `npm test` 全过；无头 Chrome 三地截图存入 `docs/screenshots` 或对话交付。

---

## 4. 问题 4：演示与主界面地形的关联（提供方向）

现状：`S.beta` 初始 32° 纯手拖；`rainSystem.js` 粒子在 `(±halfSize, 50~heightRange, ±halfSize)` 均匀随机，不认地形；`applyDemoUniforms` 只下发饱和度等全局标量。

下面 6 个方向都能做、且都不大改架构；按「易实现 / 效果」排序：

| 方向 | 做法 | 关联什么 | 改动量 | 效果 |
|---|---|---|---|---|
| **A. 选区真实坡度 → 面板坡角**（推荐） | 用已有 `fetchedElevationGrid` 算选区坡度统计（中位数、P90），`demoPanel` 初始化/换地形时把 `S.beta` 设为中位坡度并显示「本区典型坡度 31.5°，最陡 P90 42°」，可手动覆盖；换地区场景预设按坡度自动建议 | 选区 DEM ↔ 坡角/剖面/FS曲线 | 小（~60 行） | 立刻解决「坡度跟你选的地方没关系」 |
| **B. 降雨落到坡面上**（推荐） | 粒子初始化/重生时按 `(u,v)` 查地形高度（`interpolateHeight`），y = 地表高 + 余量，x/z 只在地形范围内；雨滴下落着地即重生在坡面；粒子数量/速度随 `demoRainRate` 变化；雨强=0 无粒子 | 雨强滑杆 ↔ 地形起伏 ↔ 3D 雨幕 | 小（~50 行） | 雨真的「下在这座山上」，不再是包围盒里飘 |
| **C. 地形湿度指数（TWI）逐像素（可选）** | 在 worker 用 D8 汇流 + `ln(a/tanβ)` 算每顶点的地形湿度指数，作为 `aWetness` 顶点属性；shader 初始饱和度 `uSaturation * mix(0.6, 1.2, wetness)` → 沟谷/低洼先湿先红、山脊干 | 地形微地貌 ↔ 初始水分 ↔ 热力图空间格局 | 中（~120 行） | 热力图不再是纯按坡度均匀分布，出现沟谷汇水带，和真实地形形态强关联 |
| **D. 点击 3D 地形联动取样** | 已有 Raycaster（`onCanvasClick`）取交点 → `u,v` → 反算坡度/坡向/高程，面板显示「该点坡度 37°、坡向 SE」并把面板坡角切到该点/加标记 | 主界面选点 ↔ 侧栏读数、剖面 | 中（~100 行） | 交互感强，讲解员可现场「戳一下陡坡」 |
| **E. 2D 地图选区联动** | 选区 Leaflet 矩形按 FS 风险着色（或矩形旁标「本区平均坡度 / 风险」）；地图上点选新中心，3D 与演示面板同步刷新 | 2D 地图 ↔ 3D ↔ 演示 | 小-中（~80 行） | 看得出「选哪儿 → 给哪算」 |
| **F. 坡向/光照耦合** | shader 用 `vNormal.xz` 算坡向：阳坡默认蒸发强、饱和度略低，阴坡略高（`uSaturation *= aspectFactor`）；配合光照方位更真实 | 地形朝向 ↔ 水分 ↔ 热力图 | 小（~30 行） | 锦上添花，可放进 C |

**我的建议**：本轮先做 **A + B**（两个小改动直接解决用户吐槽的两点：坡角、降雨）；**E 或 D** 里选一个做展示亮点（推荐 E，简单且 2D→3D 直观）；**C** 如果时间允许作为加分项（热力图出现沟谷汇水，很契合「机理」），**F** 可顺手带上。实现顺序：A → B → E →（C/F 可选）。

### 4.1 验收

- A：切换 泰山→华山→富士山，面板坡角自动变为 31°/xx°/xx° 且 UI 有「本区典型坡度」提示；手动拖动后显示「手动」，换地形恢复自动。
- B：雨粒子抽样 100 个 y 坐标 ≥ 地表高；调雨强 0/8/25/60 粒子密度/速度肉眼可分档。
- E：2D 选区边框颜色随 FS 变化，选中不同地区 3D 重建且演示面板坡度同步。

---

## 5. 执行顺序与工作量

| 阶段 | 内容 | 预计 | 依赖 |
|---|---|---|---|
| P0 | 把现有侧边栏 6 文件改动提交一次（基线） | 2 分钟 | 用户确认 |
| P1 | 问题 1 第一步（正方形选区 + zoom + UV 子窗口）→ 截图验收；第二步瓦片拼接按需 | 0.5–1 天（+0.5 天可选） | — |
| P2 | 问题 2（Catmull-Rom + 去噪 + 平滑 + 解析法线 + Uint32 + 并行/防抖/缓存） | 0.5–1 天 | 与 P1 同改 terrainEngine，合并验证 |
| P3 | 问题 3（z_eff 耦合 + β_ref + 三地标定 + 阈值） | 0.5 天 | 依赖 P2 的光滑/法线结果 |
| P4 | 问题 4：A、B（必做）+ E/D（选一）+ C/F（可选） | 1–2 天 | 依赖 P2 的坡度统计函数 |

每阶段完成后：`cd client && npm test && npm run build` + 无头 Chrome（`--headless=new --enable-unsafe-swiftshader`，CDP 连 3000）实跑截图、运行期 0 异常；把该阶段改动 `git commit` 一次，方便回退（`git revert`）。

## 6. 需要你拍板的点

1. **问题 1**：只做「对齐修正」（0.5 天，富士山/国外仍偏糊但不再错位），还是连同「瓦片拼接提清晰度」一起做（+0.5 天，国内清晰，国外仍走静态图兜底）？→ **推荐两步都做**。
2. **问题 2**：我选组合已列在第 2.2 节（不靠提高分面数），确认按此执行？
3. **问题 4**：方向 A+B 必做；E（2D 地图联动）和 D（点击地形取样）选一个，C（TWI 沟谷汇水）要不要加？→ **推荐 A+B+E+C（若时间紧 C 可砍）**。
4. **P0**：现有侧边栏 6 个文件的改动是否先提交？（不提交我也继续，只是 diff 会混在一起）

---

## 7. 补充任务（2026-12-30）：三维视口相机运动边界 —— 滚轮无限后退导致地形逐渐消失

### 7.1 现象与根因（已定位，带数值）

- **现象**：三维地形界面里鼠标滚轮向后（拉远）可无限滚动，地形不断缩小，滚几下后彻底消失，只剩空白背景。
- **根因 1（无上限）**：`client/js/render3d.js` 创建 `OrbitControls` 后没有设置 `minDistance / maxDistance`（Three r128 默认 `0 / Infinity`），滚轮每格按 `0.95×zoomSpeed` 缩放视距且不封顶。实测默认 `meshSize=5000`、初始视距 7157 时，连续向外滚 60 次视距涨到 **155,344**（初始的 21.7 倍），地形投影高度只剩视口 **4.2%**。
- **根因 2（远裁剪面固定）**：`PerspectiveCamera(45, aspect, 0.1, 10000)` 的 `far` 固定为 10000；默认选区从 2400 改为 5000 后，默认机位 `(0.9s, 0.9s, 0.9s)` 到目标点已有约 **7,157**，地形角点投影 z≈1.0，再后退一点就越过 `far` 被整块裁掉（旧配置 60 次滚轮后画布全黑）。
- **根因 3（平移无限制，顺带修复）**：右键/双指平移 `OrbitControls.target` 没有边界，可以把地形拖出视野。
- 单靠「把 maxDistance 写死成某个数」或「只增大 far」都不够：选区可在 1000～5000 间变化、地形高差可从 0 到 5571（富士山 1.5 倍夸张），固定值要么小选区时限制过死，要么大选区/高山时仍被裁。

### 7.2 方案（比「限死一个滚轮后退距离」更完整：所有量按选区尺寸与高差动态计算）

新增纯函数模块 `client/js/cameraBounds.js`（无 DOM/THREE 依赖，可单测），`computeCameraBounds({ size, minHeight, maxHeight, fovDeg })` 以**选区边长 size 为主尺度**返回视口边界：

| 量 | 公式 | 效果 |
|---|---|---|
| `maxDistance` | `3.2 × size` | 最远视距约为默认机位的 2 倍，此时地形边长仍占视口高度约 **37.7%**，不会缩成一点；滚轮再多也不再后退 |
| `minDistance` | `0.05 × size` | 防止相机钻进地形内部/近裁剪面穿模 |
| `far` | `maxDistance + boundingRadius × 1.15 + 0.1 × size` | `boundingRadius` 为目标点到地形底面角点的包围球半径（含 `baseHeight=min(-150, minH-250)` 与最高点），退到最远时四角也不会被远裁剪面裁掉 |
| `near` | `max(0.5, 0.001 × size)` | 与 far 保持合理深宽比，减小 z-fighting |
| 平移夹紧 | target.x/z ∈ `±0.5 × size`，target.y ∈ `[底面高, 最高顶点]` | 右键拖拽不再把地形拖丢，且与相机同步平移保持视角不变 |

- `render3d.js`：`initThree()` 初始化后按当前 `meshSize` 调一次 `updateViewportBounds`；新增 `window.updateViewportBounds(size, minHeight, maxHeight)` 写入 `controls3d.min/maxDistance`、`camera.near/far`，并把越界机位夹回范围内；`animate()` 每帧 `clampOrbitTarget()` 限制平移目标点。
- `main.js`：每次地形生成完成、设置默认机位与目标点后调用 `window.updateViewportBounds?.(size, minHeight*exaggeration, maxHeight*exaggeration)`，使边界随选区尺寸/山体高差/夸张系数同步更新。
- 未改动 OrbitControls 源码与缩放速度，保留原有交互手感；平移夹紧只约束范围、不改变拖动灵敏度。

### 7.3 改动文件

- 新增 `client/js/cameraBounds.js`（边界公式纯函数）
- 新增 `client/test/cameraBounds.test.mjs`（4 条单测并入 `npm test`）
- 修改 `client/js/render3d.js`（动态 `min/maxDistance`、`near/far`、越界机位夹回、平移目标夹紧）
- 修改 `client/js/main.js`（地形生成后按 `size` 与高差更新视口边界）
- 修改 `client/package.json`（注册新测试）

### 7.4 验收与实测（无头 Chrome 实跑，默认泰山 5000 选区）

- 旧配置（`maxDistance=Infinity`、`far=10000`）向外滚 60 次：视距 **7157 → 155,344**，地形投影高度占比 **105% → 4.2%**，画布全黑（地形消失）。
- 修复后同条件向外滚 60 次：视距停在 **16,000**（`3.2×5000`）；再滚 60 次仍为 16,000；地形投影高/宽占比 **41.9% / 39.7%**，地形包围盒 8 个角点全部在视锥内（含 z∈[-1,1]），截图可见完整地形。`far` 自动从 10000 扩到 **20,863**。
- 向内滚 120 次：视距停在 `minDistance=250` 不再穿入。
- 平移：把 target 设到 `(1e6, -1e6, 1e6)`，一帧后夹回 `(2500, -150, 2500)`，相机同步平移，视距仍为上限 16,000。
- 选区改 1000：`maxDistance 3200 / minDistance 50 / far 5368.8`，随尺寸同步缩小；改回 5000 恢复 16000 / 250 / 20863。
- `npm test` 33/33 通过（原 29 + 新增 4），`npm run build` 通过，浏览器运行期异常 0。

**本地验收**：页面加载后连续向外滚轮，地形最多缩小到约 37% 视口高度即停住、始终完整可见；向内外滚均有边界；右键拖动不会把地形拖丢；切换选区大小/夸张系数后重新生成，边界自动生效。
