# 阶段 7 失稳后 FS 曲线冻结：实验数据与截图归档（待验收）

- 分支：`fix/fs-freeze-after-failure`（基于 `main` `47d8af5`，阶段 6 合并提交；实测时阶段 7 代码在工作区未提交，`gitDirty: true`）
- 实测日期：2027-01-02；Node v22.23.2；无头 Chrome / 159.0.8154.113（CDP 驱动，桌面 1440×900，SwiftShader）
- 数据源：泰山 Terrarium DEM（`demSource = "terrarium"`，`offlineOrFallback = false`）
- 单测与构建：`cd client && npm test` **75/75 通过**（新增 `slopeModel.test.mjs` 3 条冻结测试）；`npm run build` 通过
- 复现方式：前端服务 `http://localhost:3000` 在线（托管 `client/dist`，改代码先 `npm run build`）后执行：
  `node docs/screenshots/fs-freeze-after-failure/verify-7.mjs`

## 1. 解决的问题

改前 `client/js/slopeModel.js` 的 `simulateSlope` 在首次 `fs < 1`（`failT`）之后仍继续推进饱和度 `m`：雨停/排水后 `m` 回落、FS 从 0.88 回升到 0.93（72h），面板 FS 曲线在失稳后**持续上升**。物理上 `FS < 1` 已经失稳滑动，此后降雨—入渗—强度链条对「已经滑掉的坡」不再适用，教学演示中曲线应定格在失稳时刻。

改后：
- **模型（`slopeModel.js`）**：首次 `fs < 1` 时记录 `failT` 与该时刻快照 `{m, u, fs}`；此后所有时间步（0.1h 步长到 72h）的 `series` 点 `fs / m / u` 全部等于失稳时刻值，并带 `failed: true` 标记；失稳前 `failed: false`。**判定条件仍是首次 `fs < 1`、步长 0.1h、场景参数与公式均未动**；未失稳（`failT === null`）的边坡行为不变（雨停后 `m` 消退、FS 缓慢回升）。
- **面板（`demoPanel.js`）**：
  - FS 曲线：失稳点到 72h 的冻结段画成红色水平虚线，失稳点加红点 + 竖向虚线 + 文字「已失稳 17.0h」；
  - 读数定格：`tNow ≥ failT` 后 FS 大数字 / `demoStatus` 显示失稳读数（`0.999` / `已失稳`），`demoVerdict` 改为「已于 17.0 小时失稳（曲线已冻结）」；因定格值 0.9994 两位小数会四舍五入成 1.00 与「已失稳」矛盾，贴近 1 下方时大数字显示 3 位小数；
  - 播放到 `failT` 自动停在 `failT`（`tNow = failT`、按钮变「▶ 重新播放」、雨粒子清空）；定格后再点播放从 0 重播；「重置」回 0；`getDemoState()` 新增 `tNow`、`fsAtFail` 字段（`fsMin` 近似 1 时保留 3 位有效）；
  - 剖面示意图的「滑坡发生！」滑动提示改为 `tNow ≥ failT` 即定格到位（不再依赖 `tNow > failT` 的连续进度）。
- **未改动**：着色阈值、`aSlopeDeg`、3D 上色逻辑与 `factorOfSafety` 公式。

## 2. 统一实验参数

- 场景：花岗岩残积土山坡（`residual`，`beta=32°, z=3.5m, γ=17, c′=10kPa, φ′=28°, root=6, Ks=35mm/h`），面板预设坡角 32°。
- 默认暴雨剧情：`rainRate=25 mm/h, dur=24 h, veg=60%, drainage=false`。
- 小雨对照：仅 `rainRate=8 mm/h`，其余同默认。
- 面板播放速度 6 h/s（真实时间），步长 0.1h；失稳判定为**首次 `fs < 1`**。

## 3. 模型侧量化结果（`metrics/s7-results.json`）

| 指标 | 默认暴雨 25 mm/h | 小雨对照 8 mm/h |
|---|---|---|
| `failT`（首次 `fs<1`） | **17.0 h**（第 170 步，与改前一致） | **null**（不失稳） |
| 初始 FS `fsInit` | 1.2859 | 1.2859 |
| 失稳时刻 FS `fsAtFail` | **0.9994**（`m=0.7335`、`u=18.112`） | — |
| 全曲线最低 FS `fsMin`（时刻） | **0.9994（17.0h）** | 1.1599（24.0h） |
| 12h / 17h FS | 1.0826 / 0.9994 | 1.2221 / 1.1960（8mm/h 两档） |
| 24h / 48h / 72h FS | **0.9994 / 0.9994 / 0.9994**（水平线） | **1.1599 / 1.1699 / 1.1794**（雨停后回升 +0.0195） |
| `failed: true` 点数 / 总点数 | **551 / 721**（17.0h–72.0h 共 551 点） | 0 / 721 |
| 失稳后 FS / m / u 最大漂移 | **0 / 0 / 0** | —（未失稳） |
| 失稳后所有点严格等于快照且 `failed=true` | **true** | — |
| 失稳前所有点 `failed=false` | **true** | **true** |

口径说明（写论文时注意）：
- **旧版「最低 FS 0.88 @ 24h、72h 回升到 0.93」是失稳后继续推进饱和度的产物**，冻结后该回升消失；新口径的最低 FS 就是失稳时刻值 0.9994。若要曲线出现「明显低于 1 的深谷」，需改冻结规则（例如在饱和度峰值/最低 FS 处定格），但这与「首次 FS<1 即失稳」判定冲突——本阶段按指南要求「首次 fs<1 即定格」实现，未改判定条件。
- 失稳判定、`failT=17.0h` 与改前完全一致；未失稳场景（8mm/h）雨停后 FS 仍缓慢回升（+0.0195），教学点「雨停不立刻恢复」保留。

## 4. 面板 UI 实测（无头 Chrome，1440×900，`consoleErrors = 0`）

| 步骤 | 界面读数 |
|---|---|
| 初始（t=0） | `demoT=0`、FS `1.29`、`预计 17.0 小时失稳`（`failT=17`） |
| 播放中（t≈11h 抓图，判定条件 `tNow≥9h`） | `demoT=11`、FS `1.14`、`稳定`、`isDemoRainPlaying=true`（雨粒子正常） |
| 自动停在失稳时刻 | `demoT=17`、FS **`0.999`**、状态 **`已失稳`**、`已于 17.0 小时失稳（曲线已冻结）`、按钮 **`▶ 重新播放`**、`isDemoRainPlaying=false`（雨粒子停）、`getDemoState`: `failT=17, fsAtFail=0.9994, tNow=17, fsMin=0.999` |
| 定格后再点播放 | `demoT=2`（从 0 重播，按钮 `⏸ 暂停`、雨中 `rainPlaying=true`） |
| 点「重置」 | `demoT=0`、FS `1.29`、按钮 `▶ 播放 72 小时` |
| 切小雨 8mm/h 播到 72h | 初始即 `72 小时内不失稳`（`failT=null, fsMin=1.16`）；播满 72h 后 `demoT=72`、FS `1.18`、`稳定`（雨停后回升） |
| 播完 72h 后把雨强改回 25 | 重新模拟：`failT=17`、`fsAtFail=0.9994`（`tNow` 保留在 72，按冻结读数显示「已于 17.0 小时失稳」，与改前参数改动不清零 `tNow` 的行为一致） |

## 5. 单测与构建记录

- `slopeModel.test.mjs` 原有 6 条剧情断言**未改动**并全部通过；新增 3 条：
  1. 默认剧情 `failT≈17h`，失稳点 `fs<1`、`failed=true`，失稳前 `failed=false`；失稳后全部 551 点 `fs/m/u` 严格等于失稳时刻快照（`maxDrift=0`），24h/72h 不再回升或下降；
  2. 8mm/h 小雨 `failT=null`、全序列 `failed=false`，24h→48h→72h FS 单调回升且幅度 >0.005；
  3. `failT` 仍由首次 `fs<1` 决定（前一步 `fs≥1`），步长与判定条件未变。
- `npm test`：**75/75 通过**；`npm run build` 通过（仅原有 chunk 体积警告）。

## 6. 截图清单

| 文件名 | 内容 |
|---|---|
| `s7-00-initial.png` | 初始 t=0：FS 1.29、预告 17.0h 失稳，曲线仅 0h 点，失稳点竖虚线与「已失稳 17.0h」预告 |
| `s7-01-playing-mid.png` | 播放中（t=11h）：蓝色曲线下滑至 1.14、雨粒子正常、「滑坡发生！」未触发 |
| `s7-02-stopped-at-fail-frozen.png` | **自动定格（t=17h）**：蓝色曲线止于失稳点，17h→72h 为红色水平虚线，标注「已失稳 17.0h」，雨粒子清空 |
| `s7-02b-stopped-readout.png` | 定格读数区：FS 大数字 **0.999** / 状态 **已失稳** / 「已于 17.0 小时失稳（曲线已冻结）」/ 按钮「▶ 重新播放」 |
| `s7-03-wet8-recovered-72h.png` | 小雨 8mm/h 播到 72h：不失稳，曲线在 24h 雨停后缓慢回升至 1.18（教学点保留） |
