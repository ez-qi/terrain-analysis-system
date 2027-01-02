# 阶段 6 三维植被小树：实验数据与截图归档（已合并 main：`47d8af5`）

> **2027-01-02 验收修订**：按用户意见，「植被覆盖」**不再铺满全地形**，**仅在用户选中 A—B 圆形坡体范围内显示**；树冠外形拆为**单球形树冠**与**两个球形重叠树冠**两类交替出现，避免树形单调。下方全部数据与截图均为修订后（圆域版）重跑结果；旧版（全地形 150 棵锥形树）数据已作废。

- 分支：`feat/veg-instancing`（提交 `353ff09` → 合并 `main` `47d8af5`；实测时阶段 6 代码在工作区未提交，`gitDirty: true`）
- 实测日期：2027-01-02；Node v22.23.2；无头 Chrome / 159.0.8154.113（CDP 驱动，桌面 1440×900）
- 数据源：泰山在线 **Terrarium DEM**（SRTM 高程瓦片，`demSource = "terrarium"`），未回退程序化地形
- 单测与构建：`cd client && npm test` **72/72 通过**（`test/vegetation3d.test.mjs` 8 条圆域测试）；`npm run build` 通过（仅原有 chunk 体积警告）
- 复现方式：前端服务运行在 `http://localhost:3000`（服务托管 `client/dist`，改代码后须先 `npm run build`）后执行：
  `node docs/screenshots/veg-instancing/verify-6.mjs`
  （脚本输出本目录全部截图与 `metrics/s6-results.json`，并在软件渲染主测结束后自动关闭主 Chrome、启动 D3D11 硬件 GPU Chrome 复测渲染帧率。）

## 1. 解决的问题

改造前演示面板的「植被覆盖」滑块（`S.veg`）只影响物理模型的根系固土 `uSoilC` 与 2D A—B 剖面图上的小树图标，三维主视图地表没有任何可见植被，拖动滑块看不到「植被疏密」的空间变化，演示叙事与三维场景脱节。

改造后（圆域修订版）：
- **只在选中的 A—B 圆形坡体内长树**：圆心 = 选中点 `(u,v)`，半径 = `patchRadius% × meshSize`（与 5A 的 A—B 圆环高亮同口径，`halfLen = radiusPct × size`）。未选中坡体 → 0 棵树、两个 mesh 都 `visible=false`（无 draw call）；选点、改半径、换地形时经 `demoPanel.js` 的 3 处 `window.rebuildVegetation3D()` 挂钩即时重采样。
- **两类树冠交替**：偶数站点 → 单球形树冠（`vegetationTrees3D`），奇数站点 → 两个球体重叠树冠（`vegetationTrees3DTwoSphere`），总数 `T` 时单球 `ceil(T/2)` 棵、双球 `floor(T/2)` 棵。
- **树数上限随圆半径平方缩放**：`vegetationMaxCountForRadius(radiusPct, 150) = clamp(round(150 × (r / 0.30)²), min(4, 150), 150)` —— 半径 30% → 150、25% → 104、15% → 38、10% → 17、5% → 4、0 → 0（以 30% 圆 150 棵为基准密度，小圆更稀但不会只有 1~2 棵）。实际棵数 = `round(maxCount × veg/100)`。
- **圆内确定性站点**：单位圆盘 Halton(2,3) + 哈希抖动，半径 `R × 0.96 × sqrt(a)`（`margin = 0.96` 保证不越过 A—B 圆环），候选池 `maxCount × 4`，跳过出地形边界与双线性 `aSlopeDeg > 50°` 的极陡壁点（圆域全部用满时按圆内站点数封顶）。
- 贴地直接复用 5C 的实时地表三角面采样器 `createTerrainHeightSampler`（引用 `terrainMesh` 实时 `position.array`）；`position.y` 已是「真实海拔 × exaggeration」的视觉高度，树矩阵 `y` 直接取采样器值，**不再乘第二次 exaggeration**。
- 低多边形几何：6 边棕色树干（`trunkH=0.011·size`、`trunkR=0.0032·size`、下沉 `0.0025·size` 防斜坡根部悬空）；单球冠 `SphereGeometry(0.017·size, 7, 5)`（球心 `trunkH + 0.55·cr`）；双球冠 `SphereGeometry(0.0155·size)` + 偏移 `(0.45·cr1, 0.45·cr1, 0.10·cr1)` 的 `SphereGeometry(0.0112·size)`。非索引几何逐面算法线得到清晰棱面（r128 Lambert 不支持 `flatShading`），顶点色树干 `0x8b5a2b`、树冠 `0x2e8b3a`，合并为一个 BufferGeometry，`MeshLambertMaterial({ vertexColors: true })`。
- 两个 `InstancedMesh`（容量各 75）：`frustumCulled=false`、`raycast=()=>{}`（不挡点击/测高）；`setVegetation3D(veg)` 只改两个 mesh 的 `count / visible`，矩阵在 rebuild/refresh 时已写满；同值重复调用直接返回，不置 `needsUpdate`。

## 2. 统一实验参数

- 地点泰山（`117.10°E, 36.25°N`），`meshSize = 5000 m`、`gridSize = 128`、`exaggeration = 1.5`、贴图 `satelliteFs`。
- 演示面板：残积土预设、暂停自动播放；选中点 `selectPatchAtUV({u:0.5, v:0.5})`、`patchRadius = 15%`（圆心世界坐标 `(0,0)`、半径 `750`）；植被覆盖通过真实面板滑块 `#demoVeg`（派发 `input` 事件）驱动，完整走 `S.veg → render → setVegetation3D` 链路。
- 随机 `scale ∈ [0.85, 1.2]`、随机绕 Y 旋转角（确定性）。

## 3. 选定圆域后四档实测（泰山真实 DEM，`metrics/s6-results.json`）

未选中坡体检查：`active=false, circle=null, vegPct=100` → `actualCount=0, candidateSites=0, meshVisible=false, maxCountInCircle=0`（不选坡体就不长树）。
选中 `(0.5, 0.5)`、半径 15%：圆心 `(0, 0)`、`radiusWorld=750`、`fitBetaRaw≈3.94°`、圆内 `maxCountInCircle = candidateSites = 38`。

| 指标 | veg = 0% | veg = 30% | veg = 60% | veg = 100% |
|---|---|---|---|---|
| 期望棵数（`round(38×veg/100)`） | 0 | 11 | 23 | 38 |
| 实际棵数 `actualCount` | **0** | **11** | **23** | **38** |
| 单球冠 / 双球冠棵数 | 0 / 0 | 6 / 5 | 12 / 11 | 19 / 19 |
| 树形抽样 `sampleShapes` | — | single,two,single,two… | 同左 | 同左 |
| 全部在 A—B 圆内 `inCircleAll` | true | **true** | **true** | **true** |
| 最远树距圆心 / 圆半径 `maxDistRatioToRadius` | 0 | **0.8964**（672.26 / 750） | **0.9425**（706.87 / 750） | **0.9463**（709.76 / 750） |
| **全部可见树**贴地最大误差 `allVisibleGroundErrorMax`（世界单位） | 0（无树） | **0.000080** | **0.000080** | **0.000086** |
| 抽 20 棵贴地误差 `groundErrorMaxSample20`（内部采样器口径） | 0 | 0.000080 | 0.000080 | 0.000080 |
| 树上最大坡度 `maxSlopeOnTreesDeg`（均 < 50° 阈值） | — | 29.72° | 29.94° | 30.67° |
| 场景总 draw calls / 树贡献 | 23 / 0 | 25 / **+2** | 25 / **+2** | 25 / **+2** |
| `setVegetation3D` 同值 / 0↔100 切换平均耗时 | 0.0008 / 0.0002 ms | 0.0002 / 0.0002 ms | 0.0002 / 0.0002 ms | 0 / 0.0002 ms |
| 软件渲染 FPS（SwiftShader 参考） | 10.2 | 12.3 | 11.3 | 11.8 |
| **硬件 GPU FPS**（AMD Radeon 核显，`--use-angle=d3d11`） | **164.2** | **165.5** | **165.4** | **165.5** |
| 硬件 GPU 下场景 draw calls | 23 | 25 | 25 | 25 |

硬件 GPU 复测（独立运行）：选 `(0.5,0.5)`、半径 **30%**（`radiusWorld=1500`、圆内 `maxCount = candidateSites = 150`）四档：

| veg | 期望 / 实际 | 单球 / 双球 | draw calls | 硬件 GPU FPS |
|---|---|---|---|---|
| 0% | 0 / 0 | 0 / 0 | 23 | 164.2 |
| 30% | 45 / 45 | 23 / 22 | 25 | 165.5 |
| 60% | 90 / 90 | 45 / 45 | 25 | 165.4 |
| 100% | 150 / 150 | 75 / 75 | 25 | 165.5 |

读数与精度说明（可直接写进论文实验口径）：
- **贴地误差为什么不是绝对 0.0**：`instanceMatrix` 为 `Float32Array`，地形视觉高度在 1000–2300 世界单位量级，Float32 该量级 1 ULP ≈ `1.2×10⁻⁴`。实测全部可见树 `|treeY − terrainHeightAt(x,z)| ≤ 8.6×10⁻⁵` 世界单位（相对误差 ~10⁻⁸），属浮点舍入，非悬空/埋地；单测以 `1e-4` 作局部高度容差断言。
- **圆域而不是全地形**：最大 `maxDistRatioToRadius = 0.9463 < 0.96`（站点半径上限），所有可见树都严格落在 A—B 圆环内；未选中坡体时 0 棵树，符合「仅选中剖面圆形范围内显示」的验收要求。
- **帧率**：SwiftShader 纯 CPU 光栅化瓶颈在地形本身（约 10–12 fps），树数增减帧率基本不变；硬件 GPU（ANGLE D3D11，AMD Radeon Graphics）上 0 棵 164.2 fps、150 棵 165.5 fps（各档在测量噪声内持平，远超 ≥50 fps 目标）。两类树冠分成两个 InstancedMesh，树贡献 draw call 由 1 变 2（场景 23→25）。
- **树形**：`sampleShapes` 逐棵交替 single/two；近景 `taishan-veg-100-closeup.png` 与 `taishan-veg-shapes-closeup.png` 中可辨认单球圆冠与双球叠冠两种轮廓。
- 树不挡点击验证：`clickCheck` 选前景可见树（site=35，树形 `two`，距相机 606.7）：默认 `InstancedMesh.prototype.raycast` 会命中 2 个实例（两 mesh 各 1），业务射线命中 **0**（`raycast` 已禁用，`hitsBothMeshes=0`），首个命中对象为 `terrainMesh`（`hitDistToTreeXZ=9.5`）。在该像素 `(1210, 741)` 用 CDP 真实鼠标点击后 `patchSelectedAfterRealClick=true`（新选中 `u≈0.5521, v≈0.5160`），新圆内 `treesAfterClick=38`（站点随新选区重新采样）。

## 4. 5B 局部形变与地形重建联动

| 检查项 | 实测结果 |
|---|---|
| 选中坡体 | UV = `(0.5, 0.5)`，半径 **25%**（`radiusWorld=1250`），`maxCountInCircle = 104`，原始拟合角 `fitBetaRaw = 3.437°`，树覆盖率 `veg = 100%` |
| 形变前棵数 | `actualCount = 104`（单球 52 + 双球 52），`candidateSites = 104` |
| 形变操作 | `#demoBeta` 拖至目标 `15.4°`（防抖结束后自动形变并切 `riskMap`） |
| 形变后棵数与站点 | `actualCount = 104`（52/52）不变；`rebuildCount` 形变前/后均为 **298**（只经 `refreshVegetation3D` 重写实例高度，不重新抽点） |
| 被带动移位的树 | `|Δy| > 2` 的树 **102 / 104 棵**（`|Δy| > 5` 同为 102 棵），最大位移 `maxDy = 506.77` 世界单位 |
| 移位树贴地误差 | 102 棵移位树最大 **0.000154**；全部 104 棵可见树最大 **0.000154** |
| 形变后树点最大坡度 | `37.16°`（< 50° 上限；形变前 30.67° 左右） |
| 水平位置漂移 `xzDriftMax` | **0**（x、z 完全不动，只随坡面升降 y） |
| 形变后圆域校验 | `outOfCircleAll = true`（各树仍在其圆内、无站点漂移） |
| 形变后贴图 | `textureMode = riskMap`、`deformed = true` |
| 恢复原始地形 | 贴地最大误差 **0.000137**、与形变前矩阵最大差 `maxDiffToBeforeY = 0`（完全复原）、`actualCount = 104`、`rebuildCount` 仍 298 |
| 重新生成 4000 m 选区 | 重建后（无选中）`meshSize=4000, active=false, actualCount=0, candidateSites=0, meshVisible=false`；重新选 `(0.5,0.5)`、半径 15%、`veg=30` → `maxCountInCircle=38, candidateSites=38, actualCount=11`（单球 6 + 双球 5），`maxSlopeOnTreesDeg=38.21°`，贴地误差 **0.000112**，`inCircleAll=true`，`rebuildCount` 298 → **302** |
| 控制台脚本错误 | `consoleErrors = []`（0 条） |

## 5. 测试与构建记录

- `client/test/vegetation3d.test.mjs` 重写为 8 条圆域测试：
  1. `vegetationMaxCountForRadius` 半径映射（30%→150、25%→104、15%→38、10%→17、5%→4、0→0）与边界钳制；
  2. `circleCandidateSite` 圆内确定性站点（两次调用一致、`r ≤ R×0.96`、`u/v` 在 [0,1]）；
  3. `sampleCircleTreeSites` 跳过出界点与 `>50°` 陡壁点、候选池补足、全部站点在圆内；
  4. `treeShapeForIndex` / `vegetationShapeCounts`（偶 single、奇 two，总数 T → ceil/floor 分配）；
  5. `vegetationTreeCount` 映射（0/30/60/100 → 0/11/23/38）与钳制；
  6. 树矩阵 `y` 与地表高度采样一致、列主序旋转/缩放/平移分量正确、`shape` 输出正确；
  7. 模拟 5B 局部形变抬高地面后重采样，所有树贴新地表且 x/z 零漂移；
  8. `writeTreeMatrices` 两 mesh 分别按偶/奇站写入、`count` 子集与可见数边界正确。
- `client/package.json` 的 `npm test` 脚本已纳入该测试文件，全套 **72/72 通过**；`npm run build` 通过。

## 6. 截图清单

| 文件名 | 内容 |
|---|---|
| `taishan-veg-0.png` | 选中 (0.5,0.5)、半径 15%、veg = 0%：选区内无树（对照基线，0 draw call 贡献） |
| `taishan-veg-30.png` | veg = 30%：圆内 11 棵（6 单球 + 5 双球）低多边形绿树，集中在山体中部 |
| `taishan-veg-60.png` | veg = 60%：圆内 23 棵树，密度明显加大 |
| `taishan-veg-100.png` | veg = 100%：圆内 38 棵树（19 + 19），仍只在 A—B 圆域内（卫星+FS 贴图 `satelliteFs`） |
| `taishan-veg-100-closeup.png` | veg = 100% 近景特写：球形树冠 + 棕色树干贴合坡面，根部下沉不悬空 |
| `taishan-veg-shapes-closeup.png` | 更近特写：单球形树冠与两个球形重叠树冠两类轮廓对比（截图时临时隐藏等高线数值文字避免遮挡） |
| `taishan-deform-veg-before.png` | 5B 形变前：选中 (0.5, 0.5) 25% 半径坡体（A—B 圆环、蓝/黄剖面线），veg = 100%、圆内 104 棵树（单球/双球各 52） |
| `taishan-deform-veg-after.png` | 5B 形变后（β → 15.4°，`riskMap` 风险色带）：局部坡面与 A—B 剖面线明显改变，102 棵树随坡面抬升/下降，全部紧贴新地表且仍在圆内 |

## 7. 实测脚本环境备注（非业务改动）

- 业务源码未改 DEM 拉取逻辑。实测中本机直连 Amazon S3 高程瓦片在浏览器并发拉取时偶发 `net::ERR_CONNECTION_CLOSED`，会触发 Terrarium 重试后退 Open-Meteo、最终回退 `procedural` 程序化地形（坡度仅约 5°，不是泰山真实地形）。
- 为保证可复现的真实 DEM 数据，`verify-6.mjs` 在测试脚本内通过 CDP `Fetch` 域拦截 `terrarium/*.png` 请求：以**最大并发 3、单请求 20 s 超时、失败 5 次重试 + curl 兜底**下载并写入本地磁盘缓存（`%TEMP%/s6-terrarium-tile-cache`），再回填给浏览器（附 `Access-Control-Allow-Origin: *`）。命中缓存后 SwiftShader 主测与 D3D11 硬件 GPU 复测均快速拿到 `terrarium` DEM。脚本断言 `demSource ∈ {terrarium, geotiff}`，若回退程序化地形直接报错退出，避免误把假地形写进论文数据。
