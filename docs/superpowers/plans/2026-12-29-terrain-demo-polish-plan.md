# 演示系统优化计划书（卫星贴合 / 地形光滑 / FS 标定 / 演示与地形联动 / 坡体 AB 剖面 / 植被与浮动面板）

- **日期**: 2026-12-29（**2026-12-30 更新**；同日并入 **v3.1 修订补充**——免费大模型、安全收尾、对比模式、模型说明面板，见第 11 节）
- **仓库**: `C:\Users\qi\Desktop\65sgq\65上官琦\terrain-analysis-system`
- **依据**: `docs/superpowers/specs/2026-12-27-landslide-demo-design.md`、`docs/superpowers/specs/terrain-local-ai-modification-guide.md`
- **当前代码状态**: `main` = `47d8af5`（阶段 1–4、阶段 10 大模型（含混元与 SCNet 链）、5A/5B/5C、**阶段 6 三维植被小树（含验收修订：仅选中 A—B 圆域显示 + 单球/双球两类树冠）** 均已合并 `main`，其中 5C 及之前已推送远端、阶段 6 合并后尚未推送；「立即项」已完成，阶段 1 改前基线写入 `docs/screenshots/demo-polish/metrics/stage1-baseline.json`）。未完成任务的排序见第 5、9、11.6 节（**当前：阶段 7 失稳后 FS 曲线冻结已实现待验收（`fix/fs-freeze-after-failure`）；下一项：阶段 12 对比模式**）。

---

## 0.1 任务总览（2026-12-30 现状，按时间与分支整理）

### ✅ 已完成并合并进 `main`

| 阶段 | 任务 | 分支 / 提交 | 论文留档 |
|---|---|---|---|
| P0 | 侧边栏精简为 选址 / 演示 / AI / 视图 四区块，删除重复降雨菜单与无效参数 | `b9cfbbc` | — |
| 阶段 1 | 坡度尺度修正：worker 内按地面实际间距中心差分输出 `aSlopeDeg`，修掉 4.64 倍水平压缩导致的初始全红 | `fix/slope-scale` → `75bfa1e` | 三地改前/改后 FS<1 占比（见手册阶段 1 汇报口径） |
| 阶段 2 | 卫星贴图对齐：地面正方形选区 + zoom 由边长反推 + UV 子窗口裁剪；默认选区 5000 m、默认 `satelliteFs` | `fix/satellite-alignment` → `9af2950` | 富士山/泰山地标对齐验证（南北未镜像） |
| 阶段 3 | 地形光滑与加载：SRTM 瓦片 48×48、Catmull-Rom 双三次（过冲钳制）、降噪、解析法线、`Uint32` 索引修复 256 档、并行加载与缓存 | `feat/terrain-smooth` → `eb293b7` | `docs/screenshots/demo-polish/metrics/stage3-{baseline,after}.json` + before/after 截图 |
| 阶段 8（手册编号，原计划第 7 节） | 三维视口相机边界：`cameraBounds.js` 按选区尺寸与高差动态限制视距、远裁剪面与平移范围 | `fix/camera-zoom-limits` → `e8ba135` | `docs/screenshots/demo-polish/metrics/camera-bounds-after.json` + 截图 |
| 补丁 | 小地图选区中心标记裂图修复（内联红色水滴 SVG） | `fix/map-marker-icon` → `bb69bdc` | `after-map-marker-fix.png` |
| 补丁（等高线标注） | 等高线数值与地形深度冲突闪烁：透明描边文字、`center(0.5,0)`+悬浮抬升、`depthTest:false`、遮挡淡出 | `fix/contour-label-depth` → `5604ca1`（合并 `7237da8`） | `s8-label-*.png`（在 `Desktop\65sgq`，待归档） |
| 阶段 4 | FS 标定收尾：厚度耦合 `f=clamp(1−k(β−βref),0.4,1.25)`、>55° 基岩掩膜、`fsField.js` 与 `FS<1` 面积占比统计 | `feat/fs-calibration` → `fabd18a`（合并 `760b467`） | `docs/screenshots/fs-calibration/` 截图 + metrics |
| 阶段 10 | 混元（腾讯云 TokenHub `hy4-flash`）为主、DeepSeek 兜底的多供应商 LLM 代理 | `feat/hunyuan-llm` → `70ffd60`（合并 `760b467`） | server 单测 20/20 |
| 阶段 5A | 三维点选坡体 + A—B 真实剖面 + 代表坡角联动 + 读数口径说明；FS 曲线纵轴自适应、剖面坡面 β 线随滑块旋转 | `feat/patch-profile` → `fc112ec`（合并 `caf9006`） | `docs/screenshots/patch-profile/` + `docs/thesis/fs-reading-and-defense-qa.md` |
| 阶段 5B | 局部坡体形变：坡角滑块驱动选中山体真实变陡/变缓，AB 剖面/3D FS 着色/FS 曲线同步，一键恢复，LLM beta 联动；滑杆按原始 β 自适应量程 ±15° | `feat/patch-deform` → 合并 `4283ef1` | `docs/screenshots/patch-deform/metrics/s5b-results.json` + README |
| 阶段 5C | 降雨粒子落到坡面（读当前 mesh 实时高度）、统一全局雨层顶面、四档雨强密度/速度可分 | `feat/rain-on-slope` → `2b910d8`（合并 `e735356`，已推送） | `docs/screenshots/rain-on-slope/metrics/s5c-results.json` + README |
| 阶段 6 | 三维植被小树（验收修订版）：仅在选中 A—B 圆形坡体内显示、棵数上限随圆半径平方缩放、单球/双球重叠两类树冠、5B 形变后重贴地不重抽站点 | `feat/veg-instancing` → `353ff09`（合并 `47d8af5`，未推送） | `docs/screenshots/veg-instancing/metrics/s6-results.json` + 9 张截图 + README |

### 🟡 已实现、待验收提交

| 阶段 | 分支 | 状态 / 归档 |
|---|---|---|
| 阶段 7 失稳后 FS 曲线冻结 | `fix/fs-freeze-after-failure` | 已实现待验收：首次 `fs<1` 定格（fs/m/u 不再变化）、播放自动停在 failT、失稳段红色水平虚线 +「已失稳」标记与读数、8mm/h 小雨仍回升；单测 75/75，实测 `docs/screenshots/fs-freeze-after-failure/`（`s7-results.json` + 5 张截图） |

### ⬜ 未完成（按建议执行顺序排列，详见第 5、9、11.6 节）

| 序 | 新阶段 | 内容 | 来源 | 依赖 | 建议分支 |
|---|---|---|---|---|---|
| 7 | **12（新增）** | 对比模式：两组方案 FS 曲线同屏双线 + 失稳时刻差（含 commandParser/proxy prompt/applyDemoCommand/drawChart 全链路） | v3.1 审查 §2.3 + 设计文档二期候选 | **必须排在阶段 7 之后**（冻结改动 FS 序列，先做会返工） | `feat/compare-mode` |
| 8 | **9（新增）** | 左侧功能栏拆为可拖动浮动面板：4 个区块浮在三维视口上层、可拖拽/折叠/记忆布局/重置，3D 视口铺满全屏；只改布局不改配色 | 用户想法③ | 排最后，避免与 5A/5B/6 的侧栏 DOM 改动冲突 | `feat/floating-panels` |
| 9 | **11（新增）** | 安全收尾：`/api/proxy/ai` 加 IP 限流 + 仅本地 CORS 收紧（key 轮换提前当场做，见下） | v3.1 审查 §2.2 | 答辩前 | `chore/proxy-security` |
| 10 | **13（新增）** | 模型说明 / 公式出处面板：无限边坡公式及可核查出处、参数为教学典型量级、模糊映射表（暴雨≈25 mm/h，注明教学约定）、「非工程预测」边界 | v3.1 审查 §2.4 | 答辩前 | `feat/model-notes-panel` |
| 后续可选 | 岩层侧壁 AI 分层 | 侧壁由纯色改为 AI 生成的示意地层带（已讨论方案，未立项） | 之前讨论 | 可选，答辩前有余力再做 | — |
| 暂缓 | TWI / 坡向耦合 / 2D 边框变色 | 手册阶段 5 已写明暂缓理由（DEM 分辨率、系数主观、非重点） | — | — | — |

**✅ 立即执行项（2026-12-30 已完成）**：

1. **轮换 DeepSeek key + 清理残留**：`.env` 已换为新 key（与旧 key 不同）；本机残留的 `js/config.local.js` 与 `client/.env`（含旧 key，均在 `.gitignore` 内、代码无引用）已删除。
2. **复测阶段 1 改前基线**：已用 `git worktree` 检出 `b9cfbbc`（改前）与 `75bfa1e`（改后）在同 DEM、同默认参数下实测三地：改前初始 FS<1 占比 泰山 40.72% / 华山 66.57% / 富士山 82.94%，改后均为 0%；写入 `docs/screenshots/demo-polish/metrics/stage1-baseline.json`，改前截图 `stage1-before-{taishan,huashan,fuji}.png`，说明见 `docs/screenshots/demo-polish/README.md` 第 5 节。

---

## 0.2 四个原始问题的根因速览（阶段 1–3 的决策依据，已按第 1–3 节落地）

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

## 5. 执行顺序与依赖（2026-12-30 二次重排；本节覆盖原 P0–P4 排期）

已完成项的状态以第 0.1 节为准；第 11.6 节有一页版排期表。执行顺序：

0. **立即（用户本人，不等阶段）**：轮换 `js/config.local.js` 里的 DeepSeek key；用 `git worktree` 检出 `b9cfbbc` 重测阶段 1 改前基线，数据写入 `docs/screenshots/demo-polish/metrics/stage1-baseline.json`。
1. **先收尾阶段 4**：`feat/fs-calibration` 上 7 个文件验收后提交（同时把桌面 `s4-*.json`、`s4-*.png` 归档到 `docs/screenshots/fs-calibration/`，并顺手归档桌面 `fuji-sat-final-*.png`、`s8-label-*.png` 到对应目录、删桌面副本），再合并进 `main`；**在阶段 4 合并前不开新阶段分支**。
2. **阶段 10 免费大模型接入**（`feat/llm-provider-fallback`）：server-only，紧随阶段 4，越早验证零计费越好（答辩日余额风险真实存在）。
3. **阶段 5A 坡体点选 + AB 剖面 + 代表坡角**（`feat/patch-profile`）：只读联动。
4. **阶段 5B 局部坡体形变**（`feat/patch-deform`）：在 5A 选中态之上驱动那块山体变形；含大模型 beta 指令联动、形变切 riskMap 并在恢复后切回原模式。
5. **阶段 5C 雨粒子落坡面**（`feat/rain-on-slope`）：高度查询读**当前 mesh**（非 baseline），5B 形变后仍贴地。
6. **阶段 6 三维植被小树**（`feat/veg-instancing`）：与 5C 同源贴地采样；仅在选中 A—B 圆形坡体内长树（未选中不长树），单球/双球两类树冠交替；5B 形变结束/恢复后重新贴地。
7. **阶段 7 失稳后 FS 曲线冻结**（`fix/fs-freeze-after-failure`）：独立小改。
8. **阶段 12 对比模式**（`feat/compare-mode`）：**必须在阶段 7 之后**，因为 7 改了失稳后的 FS 序列；12 要动 `proxy.js` command prompt、`commandParser.js`、`llmPanel.js`/`applyDemoCommand`、`demoPanel.js::drawChart` 全链路。
9. **阶段 9 左侧功能栏浮动可拖动**（`feat/floating-panels`）：**最后做**——容器级 DOM 重构，先做会让 5A/5B/6/12 的侧栏控件返工。（阶段 8 相机边界已完成，不占排期，见第 7 节。）
10. **阶段 11 安全收尾**（`chore/proxy-security`，限流 + 本地 CORS；key 轮换已在第 0 步完成）+ **阶段 13 模型说明/公式出处面板**（`feat/model-notes-panel`）：答辩前。
11. 可选：岩层侧壁 AI 分层（未立项）、专题图层（坡度/坡向 shader 模式，可搭 12）；TWI/坡向/2D 边框变色维持暂缓。

**每个阶段的通用纪律（不变）**：独立分支 → 只改本阶段范围 → `cd client && npm test && npm run build` 通过 → 无头 Chrome 实跑截图与运行期 0 异常 → 汇报量化指标（改前/改后）→ 用户验收后才提交、才合并 `main`。每阶段产出按第 10 节归档，作为论文实验章节素材。

---

## 6. 已确认点（2026-12-30 用户确认：全部按推荐执行）

1. **阶段 4 的 `k` 默认值**：✅ 确认**默认保持 `0.01`**（按钮保留 0/0.01/0.02 三档作演示对比）；三地初始态在默认 5000 m 选区下主打绿黄，华山仅 0.40%（k=0）/0.17%（k=0.01）临界点，不为好看调绿的结论保留。确认后提交阶段 4。
2. **阶段 5B 形变幅度**：✅ 面板坡角滑杆无选中时保持 `10°–45°`，选中坡体后按该坡体原始拟合 β 自适应 `[orig−15°, orig+15°] ∩ [min(orig, 2°), 45°]`（A，`patchBetaRange`）；`deformPatch` 目标下限由 12° 改为 `min(orig, 2°)`（B），上限 60° 与 ±15° 幅度上限保留；UI 标注「局部坡体形变为教学演示，非实测地形」。
3. **阶段 6 小树密度上限**：✅ 确认**仅在选中 A—B 圆内显示**，树数上限随圆半径平方缩放（`clamp(round(150×(r/0.30)²), 4, 150)`：半径 30%→150、25%→104、15%→38、10%→17、5%→4），随植被 0–100% 线性显隐；树冠分单球 / 双球重叠两类交替（InstancedMesh 两个 mesh，draw call 仅 +2）。
4. **阶段 9 浮动面板默认布局**：✅ 确认按推荐：左侧 `site` + `demo`，右上 `ai`，`ai` 下方 `view`（默认折叠），`#measurementPanel` 留右下；**移除 `#sidebarResizer`**（面板固定宽 340–360 px）；**接受 `localStorage` 记忆布局**并带「重置布局」按钮。
5. **阶段 10 免费大模型**：智谱 GLM 的模型 ID 以控制台实际为准（`glm-4.7-flash` 需确认官方 model 名、JSON 模式与免费额度），确认后写入 `.env` 的 `ZHIPU_API_KEY`；DeepSeek 作为兜底保留原 key。
6. **阶段 12 对比模式**：确认排期在阶段 7 之后；做的话把 `commandParser.js` 的 compare 指令支持一并纳入验收（「如果植被全没了呢」一句话出双曲线）。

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

---

## 8. 新需求整理与归并（2026-12-30 追加：用户的三点新想法）

> 阶段编号与手册（2026-12-30 版）一致：5A/5B/5C → 阶段 6 小树 → 阶段 7 失稳冻结 → 阶段 8 相机边界（已完成，见第 7 节）→ 阶段 9 浮动面板；v3.1 增补的阶段 10/11/12/13 见第 11 节。

用户原话要点 → 归并后的任务（合并相同/相似要求，不重复立项）：

| # | 用户想法（原话摘要） | 归并到 | 与已有任务的关系 | 关键判断 |
|---|---|---|---|---|
| ① | 「侧边栏滑坡演示滑块和主视图三维模型脱节，拖坡角三维没变化；能否点选三维里某座山体，从中心切出立体坡面图，拖坡角/边坡参数真改变这一块山体的坡度——AB 剖面相联系」 | **阶段 5A（只读剖面与坡角联动）+ 阶段 5B（局部坡体形变）** | 原手册阶段 5 的 A′（真实坡度→面板坡角）与 D（点击取样）并入 5A；原面板坡角只改 2D 读数的做法被 5B 的局部形变替代（不再是只改数字） | 5A 先做「点选→AB 剖面→自动填坡角」只读链路，5B 再加「拖滑块→该山体真变形」；两步可分别验收、分别回退 |
| ② | 「单独的三维山体有植被疏密度滑块，可否建几个三维小树，用小树变化体现植被疏密度」 | **阶段 6（新增）：三维植被小树** | 植被滑杆原本已影响 `uSoilC` 根系固土和 2D 剖面小树图标，但三维地表没有可见植被 | 用 InstancedMesh 低多边形树，数量随 `S.veg` 线性变化、贴地；与 5C 共用高度采样；**验收修订后仅显示在用户选中的 A—B 圆形坡体内（未选中不长树），树冠为单球形 / 两球重叠两类交替**；与 5B 联动（形变后刷新 y，不重抽站点） |
| ③ | 「左侧功能栏全部拆成浮动于主三维地形上层的可拖动功能栏，用户自主摆放位置会不会更好」 | **阶段 9（新增）：浮动可拖动面板** | 当前 `#sidebar` 固定 380px 占左侧 + `#sidebarResizer` 拖宽；`index.html` 已有 4 个区块（选址与地形 / 滑坡机理演示 / AI 模拟助手 / 视图细节设置） | 纯 UI 重构，**排最后做**，避免与 5A/5B 的剖面控件、阶段 6 的联动代码反复改 DOM |

**维持暂缓/不做**（避免反复讨论，结论沿用）：TWI 沟谷汇水（DEM 分辨率不足，沟谷多为插值产物）、坡向蒸发耦合（系数主观）、2D 地图选区边框随 FS 变色（非重点）、岩层侧壁 AI 分层（已讨论方案但未立项，列可选后续）。

### 8.1 阶段 5A：坡体点选 + AB 剖面 + 代表坡角（只读联动，合并原 A′/D）

**目标**：在三维地形上点击某一山体/坡面，以该点为中心划出圆形坡体并沿坡向画 **A—B 剖面线**；侧栏剖面图从理想化示意换成**真实地形 A—B 剖面**（含滑动面、饱和水位线、当前坡角）；面板坡角自动填入该坡体拟合坡角，同时显示「该点坡度 / 坡向 / 高程」。此时**不形变地形**。

**交互与数据**：

1. 选点：扩展 `render3d.js::onCanvasClick`（现只更新 `measureHeight`）→ 命中 `terrainMesh` 后记录 `activePatch = { worldPoint, u, v }`（`u,v ∈ [0,1]` 由交点 x/z 反算），测高读数保留。
2. 坡体范围与 AB 线：半径 `R = 0.15 × size`（面板滑杆 5%–30% 可调），圆内高亮；方向取局部最陡下降方向（梯度 = 中心差分，与 `aSlopeDeg` 同源）；沿该方向 ±R 取 N=64 采样点组成 A→B 折线，地表上方用 `Line`/细管画出并在两端加 `A`/`B` 的 Sprite 标签（复用等高线标注 Sprite 做法，`depthTest:false` 防穿地）。
3. 剖面采样：新增纯函数模块 `client/js/patchProfile.js`（无 DOM/THREE，可单测）：
   - `sampleProfile(heights, gridSize, size, centerUV, dirUV, halfLen, N)` → `[{s, elev, latDist}]`（真实高程，不乘 exaggeration；水平距离按选区地面边长 `spans.x/spans.z` 换算成米）；
   - `fitSlopeDeg(profile)` → 线性回归坡角（度），钳到滑杆范围 20–45；
   - `mountainP70(slopeDegArr, heights)` → 无选中坡体时的默认代表坡角（高程高于中位数的顶点坡角 P70，即原 A′ 口径），`P90` 作为最陡参考；
   - `aspectFromGradient(dhdx, dhdz)` → 坡向 8 方位（N/NE/…）文本。
4. 侧栏剖面图：`demoPanel.js::drawSection` 改造——有 `activePatch` 时按真实剖面折线绘制（横轴为水平距离 m、纵轴为真实高程 m，坐标自适应），叠加：当前坡面拟合直线（显示 `β=xx°`）、红色虚线潜在滑动面、蓝色饱和水位线（`S.m`）、`A`/`B` 端点与「剖面 A—B」标题；无选中时退回现理想化示意（标注「示意图，点击三维地形选择坡体」）。
5. 面板坡角联动：选中坡体后 `S.beta = fitSlopeDeg(profile)` 并刷新滑块/读数；用户再拖滑杆则该坡体标为「手动 β」，同一选中坡体内不再自动覆盖；**换地形/换选区清除选中态并恢复自动**（自动时取 `mountainP70`，无数据再退回场景默认 `SCENARIOS[scen].beta`）。UI 显示「本区典型坡度 xx°（山地P70）」，与阶段 4 的「面板 FS 为代表坡面读数」说明一致，不改 `uBetaRef`（仍取场景标定坡角）。

**改动文件**：新增 `client/js/patchProfile.js` + `client/test/patchProfile.test.mjs`（并入 `npm test`）；`client/js/render3d.js`（点击选点 + AB 线/圆环/标签绘制，新增 `window.clearPatchSelection()`）；`client/js/demoPanel.js`（剖面真实绘制、坡角自动填充、选中态事件）；`client/index.html`（面板新增选中信息行 + 半径滑杆 + 「清除选中」按钮）。

**验收**：三地（泰山/华山/富士山）各点选 1 个山坡与 1 个平原点：剖面形状与 3D 视觉一致（山顶点高、谷底低）；显示坡度与 `aSlopeDeg` 插值误差 < 1°；自动坡度三地分别落在 20–45° 内且各不相同；换地形后选中态被清除、坡角回到新地区 P70。

**论文数据**：三地选中点 `{lon, lat, elev, slopeDeg, aspect, fitBeta, p70, p90, profilePoints}` JSON；选中前后剖面画面对比截图。

### 8.2 阶段 5B：局部坡体形变（拖动坡角滑块 → 选中山体真实变陡/变缓）

**目标**：在 5A 选中态基础上，拖动面板「坡角」滑杆时，圆形坡体（半径 R、权重平滑过渡）内的三维网格真的按目标坡角倾斜变形，区域内 `aSlopeDeg` 与法线同步重算 → 3D FS 着色、AB 剖面、面板 FS 曲线与 `FS<1 面积占比` 一起变化；圆外顶点不动；有「恢复原始地形」还原。**这是对「拖坡角三维没变化」的正面解决**。

**数据与算法**：

1. 基线快照：地形生成完成时保存 `baseline = { positions: Float32Array(副本), slopeDeg: Float32Array(副本), heights, minH, maxH }`（挂在 `window.terrainBaseline`，随地形重建刷新）。
2. 新增纯函数模块 `client/js/slopePatch.js`：
   - `deformPatch({ baselinePositions, baselineSlopeDeg, gridSize, size, spans, exaggeration, centerUV, radiusMeters, origBetaDeg, targetBetaDeg, maxDeltaDeg=15 })` → `{ positions, slopeDeg, changedVertices, maxDeltaH, volumeDeltaM3, fitBetaAfter }`；
   - 局部坐标：以圆心为原点，坡向单位向量 `t`（梯度下降方向），顶点沿坡向投影 `s`，影响权重 `w(d)=1−smoothstep(0,1,d/R)`；高度调整 `Δh = w(d)·(tanβ_target − tanβ_orig)·s`（`s` 为沿坡向坐标，乘 exaggeration 前用真实米），`targetBetaDeg` 先夹到 `[orig−15, orig+15]` 且 `[12, 60]`，`|Δh|` 超过 `0.25×(maxH−minH)` 时整块钳制；圆边 `w=0` 与原地形无缝；圆内重算 `slopeDeg`（中心差分 + 地面间距，与 `terrainField` 同公式）与法线，`fitBetaAfter` 用 5A 同一 `fitSlopeDeg` 对变形后剖面重拟合。
   - 不变量：`targetBetaDeg === origBetaDeg` 时 `positions` 与基线逐字节相等（单测）。
3. 应用链路：`demoBeta` 滑块 `input`（50ms 防抖）→ `deformPatch` → 写回 `terrainMesh.geometry.attributes.position/aSlopeDeg/normal` 并 `needsUpdate=true`、`computeBoundingSphere()`；`applyDemoUniforms()` 与 `updateFsStatsReadout()` 重新统计；剖面图重画；**不回写 DEM 缓存、不改 `fetchedElevationGrid`**；切换选区/网格精度/夸张系数/重建地形 → 丢弃变形、重置 `S.beta`、清空选中态。
4. 恢复：面板「恢复原始地形」按钮把 baseline 写回并还原 `S.beta`；再点其他山体则切换到新坡体（当前变形先恢复原状）。
5. 标注与限制：`index.html` 状态行「已选坡体：中心(经, 纬) · 半径 xx m · 原始 β xx° → 当前 β xx°」，并注明「局部坡体形变为教学演示，非实测地形」；形变只在 CPU 网格上，不触碰坡体圆外的顶点、侧壁（`buildTerrainSidesAndBottom` 不改，允许侧壁与变形后地表有 ≤ 数米缝隙，也可在变形后重建侧壁，按验收视觉决定）。
5b. **卫星贴图口径（v3.1 修正）**：卫星纹理 UV 挂在网格 `vUv` 上，形变只改顶点 y，所以贴图不会整体错位，而是**在形变圆域内沿坡向被纵向拉伸**（坡越陡纹理拉得越长），不再对应真实卫片比例；因此**进入形变时自动切到 `riskMap`（FS 风险图）显示**，并记住用户原来的贴图模式，**恢复原始地形时切回原模式**（默认仍是 `satelliteFs`，不破坏阶段 2 的默认）。留档截图注明「形变演示，riskMap 模式」。
5c. **大模型指令联动**：`window.applyDemoCommand(cmd)`（`demoPanel.js`）收到 `beta` 变化且当前存在选中坡体时，同步触发行变（让「把这块坡变陡」类指令成立）；无选中坡体时只改面板读数不形变。`beta` 仍受滑杆 20–45° 与形变 ±15° 双重钳制。
6. 相机边界：形变后 `minH/maxH` 可能变化；因形变幅度限幅且相机边界基于选区尺寸为主尺度，直接沿用 `updateViewportBounds` 的参数即可（不做额外处理，若夹角被裁再调用一次）。

**改动文件**：新增 `client/js/slopePatch.js` + `client/test/slopePatch.test.mjs`；`client/js/main.js`（保存 baseline、暴露 `window.terrainBaseline`）；`client/js/render3d.js`（选中坡体标记与 A—B 线跟随变形更新）；`client/js/demoPanel.js`（滑块驱动形变、恢复按钮、状态行）；`client/index.html`（状态行与恢复按钮）。

**验收**：选中华山一个坡面，原始 β≈32°，把面板坡角从 32° 拖到 45°：该圆内肉眼可见变陡、`aSlopeDeg` 均值从 ~32° 升到 ~44°（误差 ≤ 2°）、FS<1 占比同步上升（记录改前/改后）；拖回 32° 时几何与 baseline 一致（≤ 1e-4 相对误差）；圆外 300 个顶点坐标最大变化 = 0；点「恢复原始地形」网格完全还原且贴图模式回到进入前的值（默认 `satelliteFs`）；进入形变时自动切 `riskMap`；在 AI 助手输入「把这块坡变陡 5 度」有选中坡体时触发形变、无选中时只改面板；切地形后无残留变形。`npm test` 全过、构建通过。

**论文数据**：三地 × 3 个目标坡角（orig−10 / orig / orig+10）× 三档 k 的 `{origBeta, targetBeta, fitBetaAfter, changedVertices, volumeDeltaM3, fsFailRatioBefore, fsFailRatioAfter}` JSON；每个 case 改前/改后截图；「形态改变 → 安全系数下降」曲线可直接作图。

### 8.3 阶段 5C：降雨粒子落到坡面（原手册阶段 5 之 B，保留）

> **状态（2027-01-02）**：✅ 已验收、合并并推送 `main`（提交 `2b910d8` → 合并提交 `e735356`，分支 `feat/rain-on-slope`）。实现采用新增 `client/js/terrainHeight.js`（按网格三角剖分对实时 `positions` 插值，每帧实时核对地表）+ `client/js/rainField.js`（纯逻辑粒子场：雨强→粒子数/雨层厚度、落地重生、形变后 `refreshGround`）；`rainSystem.js`/`demoPanel.js`/`main.js` 接线。单测 64/64，实测归档 `docs/screenshots/rain-on-slope/`（0/8/25/60 mm/h → 0/1600/5000/12000 粒子，贴地率 100%，统一全局雨层顶面 `topY = maxGroundY + margin + dropHeight`，CPU 更新 0/0.088/0.428/0.775 ms/帧，5B 形变后刷新仍 100%）。

- 现状 `client/js/rainSystem.js` 粒子在包围盒 `(±halfSize, 50~heightRange, ±halfSize)` 均匀随机，不认地表。
- 方案：地形生成后保存可查询的高度网格（复用 5A/5B 的高度数组，按 `(u,v)` 双线性查询即可，不必每帧逐粒子插值，可在粒子重生时查一次）；**高度查询必须读当前 `terrainMesh` 的实时顶点高度（而非 baseline 快照）**，确保 5B 局部形变后粒子仍贴在变形后的坡面上（v3.1 §3.2）；粒子初始与着地重生时 `y = 地面高 + 余量`，`x/z` 限在地形范围内；粒子数/速度随 `S.rainRate` 分档（0/8/25/60 肉眼可分）。
- 改动文件：`client/js/rainSystem.js`、`client/js/main.js`（传高度查询函数）、`client/js/demoPanel.js`（雨强联动已有 `setIntensity` 保留并校核）。
- 验收：抽 100 个粒子 y ≥ 对应地表高比例 = 100%；雨强 0 无粒子；三档密度/速度肉眼可分；播完雨停粒子消失。

### 8.4 阶段 6（新增）：三维植被小树（用户想法②）

> **状态（2027-01-02）**：✅ 已合并 `main`（`353ff09` → merge `47d8af5`，含验收修订；尚未推送远端）。单测 **72/72**（`vegetation3d.test.mjs` 8 条圆域测试）、`npm run build` 通过。真实 Terrarium DEM 泰山（5000 m、`gridSize=128`、`exag=1.5`）实测：未选中 `actualCount=0`；选中 `(0.5,0.5)`、半径 15%（圆心 `(0,0)`、`radiusWorld=750`、`fitBetaRaw≈3.94°`）→ 圆内 `maxCount = candidateSites = 38`，veg 0/30/60/100 → **0/11/23/38** 棵（单球/双球 0+0 / 6+5 / 12+11 / 19+19），最远树距/圆半径 = 0/0.8964/0.9425/0.9463（全部 <0.96 在圆内）；全部可见树贴地最大误差 **≤0.000086** 世界单位（Float32 矩阵舍入精度）；树点最大坡度 29.72°/29.94°/30.67°（均 <50°）；draw call **23→25（树贡献 +2，veg=0 为 0）**；`setVegetation3D` 切换 ≤0.0008 ms；硬件 GPU（ANGLE D3D11，AMD Radeon）30% 圆（150 棵上限）四档 0/45/90/150 棵帧率 **164.2–165.5 fps**（远超 ≥50 fps，SwiftShader 约 10–12 fps 作参考）；两个 mesh `raycast` 均禁用，默认射线会命中 2 个实例而业务命中 0，真实鼠标点击 (1210,741) 后成功改选新坡体、新圆内重新长出 38 棵；5B 形变（(0.5,0.5) 半径 25%，圆内 104 棵，β 3.44°→15.4°）后 **102/104** 棵移位（|Δy|>2，maxDy 506.77），贴地误差最大 0.000154、x/z 漂移 0、`rebuildCount` 不变（298→298，不重抽站点），恢复后 `maxDiffToBeforeY=0`；改 4000 m 重建后无选中 0 棵，再选 15% 圆 veg=30 → 11 棵（6+5）贴地 0.000112。归档见 `docs/screenshots/veg-instancing/README.md` 与 `metrics/s6-results.json`。

**目标**：植被滑杆从「只改 `uSoilC` 和 2D 小树图标」变成「选中的 A—B 圆形坡体上长出一片随覆盖率增减、树冠形态有变化的低多边形树」。

**方案**（已按验收修订落地）：

1. 新增 `client/js/vegetation3d.js`：
   - 纯函数 `vegetationMaxCountForRadius(radiusPct, maxTotal=150) = clamp(round(150*(r/0.30)^2), min(4,150), 150)`（30%→150、25%→104、15%→38、10%→17、5%→4、r≤0→0）；`circleCandidateSite(index, cx, cz, radiusWorld, size=5000)` 单位圆盘 Halton(2,3)+抖动、半径 `R*0.96*sqrt(a)`；`sampleCircleTreeSites({gridSize,size,cx,cz,radiusWorld,maxCount,slopeArray,maxSlopeDeg,marginUV})` 候选池 `maxCount*4`，跳过出地形边界与双线性 `aSlopeDeg>50°` 的陡壁点；`treeShapeForIndex(i)`（偶 single、奇 two）、`vegetationShapeCounts(T)`（`{single:ceil(T/2), two:floor(T/2)}`）、`vegetationTreeCount(vegPct,maxCount)`；`computeTreeTransforms` 输出含 `shape`；`writeTreeMatrices` 偶站写单球 mesh、奇站写双球 mesh。`y` 取当前网格视觉高度（已含 exaggeration，不再重复乘）。
   - 渲染：两个 `InstancedMesh`（容量各 75）`vegetationTrees3D`（单球冠 `SphereGeometry(0.017*size,7,5)`）与 `vegetationTrees3DTwoSphere`（双球冠 `0.0155*size` + 偏移重叠 `0.0112*size`），树干共用（圆柱 6 边、`trunkH=0.011*size`、`trunkR=0.0032*size`、下沉 `0.0025*size`）；非索引几何逐面算法线，顶点色树干/树冠；`MeshLambertMaterial({vertexColors:true})`；`frustumCulled=false`、`raycast=()=>{}`。
   - 接口：`window.initVegetation3D(scene)`、`window.rebuildVegetation3D(terrainMesh, exaggeration)`（读 `window.getPatchSelection()` 的圆域重采样站点并写两份矩阵）、`window.refreshVegetation3D()`（圆域未变时只按当前三角面重写 y）、`window.setVegetation3D(vegPct)`（只改两 mesh 的 `count/visible`，零重建）、`window.getVegetationStats()`（含 `countSingle/countTwo/circle/maxCount/candidateSites/drawCallContribution/maxSlopeOnTreesDeg`）。
2. 联动：`demoPanel.js::render` 调 `window.setVegetation3D(S.veg)`；`main.js` 地形生成后调 `rebuildVegetation3D`；`demoPanel.js` 在 `selectPatchAtUV`（选点）、`clearPatchSelection`（清选）、`patchRadius` input 三处调 `window.rebuildVegetation3D?.()`，`writeMeshArrays` 在 5B 形变/恢复时调 `refreshVegetation3D`。
3. 暂不做（加分项）：失稳后树倾斜/倒伏；仅在圆内按坡度排除已生效，不做按植被类型替换树种。

**改动文件**：新增 `client/js/vegetation3d.js` + `client/test/vegetation3d.test.mjs`（测试纯函数部分）；`client/js/main.js`（初始化/重建）；`client/js/demoPanel.js`（密度联动）；`client/index.html`（不改 DOM id，必要时只加一句图例说明）。

**验收**：未选中坡体无树；选中 A—B 坡体后，veg 0/30/60/100 四档截图，15% 圆内可见树 0/11/23/38 棵（30% 圆 0/45/90/150），全部落在圆内（最远 <0.96R）且贴地（误差 <2×10⁻⁴ 世界单位）；单球冠与双球重叠冠两类树形清晰可辨；拖滑杆瞬时生效不卡顿（更新耗时 < 1 ms，硬件 GPU 帧率 ≥ 50 fps）；360° 旋转相机树不悬空；点击地形不被树挡住；5B 形变后 104 棵树重贴新地表（x/z 不漂移、不重抽站点），恢复后完全复原。

**论文数据**：四档截图 + 两类树形近景 + 形变前后截图；`metrics` JSON：`{vegPct, expectedCount, actualCount, countSingle, countTwo, inCircleAll, maxDistRatioToRadius, maxCountInCircle, candidateSites, groundErrorMax, updateMs, fps, drawCalls}`。

### 8.5 阶段 9（新增）：左侧功能栏拆为可拖动浮动面板（用户想法③）

**现状**：`#appContainer{display:flex}` + `#sidebar{width:380px;overflow-y:auto}` + `#sidebarResizer`，3D 视口被固定挤占左侧 380px；4 个区块（选址与地形 / 滑坡机理演示 / AI 模拟助手 / 视图细节设置）都是 sidebar 内子节点，折叠用 `toggleMenu()`。

**目标**：三维视口铺满全屏；4 个区块变成可自由拖动、折叠、可记忆位置的半透明浮动卡片，悬在 3D 上层；提供「重置布局」；小屏回退为抽屉。**只改布局与交互，不改现有深色配色和控件样式**（v3.1 §3.3 已确认：配色改版方案否决删除，B/C 配色一并不要）。

**方案**：

1. **结构（`index.html`）**：`#sidebar` 改为 `position:fixed; inset:0; width:auto; background:none; padding:0; pointer-events:none; overflow:visible;`（保留 id，内部不再做整列滚动）；4 个 `.collapsible-menu` 加统一类 `floating-panel` 并挂 `data-panel="site|demo|ai|view"`；每个面板头部统一为 `.panel-header`（标题 + 折叠按钮 + 拖动手柄图标）；`#sidebarResizer` 移除；页面左下或顶部加轻量按钮「重置面板布局」。
2. **默认位置（CSS 变量 `--px/--py` 或 left/top，面板宽 340–360px）**：
   - `site`（选址与地形）：左上 `left:16px; top:16px`；
   - `demo`（滑坡机理演示）：`site` 下方 `left:16px; top: 430px`，高度超出时面板 `max-height: calc(100vh - 40px); overflow-y:auto`；
   - `ai`（AI 模拟助手）：右上 `right:16px; top:16px`；
   - `view`（视图细节设置）：右上、AI 下方（默认折叠，`top: 330px`）；
   - `#measurementPanel`（局部区域概况）维持右下（已是绝对定位 info-panel），不改。
3. **拖动与记忆（新增 `client/js/panelLayout.js`）**：
   - 纯逻辑函数：`clampPanelPosition(x, y, w, h, vw, vh)`（至少保留标题栏 60×28px 在视口内）、`serializeLayout(panels)`/`deserializeLayout(json, version)`（schema `{v:1, panels:{site:{x,y,collapsed},...}}`）——可单测；
   - 事件：`.panel-header` `pointerdown` → `setPointerCapture` → `pointermove` 更新位置 → `pointerup` 存 `localStorage`；`pointerdown` 阻止默认与冒泡（OrbitControls 绑定在 `renderer.domElement`，面板在其上层不冒泡到 canvas，本就不会触发，仍显式 `stopPropagation` 更稳）；折叠状态变化也写 `localStorage`；双击标题栏复位该面板；点「重置布局」清 `localStorage` 并回默认。
   - 面板 `z-index`：`pointerdown` 时设置 `zIndex = ++maxZ`，当前激活面板位于最上层。
4. **兼容细节**：
   - `toggleMenu(headerEl)` 保留（只切 `active` 类，CSS 沿用现有 `.menu-content`/`.active` 显隐），折叠后同步写 `collapsed` 状态；
   - `#leafletMap` 位于浮动面板内：面板首帧定位完成后调 `window.mapInstance?.invalidateSize()`（`map2d.js` 若没暴露实例需补 `window.mapInstance = map`）；
   - 面板拖动中不会让 3D 画布触发 `click` 测高：面板本身覆盖画布时 `click` 事件目标为面板而非 canvas，无需额外处理；
   - 窄屏（`@media (max-width: 900px)`）：面板改为底部可滚动抽屉或固定全宽底栏，不做自由拖动，保证手机/小窗口可用；
   - `demoSection`/`demoChart` canvas 的 `width/height` 属性保持 640/400、300 逻辑像素，CSS `w-full` 自适应（面板固定宽，不做 resize handle，避免拉宽后 canvas 拉伸模糊）。
5. **改动文件**：`client/index.html`、`client/css/style.css`、新增 `client/js/panelLayout.js` + `client/test/panelLayout.test.mjs`、`client/js/main.js`（引入 `panelLayout.js` 并初始化、暴露 `mapInstance`）、`client/js/map2d.js`（暴露 `mapInstance` 供 `invalidateSize`）。

**验收**：4 个面板均可用鼠标拖动、折叠、展开；刷新后位置/折叠状态恢复；点「重置布局」回默认；拖动期间相机不旋转、小地图正常；3D 视口可视面积从固定 380px 挤压后的 ≈ 视口宽度−380 变为 100%（截图对比）；`npm test` 全过（clamp/serialize 逻辑有单测）。

**论文数据**：默认布局 vs 拖开后截图；`{viewport3DWidthRatioBefore, After, dragFrameMs, panelsCount}` JSON。

### 8.6 技术风险与边界（先写在计划里，避免返工）

| 风险 | 影响 | 对策 |
|---|---|---|
| 局部形变造成地表与侧壁缝隙 | 斜视可见 ~数米缝 | 形变限幅 ±15° 且权重边界 w=0；验收时若明显，再在形变后调用 `buildTerrainSidesAndBottom` 重建侧壁（不改其接口） |
| 形变后 `minH/maxH` 与等高线标注不匹配 | 等高线/Sprite 偏移 | 形变幅度受限，先沿用现有标注；若穿地则触发一次等值线重算（`renderContourLabels` 已有） |
| 树挡 3D 点击/射线 | 测高与 5A 选点失效 | `instancedMesh.raycast = () => {}`；Raycaster 只测 `terrainMesh` |
| 浮动面板 `position:fixed` 与 Leaflet/Three 尺寸 | 小地图灰块、canvas 模糊 | 面板宽度固定、`invalidateSize()`、canvas 逻辑像素固定 CSS 缩放；3D 视口铺满后 `onWindowResize` 已有处理 |
| 阶段 4 未提交 + 新阶段并行 | diff 混叠、回退困难 | 先验收提交阶段 4 并合并 main，再切各阶段分支（第 5 节顺序） |
| 冗余旧代码（`render3d.js` 还留有旧版 `loadSatelliteTexture` 与旧 `generate3DTerrain` 片段，`main.js` 的 `window.generate3DTerrain` 覆盖后已成死代码） | 5A 改 `onCanvasClick`/5B 改 mesh 时容易改错位置 | 5A/5B 开工前先确认实际生效链路是 `main.js`（符号搜索确认无引用后再决定是否顺手删除死代码，单独一次 commit） |

---

## 9. 未完成任务排序、依赖与分支（一页看清；2026-12-30 二次更新）

```
[立即] 轮换 DeepSeek key（js/config.local.js）+ git worktree b9cfbbc 复测阶段1改前基线
   │
阶段4 验收提交 (feat/fs-calibration) + 归档桌面 s4/s8/fuji-sat 截图
   └─► 阶段10 免费大模型 GLM主+DeepSeek兜底 (feat/llm-provider-fallback)   ← server-only，紧随 4
          └─► 5A 坡体点选+AB剖面+代表坡角 (feat/patch-profile)          ← 用户想法① 前半，合并原 A′/D
                 └─► 5B 局部坡体形变 (feat/patch-deform)                 ← 用户想法① 核心，含 LLM 指令联动
                        └─► 5C 雨粒子落坡面 (feat/rain-on-slope)          ← 原 B（读当前 mesh 高度）
                               └─► 阶段6 三维植被小树 (feat/veg-instancing) ← 用户想法②（形变后重贴地）
                                      └─► 阶段7 失稳冻结 (fix/fs-freeze-after-failure)
                                             └─► 阶段12 对比模式双曲线 (feat/compare-mode)  ← 必须在 7 之后
                                                    └─► 阶段9 浮动面板 (feat/floating-panels) ← 用户想法③，最后做
                                                           └─► 阶段11 安全收尾 (chore/proxy-security) + 阶段13 模型说明面板 (feat/model-notes-panel) ← 答辩前
可选：岩层侧壁 AI 分层（未立项）、专题图层（坡度/坡向 shader 模式）
```

**执行顺序表（编号与执行序不同，按此表为准）**：

| 执行序 | 阶段 | 分支 | 前置 |
|---|---|---|---|
| 0 | 立即项（key 轮换 + 阶段 1 基线复测） | — | 无 |
| 1 | 4 验收提交 + 归档 | `feat/fs-calibration`（既有） | 用户验收 |
| 2 | 10 免费大模型 | `feat/llm-provider-fallback` | 4 合并 main |
| 3 | 5A | `feat/patch-profile` | 同上 |
| 4 | 5B | `feat/patch-deform` | 5A |
| 5 | 5C | `feat/rain-on-slope` | 5B 高度查询 |
| 6 | 6 植被小树 | `feat/veg-instancing` | 5C 同源采样 |
| 7 | 7 失稳冻结 | `fix/fs-freeze-after-failure` | 独立 |
| 8 | 12 对比模式 | `feat/compare-mode` | **阶段 7** |
| 9 | 9 浮动面板 | `feat/floating-panels` | 5A–6、12 的侧栏控件已完成 |
| 10 | 11 限流/CORS + 13 公式面板 | `chore/proxy-security`、`feat/model-notes-panel` | 答辩前 |

- **为什么 10 紧跟 4**：`server/src/routes/proxy.js` 目前是 DeepSeek 单供应商直连、无鉴权无限流；答辩当天余额/欠费是真实风险，且 10 只改 server + `.env`，与任何前端阶段零冲突，越早验证零计费越好（v3.1 §2.1 原写“越早越好”但排在第 7 位，本表已改正）。
- **为什么 12 必须在 7 之后**：阶段 7 改 `simulateSlope` 失稳后的 FS 序列（冻结），12 的双曲线依赖最终序列；反过来做要返工。
- **为什么 9 最后**：容器级重构（4 个区块变 `floating-panel`），若早做，5A/5B/6/12 的侧栏控件都要重排。
- **为什么 key 轮换是立即项而不是阶段 11**：公开仓库的旧提交里确实存在过 key（`537a53c 修复api泄露` 之前 `js/config.js` 里的旧 key），删文件不会从 git 历史消失；本机还有 `.env` 当前 key 与无引用的 `js/config.local.js` 旧 key。轮换 5 分钟即可，不该等答辩前。
- **每阶段开工前**：从最新 `main` 切独立分支；先读本计划对应小节与手册对应阶段提示词；只改本阶段范围；`cd client && npm test && npm run build`；无头 Chrome 实测截图与指标；汇报后等用户验收再 commit。

---

## 10. 论文实验数据留档规范（为论文实验章节统一口径）

从现在起每个阶段完成时按以下规范归档，**不要只把截图留在个人桌面**：

1. **目录**：`docs/screenshots/<阶段名>/`（如 `docs/screenshots/fs-calibration/`、`docs/screenshots/patch-profile/`、`docs/screenshots/patch-deform/`、`docs/screenshots/veg-instancing/`、`docs/screenshots/floating-panels/`），每个目录包含：`before-*.png`、`after-*.png`（每个地区/档位各一张，命名带 site/参数）、`metrics/*.json`（原始数值）、`README.md`（目的、统一参数、一句结论、对应 commit）。
2. **统一实验参数（三地对比口径）**：选区平面范围 `meshSize=5000`、`gridSize=128`、`exaggeration=1.5`、默认场景 `residual`（残积土）、贴图方式按阶段需要（FS 图用 `riskMap`，卫星对比用 `satelliteFs`）；统一斜视机位：距离 9000、方向 `(0.72, 0.78, 1.0)` 归一化、`target=(0, (minH+maxH)×0.45, 0)`；三地坐标：泰山 `(117.10, 36.25)`、华山 `(110.0833, 34.4833)`、富士山 `(138.7275, 35.3606)`。
3. **各阶段必须留存的量化指标**（JSON 顶层必须写 `phase`、`gitCommit`、`date`、`params`，并追加环境字段 `nodeVersion`、`browserVersion`、`offlineOrFallback`（是否离线/降级模式）、`demSource`（截图时 DEM 来自 Terrarium 还是回退源）；v3.1 §4 补强）：

| 阶段 | 指标 | 已有 / 待采集 |
|---|---|---|
| 阶段 1 坡度尺度 | 三地初始 `FS<1` 顶点面积占比（改前/改后）、`aSlopeDeg` P50/P90/P99 | 改前数据：**用 `git worktree` 检出 `b9cfbbc` 重跑同一测量脚本**得可复现基线，写入 `docs/screenshots/demo-polish/metrics/stage1-baseline.json`（不凭记忆）；改后已有（阶段 4 预检在 `s4-experiment-results.json`） |
| 阶段 2 卫星对齐 | 地标（富士山顶雪顶/河口湖、泰山主峰）对齐偏差像素、是否镜像 | 已有截图（`Desktop\65sgq\fuji-sat-final-*.png`），待归档 |
| 阶段 3 地形光滑 | 重建耗时（DEM/几何/总计）、高程峰值、改前/改后截图 | `docs/screenshots/demo-polish/metrics/stage3-{baseline,after}.json` |
| 阶段 4 FS 标定 | 三地 × k(0/0.01/0.02) × 时段(初始/12h/22h) 的 `FS<1` 占比、minFs；基岩掩膜影响（1600m 选区） | `C:\Users\qi\Desktop\65sgq\s4-experiment-results.json`、`s4-bedrock-check.json` + `s4-*.png`（**待验收后归档到 `docs/screenshots/fs-calibration/`**） |
| 相机边界 | 最远视距、地形占视口高度比、远裁剪面 | `docs/screenshots/demo-polish/metrics/camera-bounds-after.json` |
| 等高线标注 | 改前（方框遮字/穿地闪烁）/改后（透明描边+遮挡淡出）截图 | `Desktop\65sgq\s8-label-*.png`，待归档 |
| 阶段 5A 坡体剖面 | 三地选中点 `{elev, slopeDeg, aspect, fitBeta, p70, p90, profileLength}`、剖面 64 点高程 | 待采集 |
| 阶段 5B 局部形变 | 三地 × 目标坡角(orig∓10°) × k 三档：`fitBetaAfter`、`changedVertices`、`volumeDeltaM3`、`FS<1` 占比改前/改后、圆外顶点最大位移（应为 0） | ✅ 已采集归档：`docs/screenshots/patch-deform/metrics/s5b-results.json`（5% 坡体半径，圆外位移均 0，还原顶点差 0，详见目录 README） |
| 阶段 5C 雨粒子 | 雨强 0/8/25/60 的粒子数、贴地率（y≥地表 100%）、帧率 | ✅ 已采集并合并（`docs/screenshots/rain-on-slope/metrics/s5c-results.json`，merge `e735356`）：0/8/25/60 → 0/1600/5000/12000 粒子，贴地率 100%、范围率 100%，CPU 更新 0/0.088/0.428/0.775 ms/帧；5B 形变（5% 半径 22.27°→32.3°）后 groundRate 100%、恢复后 100% |
| 阶段 6 植被小树 | 未选中/选中圆内四档 `actualCount`（含单球/双球）、`maxDistRatioToRadius`、`groundErrorMax`、`updateMs`、`drawCalls`、fps | ✅ 已采集（`docs/screenshots/veg-instancing/metrics/s6-results.json`，`demSource=terrarium`，**圆域修订版**）：未选中 0 棵；选中 (0.5,0.5) 半径 15% → 圆内上限 38 棵，veg 0/30/60/100 → **0/11/23/38**（单球/双球 0+0 / 6+5 / 12+11 / 19+19），全部在圆内（最远 0.9463R），贴地误差 ≤0.000086（Float32 精度），`setVegetation3D` ≤0.0008 ms，drawCalls 23/25/25/25（树贡献 0/+2），硬件 GPU（D3D11）30% 圆 0/45/90/150 棵 fps = 164.2/165.5/165.4/165.5；5B 形变（25% 圆 104 棵）102 棵移位全部贴地、x/z 漂移 0、站点不重抽（rebuildCount 298→298）、恢复完全复原；4000 m 重建后无选中 0 棵、再选 15% 圆 veg=30 → 11 棵贴地正常 |
| 阶段 7 失稳冻结 | failT、失稳后 `max|fs(t)−fs(failT)|`（应=0）、小雨场景雨停后 FS 回升值（应 >0） | ✅ 已采集（`docs/screenshots/fs-freeze-after-failure/metrics/s7-results.json`，`demSource=terrarium`）：默认 25mm/h 剧情 `failT=17.0h`（与改前一致）、`fsAtFail=0.9994`（m=0.7335、u=18.112），失稳后 551/721 点 `failed=true` 且 `fs/m/u` 最大漂移均 **0**（24h/48h/72h FS 全为 0.9994，不再回升）；8mm/h 小雨 `failT=null`，24h→48h→72h FS = 1.1599→1.1699→1.1794（回升 +0.0195）；面板播放自动停在 17.0h（FS 大数字 0.999 / 已失稳 / 「已于 17.0 小时失稳（曲线已冻结）」/ 按钮「▶ 重新播放」/ 雨粒子停），再点播放从 0 重播；5 张截图；`consoleErrors=0` |
| 阶段 9 浮动面板 | 3D 视口宽度占比（改前 ≈ `(W−380)/W`，改后 100%）、拖拽帧耗时、面板数 4、布局记忆命中 | 待采集 |
| 阶段 10 免费大模型 | 三条答辩指令日志 `provider=zhipu`、智谱控制台计费=0；改错 key 自动切 DeepSeek；断网走本地规则；可选 50 条指令字段级解析准确率 GLM vs DeepSeek（需固定标注集：指令文本 + 期望字段） | 待采集 |
| 阶段 11 安全收尾 | 限流触发阈值与 429 返回、CORS 仅 localhost 验证、key 轮换记录（时间，不写 key） | 待采集 |
| 阶段 12 对比模式 | 两组方案 `{params, fsCurve, failT}` 双曲线图、「无植被 vs 有植被」失稳时刻差 | 待采集 |
| 阶段 13 公式面板 | 界面截图 + 出处清单（可核查文献，不编造）、教学约定标注 | 待采集 |

4. **写作口径**：论文「实验与结果」一节按「同一指标改前 → 改后 → 提升幅度」写，指标来自上表 JSON，不凭截图目测；截图只作定性佐证（并在图注写明统一参数与机位）。
5. **归档前自查**：截图必须是**加载遮罩关闭后**的画面（无半透明遮罩）；JSON 中不得含 token 等敏感信息。

---

## 11. 修订补充（v3.1 审查并入版，2026-12-30）

> 来源：用户提交的《计划书 v3.1 修订补充（2026-12-30 豆包审查）》；已对照仓库逐条核对事实后按审查修正意见并入本节（排期矛盾已统一、阶段 11 事实已核、对比模式工作量已补全、5B 贴图表述已改精确）。**本节为最终口径，与第 5、9 节一致。**

### 11.1 阶段 10：免费大模型接入（执行序 2，`feat/llm-provider-fallback`）

> **2026-12-30 实际落地更新**：主供应商已确定为**腾讯云 TokenHub 混元**（OpenAI 兼容接口 `https://tokenhub.tencentmaas.com/v1/chat/completions`，模型 `hy4-flash`，env `HUNYUAN_API_KEY` / `HUNYUAN_BASE_URL` / `HUNYUAN_MODEL`），DeepSeek 作为兜底（已实现 `server/src/services/llmService.js` 多供应商顺序调用 + 400 去 `response_format` 重试 + 超时；新增 `server/test/llmService.test.mjs` 9 条，`npm test` 20/20 通过；实测 `/api/proxy/ai` 返回 `provider=hunyuan model=hy4-flash`）。尚未提交，验收后按分支 `feat/hunyuan-llm` 提交。原“智谱 GLM”方案仅作备选保留。

- **现状（已核实）**：`server/src/routes/proxy.js` 为 DeepSeek 单供应商直连 `https://api.deepseek.com/chat/completions`，`model:'deepseek-chat'`，`response_format:{type:'json_object'}`，systemPrompts 覆盖 `geo/eco/command/explain`；仅 `router.post('/ai')`，无鉴权限流。`server/src/config/index.js` 读 `process.env.DEEPSEEK_API_KEY / TDT_TK / PORT`，`dotenv.config({path: root/.env})`。
- **目标链路**：智谱 GLM 免费模型为主 → DeepSeek 兜底 → 前端本地规则最后兜底。只改 `server/src/routes/proxy.js`、`server/src/config/index.js`（如有需要）与 `.env`，**不碰 3D 与 DOM**。
- **实现要点**：
  1. provider 抽象 `chatWithFallback(messages, opts)`：1) 智谱（`ZHIPU_API_KEY`，模型 ID 以智谱控制台实际 model 名为准，如 `glm-4.7-flash`；先确认该模型支持 `response_format` JSON 模式与免费额度/限流）；2) 超时/401/限流/欠费/非 JSON → 自动切 DeepSeek（保留现有 key 与原逻辑）；3) 仍失败 → 返回 `{ fallback: true, error }`，前端走现有本地规则解析。
  2. 记录日志字段 `provider`（`zhipu`/`deepseek`/`local`），**不打印 key 与全文**。
  3. 服务层可 mock `fetch` 的单测（新增 `server/test/` 或 `server/src/routes/proxy.test.mjs`，按现有 server 测试器具接入；若 server 无测试运行器则用 node:test）。
  4. 关键超时：单 provider 超时 12–15 s，预留总超时 25 s 内，避免答辩卡顿。
- **验收**：三条答辩指令（选地区/改参数/问原理）日志显示 `provider=zhipu` 且智谱控制台计费为 0；故意改错智谱 key → 自动切 DeepSeek 成功；断网 → 走本地规则仍可出结果；`npm test`（client + server 若有）通过、`npm run build` 通过。
- **论文数据**：可选 50 条自然语言指令字段级解析准确率对比（GLM vs DeepSeek），**先定固定标注集**（指令文本 + 期望字段 + 判定口径），否则不可复现；记录到第 10 节规范目录。

### 11.2 阶段 11：安全收尾（执行序 10，`chore/proxy-security`）+ 立即项

**立即项（不等任何阶段，用户本人做，约 5 分钟）**：

1. **轮换 DeepSeek key**：原因与步骤已核实——**git 历史中存在曾提交进 `js/config.js` 的旧 key（`537a53c 修复api泄露` 之前）**，公开仓库克隆者可从历史取出；本机根目录 `.env` 是当前生效 key；未入库的 `js/config.local.js` 含无代码引用的旧 key。做法：DeepSeek 控制台删除旧 key → 新建 key 写入根目录 `.env` 的 `DEEPSEEK_API_KEY` → 删除 `js/config.local.js`。文档不写 key 内容。
2. **复测阶段 1 改前基线**：用 `git worktree add ../tas-baseline b9cfbbc` 检出阶段 1 之前的版本，装依赖后跑同一套三地测量脚本，得出可复现的「改前 FS<1 占比」写入 `docs/screenshots/demo-polish/metrics/stage1-baseline.json`（不要凭记忆填数）。

**阶段 11 本体（答辩前，在阶段 9 之后做）**：

- `/api/proxy/ai` 加基于 IP 的简单限流（如 30 req/min/IP，超限 429）+ CORS 只允许 `http://localhost:*` / `127.0.0.1:*`（前端内嵌共享 token 防不住刷，本地演示按 IP 限流更实际）。
- 验收：限流阈值触发返回 429；仅 localhost CORS；key 轮换记录（只记时间不记 key）。
- 不再重复“轮换 key”（已在立即项完成）。

### 11.3 阶段 12：对比模式（执行序 8，`feat/compare-mode`，**必须排在阶段 7 之后**）

- **目标**：回答「如果植被全没了呢」这类问题——保存方案 A（有植被）与方案 B（无植被）两次 run 的 `{params, fsCurve, failT}`，曲线图双线叠加并显示失稳时刻差。
- **现状（已核实）**：`docs/superpowers/specs/2026-12-27-landslide-demo-design.md` 第 106/111 行 command schema 有 `"compare": null` 字段，142/167 行为二期候选；但 `server/src/routes/proxy.js` 的 command 系统提示词与 `client/js/commandParser.js` 目前**都没有 compare 支持**（已 grep 确认），`demoPanel.js::drawChart` 是单曲线单 series。
- **全链路改动（比“保存两次 run 画双线”多 3 处）**：
  1. `proxy.js` command prompt 增 `compare` 输出约束（第二组参数 schema 与校验）；
  2. `commandParser.js` 识别对比类自然语言指令（「如果…会怎样/对比/没有植被」），校验并输出第二组参数；
  3. `llmPanel.js` → `window.applyDemoCommand(cmd)` 接入 compare 分支；
  4. `demoPanel.js` 保存两次 run 的 `{params, fsCurve, failT}`，`drawChart` 支持双 series 叠加与图例、失稳时刻标注；3D 不动。
- **验收**：「如果植被全没了呢」→ 同一坐标系出两条 FS 曲线（蓝/橙），标注各自 failT 与差值；与分别手动跑两遍结果一致；`npm test`、`npm run build` 通过。
- **论文数据**：双曲线图截图 + `{a:{params,failT}, b:{params,failT}, deltaFailT}` JSON。
- 可选搭车：专题图层（坡度/坡向 shader 模式，`aSlopeDeg` 现成、成本低）。

### 11.4 阶段 13：模型说明 / 公式出处面板（执行序 10，`feat/model-notes-panel`，答辩前）

- **内容**：无限边坡安全系数公式及**可核查经典出处**（如 Taylor 1948、Skempton & DeLory 1957 或通用土力学教材；不要编文献）；场景参数为教学典型量级；模糊映射表（如「暴雨≈25 mm/h」**注明是教学约定，非气象标准**）；「本系统为教学演示，非工程预测」边界声明。
- **做法**：参考 geo-sandbox 的「公式与出处」单一真源做法（**只借想法不抄代码**，其许可证含 NO CLAUDE 条款）；面板为静态信息面板，不改模型计算。
- **验收**：面板可见公式、出处、映射表与边界声明；截图留档。

### 11.5 已有阶段补充细节（已改写进 8.2 / 8.3 / 8.4 / 8.5）

- **5B 形变科学口径**：明确是「代表坡面的等效倾斜演示」非实测地形；卫星纹理 UV 随网格，形变只作用于顶点 y → **纹理在形变区沿坡向被纵向拉伸**（不是整体错位）；进入形变自动切 `riskMap` 并记住原模式，恢复后切回原模式（默认仍 `satelliteFs`）；形变截图注明 riskMap 模式。
- **5B 大模型联动**：`applyDemoCommand` 收到 `beta` 且存在选中坡体 → 同步触发形变；无选中只改面板。
- **5C / 阶段 6 读当前 mesh**：雨粒子与树的 y 取**当前 `terrainMesh` 顶点高度**而非 baseline；5B 形变结束/恢复后调用 `refreshVegetation3D()`（只按实时三角面重算树高矩阵、不重新抽点，已落地实现）重贴地，选区/地形重新生成时调 `rebuildVegetation3D`；阶段 6 的「仅选中坡体长树」已按验收修订**改为唯一模式**（不选中不长树，圆心 = 选中点、半径 = `patchRadius% × size`，与 A—B 圆环同口径），树冠为单球与双球重叠两类交替。
- **阶段 9 只改布局**：测绘风配色改版已否决删除（v3.1 §3.3 已确认），只做全屏 3D + 4 个可拖动折叠面板 + 布局记忆/重置，不动配色与控件样式。
- **编号**：不改编号（手册已引用）；执行顺序以第 9 节执行顺序表与 11.6 为准。

### 11.6 修订后总排期表（一页，与第 5/9 节一致）

| 执行序 | 阶段 | 状态 | 分支 | 前置/说明 |
|---|---|---|---|---|
| 0 | 立即项：key 轮换 + 阶段 1 改前基线复测 | ✅ 已完成 | — | 基线数据见 `stage1-baseline.json`；旧 key 残留已删 |
| 1 | 阶段 4 FS 标定 | ✅ 已合并 | `feat/fs-calibration` | `760b467`，归档在 `docs/screenshots/fs-calibration/` |
| 2 | 阶段 10 混元大模型 | ✅ 已合并 | `feat/hunyuan-llm` | `70ffd60`（合并 `760b467`）；原智谱方案备选 |
| 3 | 阶段 5A 坡体剖面 | ✅ 已合并 | `feat/patch-profile` | `caf9006`；含 FS 曲线量程/坡面 β 联动/读数口径 |
| 4 | 阶段 5B 局部形变 | ✅ 已合并 | `feat/patch-deform` | 合并 `4283ef1`；含 LLM 指令联动、形变切 riskMap；滑杆按原始 β 自适应量程 ±15°、形变下限 min(orig,2°)；单测 53/53 |
| 5 | 阶段 5C 雨粒子 | ✅ 已合并 | `feat/rain-on-slope` | 提交 `2b910d8` → merge `e735356`（已推送）；读当前 mesh 实时高度（`terrainHeight.js` + `rainField.js`）；四档雨强实测贴地率 100%、5B 形变后仍贴地；统一全局雨层顶面；单测 64/64，归档 `docs/screenshots/rain-on-slope/` |
| 6 | 阶段 6 植被小树 | ✅ 已合并 | `feat/veg-instancing` | 提交 `353ff09` → merge `47d8af5`（未推送）；圆域修订版：两个 InstancedMesh（单球冠 / 双球重叠冠交替，draw call 仅 +2），**仅在选中 A—B 圆形坡体内显示**（未选中 0 棵）、圆半径平方缩放的棵数上限（15%→38、25%→104、30%→150）、veg 0/30/60/100 → 圆内 0/11/23/38、>50° 不长树、不挡点击、形变后重贴地不重抽站点（`refreshVegetation3D`）；单测 72/72，硬件 GPU 164.2–165.5 fps，归档 `docs/screenshots/veg-instancing/` |
| 7 | 阶段 7 失稳冻结 | 🟡 已实现待验收 | `fix/fs-freeze-after-failure` | 首次 `fs<1` 定格（fs/m/u 冻结 + `failed` 标记）、失稳段红色水平虚线 +「已失稳 17.0h」+ 红点/竖虚线、播放自动停在 failT 且雨粒子清空、再点播放从 0 重播、8mm/h 小雨仍回升；单测 75/75，归档 `docs/screenshots/fs-freeze-after-failure/` |
| 8 | 阶段 12 对比模式 | ⬜ | `feat/compare-mode` | **必须在 7 之后**；commandParser 链路要补 |
| 9 | 阶段 9 浮动面板 | ⬜ | `feat/floating-panels` | 只改布局，最后做 |
| 10 | 阶段 11 限流/CORS + 阶段 13 公式面板 | ⬜ | `chore/proxy-security`、`feat/model-notes-panel` | 答辩前；key 轮换已在 0 完成 |
| 可选 | 岩层侧壁 AI 分层 / 专题图层（坡度/坡向） | — | — | 有余力再做；专题图层可搭 12 |

### 11.7 暂缓项（维持不变）

TWI 沟谷汇水（DEM 分辨率不足）、坡向蒸发耦合（系数主观）、2D 选区边框随 FS 变色（非重点）。阶段性暂缓原因沿用 8.6 与手册阶段 5 的说明，不再重复讨论。
