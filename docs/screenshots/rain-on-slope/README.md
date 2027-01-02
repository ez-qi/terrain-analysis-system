# 阶段 5C 雨粒子落到坡面：实验数据与截图归档（已合并 main：`e735356`）

- 分支：`feat/rain-on-slope`（基于 `main` `4283ef1`，实测时工作区含未提交 5C 代码，`gitDirty: true`）
- 实测日期：2026-12-30；Node v22.23.2；无头 Chrome / 159.0.8154.113（CDP 驱动，桌面 1440×900）
- 数据源：泰山在线 Terrarium DEM（SRTM 瓦片，48×48，`offlineOrFallback = false`，卫星缩放 12），未触发离线/回退
- 单测与构建：`cd client && npm test` **64/64 通过**（新增 `terrainHeight.test.mjs` 5 条 + `rainField.test.mjs` 6 条）；`npm run build` 通过（仅原有 chunk 体积提示）
- 复现方式：确保前端服务运行在 `http://localhost:3000` 后，执行 `node docs/screenshots/rain-on-slope/verify-5c.mjs`（自启自停无头 Chrome，输出本目录全部截图与 `metrics/s5c-results.json`）

## 1. 解决的问题

改造前 `client/js/rainSystem.js` 的粒子在比地形大 20% 的包围盒（`±0.6×terrainSize`）内均匀随机撒点，完全不认地表：雨会穿进山体内部、从地形外的半空出现、落到 `y < -50` 才重生；粒子数与演示面板雨强只有半条联动；5B 局部形变抬高坡体后雨粒子也不感知。

改造后：粒子只在地形实际范围内生成；生成时与每帧下落都按**当前 `terrainMesh` 实时顶点高度**做落地判定（与网格渲染三角剖分完全一致，网格解析采样器 `client/js/terrainHeight.js`）；碰到当地地表即在该处重生到雨层顶部；5B 局部形变/恢复在 `writeMeshArrays` 后立即刷新粒子脚下地面高度；雨强统一由演示面板 `demoRainRate`（0–60 mm/h）驱动，粒子数按 `0/8/25/60 → 0/1600/5000/12000` 分档、下落速度随雨强分档。

## 2. 统一实验参数

- 地点泰山（`117.10°E, 36.25°N`），`meshSize=5000 m`、`gridSize=128`（16641 顶点）、垂直夸张 `1.5×`、贴图模式 `satelliteFs`。
- 演示面板：残积土场景、`demoDur=72 h`、`demoRainRate ∈ {0, 8, 25, 60}`，粒子上限 `12000`；雨层厚度 `1400` 世界单位（`rainDropHeight(5000, 2450)`），离地最小余量 `margin=2`（世界单位），粒子数不足 100 时归零。
- 粒子初始分布在地表上方 `[0.10, 1.0]×雨层厚度`（铺满整列但顶面受统一全局顶面约束，首帧各高度都有雨）；落地重生时统一在全局雨层顶部 `[0.88, 1.0]×雨层厚度` 区间进入。
- **统一雨滴生成高度**：雨层顶面 `topY = maxGroundY + margin + dropHeight`，`maxGroundY` 取整块 `terrainMesh` 顶点的最高视觉高度（泰山实测 2268.47，`topY = 3670.47`、`dropHeight = 1400`）。初始粒子沿各自列铺到统一顶面，落地重生无论低地还是山顶都从 `[topY - 0.12×1400, topY]` 同一高度带出生，不再随局部海拔上下浮动。

## 3. 雨强四档实测（`metrics/s5c-results.json`）

| 雨强 (mm/h) | 粒子数 `count` | 材质透明度 | 场景内 Points | 逐粒子贴地率 `groundRate`（实时地表核对） | 抽样 100 粒子贴地率 | 范围率 `inBoundsRate` | 最小离地余量 (世界单位) | 帧内重生数（1.3s 采样窗口） | CPU 更新耗时 (ms/帧，连续 60 次 update 均值) |
|---|---|---|---|---|---|---|---|---|---|
| 0 | 0 | 0 | 否 | —（无粒子） | — | — | — | — | 0 |
| 8（小雨） | 1600 | 1.0 | 是 | **1.000**（1600/1600） | 1.00 | 1.000 | 241.221 | 0 | 0.088 |
| 25（中雨） | 5000 | 1.0 | 是 | **1.000**（5000/5000） | 1.00 | 1.000 | 151.227 | 1 | 0.428 |
| 60（暴雨） | 12000 | 1.0 | 是 | **1.000**（12000/12000） | 1.00 | 1.000 | 143.480 | 16 | 0.775 |

读数说明：
- `groundRate` 指用实时采样器 `window.terrainHeightAt(x,z)` 逐粒子核对 `y ≥ 地表高` 的比例（容差 `1e-4` 世界单位），四档均 **100%**；`inBoundsRate` 均 100%（无粒子落在地形外）。
- 采样器绑定的是 `terrainMesh.geometry.attributes.position.array` 实时数组（`samplerIsLiveArray: true`、`bufferSharedWithField: true`），`BufferAttribute` 直接包装 `field.positions`，每帧原地写回、无新内存分配。
- 雨强 0 时 `setIntensity(0)` 直接销毁 Points 并移出场景（`pointsInScene: false`），无粒子残留；暂停/重置同样清零。
- 1.3s 采样窗口内 8/25 mm/h 尚无粒子走完整个雨层（初始最低粒子离地约 140 世界单位，低速档下落较慢），60 mm/h 已有 11 次落地重生；`rainField.test.mjs` 中 600 帧（9.6s 模拟时间）累计重生 >0 且每 50 帧校验贴地率 100%。

## 4. 5B 局部形变后雨粒子仍贴地（泰山，5% 半径坡体 +10°）

| 检查项 | 结果 |
|---|---|
| 选中坡体 | UV=(0.5625, 0.4922)，半径 5%，原始拟合 β = 22.27° |
| 形变目标 | 面板拖到 32.3°（orig+10°）→ `deformed: true`，重拟合 β = 30.14°，变化顶点 128，`maxDeltaH = 232.08 m`，自动切 `riskMap` |
| 形变前雨粒子 | 60 mm/h，12000 粒子，`groundRate = 1.000`，`minClearance = 146.354` |
| 形变瞬间刷新 | `rainSystemInstance.refreshGround()`：`{ lifted: 2, respawned: 0 }`，被新坡面抬高的粒子立即抬到新地表上方余量处（刷新后 `minClearance = 12.384`，`groundRate = 1.000`，抽样 100 粒子 = 1.00） |
| 点击「恢复原始地形」 | `deformed: false`、贴图切回 `satelliteFs`、`lastRefresh = { lifted: 0, respawned: 0 }`、`groundRate = 1.000` |
| 控制台错误 | `consoleErrors = []`（0 条脚本异常） |

说明：5% 半径圆域仅占全地形面积约 0.8%，12000 粒子中落入圆内约百个，因此单次形变被直接抬起的粒子数量为 2；逻辑正确性另由单测 `5C: 5B 局部形变抬高地面后 refreshGround 把粒子重新贴到新地表（不穿地）` 覆盖。

## 5. 截图清单

| 文件名 | 内容 |
|---|---|
| `taishan-rain-0.png` | 雨强 0 mm/h：无粒子（对照基线） |
| `taishan-rain-8.png` | 雨强 8 mm/h：1600 粒子，稀疏小雨 |
| `taishan-rain-25.png` | 雨强 25 mm/h：5000 粒子，中等密度 |
| `taishan-rain-60.png` | 雨强 60 mm/h：12000 粒子，密集暴雨（全景） |
| `taishan-rain-60-closeup.png` | 60 mm/h 近景：雨丝贴着山体坡面下落 |
| `taishan-deform-rain-before.png` | 选中坡体（5% 半径）未形变 + 60 mm/h 降雨近景 |
| `taishan-deform-rain-after.png` | 坡体目标 32.3° 形变后（`riskMap`、AB 剖面亮线）+ 降雨仍贴地近景 |

## 6. 改动文件

- 新增 `client/js/terrainHeight.js`：当前地表高度采样器（按网格三角剖分精确插值，直接读实时 `positions`，越界返回 `null`；供 5C 与后续阶段 6 小树共用）。
- 新增 `client/js/rainField.js`：纯逻辑降雨粒子场（雨强→粒子数映射 `rainIntensity/rainParticleCount/rainDropHeight`、按地表生成/落地重生、`refreshGround`、`stats`），无 DOM / 无 THREE 依赖，可 Node 单测。
- 修改 `client/js/rainSystem.js`：`RainSystem` 改为委托 `rainField.js`；`init` 接收实时高度采样器；新增 `setGroundSampler/refreshGround/getStats`；`setupRainParticles` 统一由 `demoRainRate` 驱动并只在播放时生成粒子；`BufferAttribute` 直接包装粒子坐标数组。
- 修改 `client/js/main.js`：地形生成后创建 `window.terrainHeightSampler` 与 `window.terrainHeightAt(x,z)`。
- 修改 `client/js/demoPanel.js`：`writeMeshArrays` 结束时调用 `rainSystemInstance.refreshGround()`；新增 `syncRainParticles()` / `window.isDemoRainPlaying`；播放/暂停/重置/拖雨强统一走同一入口；雨停或暂停时不透明度归 0、重置时销毁粒子。
- 新增单测 `client/test/terrainHeight.test.mjs`（5 条）、`client/test/rainField.test.mjs`（6 条，含统一全局生成高度回归测试），`client/package.json` 测试脚本加入两项（client 单测 64/64）。
