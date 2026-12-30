 // ============================================================
 // 降雨粒子系统与积水累积模拟模块
 // 创建日期: 2026-06-27 
 // 职责: 管理三维地形上的实时降雨粒子动画与水位动态累积
 // 阶段 5C：粒子只落在地形范围内，碰到当前地表（含 5B 局部形变后的地表）即落地重生
 // ============================================================

import { RAIN_MAX_PARTICLES, rainIntensity, rainDropHeight, createRainField } from './rainField.js';

 window.window.rainSystemInstance = null;    // 全局降雨系统实例
 let rainTimer = null;             // 降雨计时器(秒)
 let rainAccumulation = 0;         // 累计降雨量(mm)
 window.window.rainPlaying = false;          // 播放状态
 let rainElapsedHours = 0;         // 经过的模拟小时数
 let lastRainTimestamp = 0;        // 上次更新时间戳
 const MAX_SIM_HOURS = 72;         // 最大模拟小时数

 // === 水文参数（水位动态累积） ===
 const RUNOFF_COEFF = 0.6;         // 有效降雨系数（多少降雨转化为积水，其余下渗）
 const LOSS_RATE = 0.5;            // 蒸发下渗率（mm/h，雨停或弱雨时水位下降）
 const MM_TO_METER = 0.15;         // mm 降雨 → 米水位的视觉化换算系数

 // 独立水位累加器（浮点，不经过滑条字符串量化，避免闪烁）
 let waterLevelAccum = 0;

 /**
  * 计算给定降雨量和时长下的预测淹没高度（米）
  * 公式：netAccum = rainRate × hours × RUNOFF_COEFF - LOSS_RATE × hours
  *       waterHeight = max(0, netAccum × MM_TO_METER)
  * @param {number} rainRate - 雨强 mm/h
  * @param {number} hours - 持续小时数
  * @returns {number} 淹没高度（米，未封顶）
  */
 function predictWaterHeight(rainRate, hours) {
     const accumulatedRain = rainRate * hours;                    // mm
     const netAccum = accumulatedRain * RUNOFF_COEFF - LOSS_RATE * hours;
     return Math.max(0, netAccum * MM_TO_METER);
 }
 
 // 降雨等级预设 (mm/h)
 const RAIN_PRESETS = {
     drizzle:    { name: '毛毛雨', rate: 2.5,  particles: 2000,  speed: 1.0 },
     light:      { name: '小雨',   rate: 8.0,  particles: 5000,  speed: 1.2 },
     moderate:   { name: '中雨',   rate: 20.0, particles: 10000, speed: 1.5 },
     heavy:      { name: '大雨',   rate: 40.0, particles: 15000, speed: 2.0 },
     storm:      { name: '暴雨',   rate: 80.0, particles: 20000, speed: 2.5 },
     torrential: { name: '大暴雨', rate: 150.0,particles: 25000, speed: 3.0 }
 };
 
 let currentRainPreset = null;  // 无默认预设，等用户点击选择
 let rainTimeSpeed = 60;  // 时间流速: 1秒模拟X分钟 (默认60=1小时/分钟)
 
 /**
  * 降雨粒子系统类
  * 使用 Three.js Points 实现降雨粒子效果
  */
 class RainSystem {
     constructor() {
         this.particles = null;
         this.geometry = null;
         this.material = null;
         this.field = null;          // 阶段 5C：rainField.js 纯逻辑粒子场（贴地/落地重生）
         this.groundSampler = null;  // 当前地形高度采样器（实时读取 terrainMesh 顶点）
         this.count = 0;
         this.intensity = 0;
         this.terrainSize = 2400;
         this.maxHeight = 1500;
         this.active = false;
         this.positions = null;
         this.velocities = null;
     }
 
     /**
      * 初始化粒子系统
      * @param {THREE.Scene} scene - Three.js 场景
      * @param {number} terrainSize - 地形尺寸(米)
      * @param {number} maxHeight - 地形最大视觉高度（已含夸张系数）
      * @param {object} [options] - { groundSampler }
      */
     init(scene, terrainSize, maxHeight, options = {}) {
         this.destroy();
         this.terrainSize = terrainSize || 2400;
         this.maxHeight = maxHeight || 1500;
         this.scene = scene;
         this.active = true;
         this.groundSampler = options.groundSampler
             ?? (typeof window !== 'undefined' ? window.terrainHeightSampler : null)
             ?? null;
 
         // 创建粒子纹理（细长雨滴形状）
         const canvas = document.createElement('canvas');
         canvas.width = 4;
         canvas.height = 32;
         const ctx = canvas.getContext('2d');
         ctx.clearRect(0, 0, 4, 32);
         const gradient = ctx.createLinearGradient(0, 0, 0, 32);
         gradient.addColorStop(0, 'rgba(180, 200, 255, 0)');
         gradient.addColorStop(0.2, 'rgba(180, 200, 255, 0.6)');
         gradient.addColorStop(0.5, 'rgba(200, 220, 255, 0.9)');
         gradient.addColorStop(0.8, 'rgba(200, 220, 255, 0.6)');
         gradient.addColorStop(1, 'rgba(180, 200, 255, 0)');
         ctx.fillStyle = gradient;
         ctx.fillRect(0, 0, 4, 32);
         const texture = new THREE.CanvasTexture(canvas);
 
         this.material = new THREE.PointsMaterial({
             map: texture,
             color: 0xaaccff,
             size: this.terrainSize / 120,
             transparent: true,
             opacity: 0.0,
             blending: THREE.AdditiveBlending,
             depthWrite: false,
             sizeAttenuation: true
         });
 
         return this;
     }
 
     /** 设置当前地表高度采样器（地形重建后由 setupRainParticles 调用） */
     setGroundSampler(sampler) {
         this.groundSampler = sampler || null;
     }
 
     /** 雨层厚度（世界单位）：贴着当地地表上方覆盖一层，随选区尺寸/高差缩放 */
     _dropHeight() {
         return rainDropHeight(this.terrainSize, this.maxHeight);
     }
 
     /** 粒子离地最小余量（世界单位），避免与地表 z-fighting */
     _margin() {
         return Math.max(1.5, this.terrainSize * 0.0004);
     }
 
     /**
      * 设置降雨强度并重建粒子（粒子数不变时复用现有粒子，避免暂停/恢复或重复调用时无谓重建）
      * @param {number} intensity - 强度值 0.0~1.0
      * @param {number} maxParticles - 最大粒子数
      */
     setIntensity(intensity, maxParticles) {
         if (!this.active) return;
         this.intensity = Math.max(0, Math.min(1, Number(intensity) || 0));
 
         const baseCount = maxParticles || RAIN_MAX_PARTICLES;
         let nextCount = Math.floor(baseCount * this.intensity);
         if (nextCount < 100) nextCount = 0;
 
         // 粒子数没变：保留现有粒子（贴地属性与位置继续有效）
         if (nextCount === this.count && this.field && (nextCount === 0 || this.particles)) return;
         this.count = nextCount;
 
         if (this.geometry) {
             this.geometry.dispose();
             this.geometry = null;
         }
         if (this.particles) {
             if (this.scene) this.scene.remove(this.particles);
             this.particles = null;
         }
         this.field = null;
         this.positions = null;
         this.velocities = null;
 
         if (this.count === 0) return;
 
         // 阶段 5C：粒子只在地形范围内生成，按当前地表高度（实时地形）布置在坡面上方，落地即重生
         this.field = createRainField({
             count: this.count,
             size: this.terrainSize,
             sampler: this.groundSampler,
             dropHeight: this._dropHeight(),
             margin: this._margin()
         });
         this.positions = this.field.positions;
         this.velocities = this.field.velocities;
 
         this.geometry = new THREE.BufferGeometry();
         // 直接包装 field.positions（BufferAttribute 不复制数组），每帧原地更新同一块内存
         this.geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
         this.particles = new THREE.Points(this.geometry, this.material);
         this.scene.add(this.particles);
     }
 
     /**
      * 每帧更新粒子位置：下落 + 风偏移，碰到当前地表或出界即在该处重生到雨层顶部
      * @param {number} deltaTime - 帧时间差(秒)
      * @param {number} speedMultiplier - 速度倍率
      */
     update(deltaTime, speedMultiplier) {
         if (!this.active || !this.field || !this.particles || this.count === 0) return;
         this.field.step(deltaTime, speedMultiplier || 1, { x: 15 * this.intensity, z: 8 * this.intensity });
         if (this.geometry?.attributes?.position) this.geometry.attributes.position.needsUpdate = true;
     }
 
     /**
      * 地表变化后（5B 局部形变/恢复）重新采样粒子脚下地面高度；地面抬高时把粒子抬到地表上方
      * @returns {{lifted:number,respawned:number}|null}
      */
     refreshGround() {
         if (!this.field) return null;
         const res = this.field.refreshGround();
         this.lastRefresh = { ...res, at: Date.now() };
         if (this.geometry?.attributes?.position) this.geometry.attributes.position.needsUpdate = true;
         return res;
     }
 
     /** 贴地统计（用实时采样器逐粒子核对）：{count, groundRate, inBoundsRate, minClearance, avgClearance} */
     getStats() {
         if (!this.field) return { count: 0, checked: 0, groundRate: 1, inBoundsRate: 1, minClearance: null, avgClearance: null, samplerActive: !!this.groundSampler };
         return {
             ...this.field.stats(),
             intensity: this.intensity,
             dropHeight: this.field.dropHeight,
             margin: this.field.margin,
             maxGroundY: this.field.maxGroundY,
             topY: this.field.topY,
             respawnCount: this.field.respawnCount,
             samplerActive: !!this.groundSampler
         };
     }
 
     /**
      * 更新材质透明度
      */
     setOpacity(opacity) {
         if (this.material) {
             this.material.opacity = Math.max(0, Math.min(1, opacity));
         }
     }
 
     /**
      * 清理并销毁粒子系统
      */
     destroy() {
         if (this.particles) {
             if (this.scene) this.scene.remove(this.particles);
             this.particles = null;
         }
         if (this.geometry) {
             this.geometry.dispose();
             this.geometry = null;
         }
         if (this.material) {
             this.material.dispose();
             this.material = null;
         }
         this.field = null;
         this.positions = null;
         this.velocities = null;
         this.active = false;
         this.count = 0;
     }
 }
 
 // ============================================================
 // 降雨模拟控制器（全局函数）
 // ============================================================
 
 /**
  * 初始化降雨系统
  */
 function initRainSystem() {
     rainTimer = 0;
     rainAccumulation = 0;
     rainElapsedHours = 0;
     window.rainPlaying = false;
     currentRainPreset = null;
     lastRainTimestamp = performance.now();
 
     window.rainSystemInstance = new RainSystem();
     scheduleRainUpdate();
 }
 
 /**
  * 启动/重建降雨粒子（地形重新生成后调用）
  */
 function setupRainParticles() {
     if (!window.rainSystemInstance) {
         window.rainSystemInstance = new RainSystem();
     }
 
     const terrainSize = parseFloat(document.getElementById('meshSize').value) || 2400;
     const maxHeight = window.lastMaxHeight || 1500;
     const exaggeration = parseFloat(document.getElementById('exaggeration').value) || 1.5;
 
     window.rainSystemInstance.init(window.scene3d, terrainSize, maxHeight * exaggeration + 200, {
         groundSampler: window.terrainHeightSampler || null
     });

     // 阶段 5C：雨强统一由演示面板 demoRainRate（mm/h）驱动，粒子数按 rainIntensity 分档；
     // 未在播放（或雨强为 0）时不生成粒子，点击「播放 72 小时」后再创建
     const precipVal = parseFloat(document.getElementById('demoRainRate')?.value || 0);
     const demoPlaying = typeof window.isDemoRainPlaying === 'function' ? !!window.isDemoRainPlaying() : false;
     const active = (window.rainPlaying || demoPlaying) && precipVal > 0;
     window.rainSystemInstance.setIntensity(active ? rainIntensity(precipVal) : 0, RAIN_MAX_PARTICLES);
     window.rainSystemInstance.setOpacity(active ? 1.0 : 0.0);
 }
 
 /**
  * 调度降雨更新循环
  */
 function scheduleRainUpdate() {
     if (rainTimer !== null) {
         cancelAnimationFrame(rainTimer);
     }
 
     function tick() {
         if (window.rainPlaying && window.terrainMesh && window.rainSystemInstance) {
             const now = performance.now();
             const rawDelta = (now - lastRainTimestamp) / 1000;
             lastRainTimestamp = now;
             const deltaTime = Math.min(rawDelta, 0.1);
 
             const hoursPerStep = (rainTimeSpeed / 60) * deltaTime;
             const prevHours = rainElapsedHours;
             rainElapsedHours = Math.min(MAX_SIM_HOURS, rainElapsedHours + hoursPerStep);

             // 72h 硬终点：到达后冻结所有累积（时间、降水、水位）
             const reachedCap = rainElapsedHours >= MAX_SIM_HOURS;
             const effectiveStep = reachedCap ? 0 : (rainElapsedHours - prevHours);

             const precipSlider = document.getElementById('precipitation') || document.getElementById('demoRainRate');
             const rainRate = parseFloat(precipSlider?.value || 0);
             const stepRain = rainRate * effectiveStep;
             rainAccumulation += stepRain;

             // === 水位累积计算（基于水文参数） ===
             // Δh = (stepRain × RUNOFF_COEFF - LOSS_RATE × effectiveStep) × MM_TO_METER
             // 72h 后 effectiveStep=0，水位冻结；雨强 < 损失率时水位下降（退水）
             const deltaHeight = (stepRain * RUNOFF_COEFF - LOSS_RATE * effectiveStep) * MM_TO_METER;

             const waterSlider = document.getElementById('waterHeight');
            const waterMax = parseFloat(waterSlider.max);
            // 独立浮点累加，避免滑条字符串量化导致整数边界闪烁
            waterLevelAccum = Math.min(waterMax, Math.max(0, waterLevelAccum + deltaHeight));
            waterSlider.value = waterLevelAccum;
            updateWaterPlane(waterLevelAccum);
             const currentWater = parseFloat(waterSlider.value) || 0;
             const newWater = Math.min(
                 parseFloat(waterSlider.max),
                 Math.max(0, currentWater + deltaHeight)
             );
             waterSlider.value = newWater;
             updateWaterPlane(newWater);
 
             // 更新粒子动画
             const speedMult = Math.max(0.1, (rainRate / 80) * 2);
             window.rainSystemInstance.update(deltaTime, speedMult);
 
             updateRainUI();
 
             if (window.terrainMesh && window.terrainMesh.material.uniforms) {
                 if (window.terrainMesh.material.uniforms.uPrecipitation) {
                     window.terrainMesh.material.uniforms.uPrecipitation.value = rainRate;
                 }
                 if (window.terrainMesh.material.uniforms.uTime) {
                     window.terrainMesh.material.uniforms.uTime.value += deltaTime * 2;
                 }
             }
         } else if (window.rainSystemInstance) {
             if (window.terrainMesh && window.terrainMesh.material.uniforms && window.terrainMesh.material.uniforms.uTime) {
                 window.terrainMesh.material.uniforms.uTime.value += 0.005;
             }
         }
         rainTimer = requestAnimationFrame(tick);
     }
     rainTimer = requestAnimationFrame(tick);
 }
 
 /**
  * 切换播放/暂停状态
  */
 function toggleRainPlay() {
     window.rainPlaying = !window.rainPlaying;
     lastRainTimestamp = performance.now();

     // 播放期间禁用时间滑条（仅非播放态可拖动调整预测值）
     const timeSlider = document.getElementById('rainTimeSlider');
     if (timeSlider) {
         timeSlider.disabled = window.rainPlaying;
         timeSlider.title = window.rainPlaying
             ? '播放期间不可手动调整，请暂停后再拖动'
             : '';
     }

     const btn = document.getElementById('rainPlayBtn');
     if (window.rainPlaying) {
         if (window.rainSystemInstance) {
             window.rainSystemInstance.setOpacity(1.0);
         }
         if (btn) { btn.innerHTML = '⏸ 暂停'; }
     } else {
         if (window.rainSystemInstance) {
             window.rainSystemInstance.setOpacity(0.0);
         }
         if (btn) { btn.innerHTML = '▶ 播放'; }
     }
 }
 
 /**
  * 应用降雨预设
  */
 function applyRainPreset(presetKey) {
     const preset = RAIN_PRESETS[presetKey];
     if (!preset) return;
 
     currentRainPreset = presetKey;
 
     const precipSlider = document.getElementById('precipitation') || document.getElementById('demoRainRate');
     if (precipSlider) {
         precipSlider.value = preset.rate;
         document.getElementById('precipVal').innerText = preset.rate + ' mm';
         if (window.terrainMesh && window.terrainMesh.material.uniforms && window.terrainMesh.material.uniforms.uPrecipitation) {
             window.terrainMesh.material.uniforms.uPrecipitation.value = preset.rate;
         }
     }
 
     const intensity = Math.min(1, preset.rate / 200);
     if (window.rainSystemInstance) {
         window.rainSystemInstance.setIntensity(intensity, preset.particles);
     }
 
     document.querySelectorAll('.rain-preset-btn').forEach(btn => {
         btn.classList.remove('bg-blue-600', 'text-white', 'border-blue-500');
         btn.classList.add('bg-slate-700', 'text-slate-300', 'border-slate-600');
     });
     const activeBtn = document.querySelector(`.rain-preset-btn[data-preset="${presetKey}"]`);
     if (activeBtn) {
         activeBtn.classList.remove('bg-slate-700', 'text-slate-300', 'border-slate-600');
         activeBtn.classList.add('bg-blue-600', 'text-white', 'border-blue-500');
     }
 
     window.showBanner('已应用 "' + preset.name + '" 预设 (' + preset.rate + 'mm/h)', false);
 }
 
 /**
  * 设置时间流速
  */
 function setRainTimeSpeed(speed) {
     rainTimeSpeed = speed;
     document.querySelectorAll('.speed-btn').forEach(btn => {
         btn.classList.remove('bg-blue-600', 'text-white');
         btn.classList.add('bg-slate-700', 'text-slate-300');
     });
     const activeBtn = document.querySelector(`.speed-btn[data-speed="${speed}"]`);
     if (activeBtn) {
         activeBtn.classList.remove('bg-slate-700', 'text-slate-300');
         activeBtn.classList.add('bg-blue-600', 'text-white');
     }
 }
 
 /**
  * 重置降雨模拟
  */
 function resetRainSimulation() {
     rainAccumulation = 0;
     rainElapsedHours = 0;

     // 重置时恢复时间滑条为可拖状态
     const timeSlider = document.getElementById('rainTimeSlider');
     if (timeSlider) {
         timeSlider.disabled = false;
         timeSlider.title = '';
     }

     const waterSlider = document.getElementById('waterHeight');
     if (waterSlider) {
         waterLevelAccum = 0;
         waterSlider.value = 0;
         window.updateWaterPlane(0);
     }
 
     if (window.rainPlaying) {
         toggleRainPlay();
     }
 
     updateRainUI();
     window.showBanner('降雨模拟已重置', false);
 }
 
 /**
  * 更新降雨控制面板UI
  */
 function updateRainUI() {
     const timeEl = document.getElementById('rainTimeDisplay');
     const accumEl = document.getElementById('rainAccumDisplay');
     const rateEl = document.getElementById('rainRateDisplay');
 
     if (timeEl) {
         const hours = Math.floor(rainElapsedHours);
         const mins = Math.floor((rainElapsedHours - hours) * 60);
         timeEl.innerText = hours.toString().padStart(2, '0') + ':' + mins.toString().padStart(2, '0');
     }
     if (accumEl) {
         accumEl.innerText = rainAccumulation.toFixed(1);
     }
     if (rateEl) {
         const precipSlider = document.getElementById('precipitation') || document.getElementById('demoRainRate');
         rateEl.innerText = parseFloat(precipSlider?.value || 0).toFixed(0);
     }
 
     const timeSlider = document.getElementById('rainTimeSlider');
     if (timeSlider) {
         timeSlider.value = rainElapsedHours;
     }
 }
 
 /**
  * 手动拖动时间滑块时的处理
  */
 function onRainTimeSliderChange(hours) {
     const h = parseFloat(hours) || 0;
     rainElapsedHours = Math.min(MAX_SIM_HOURS, Math.max(0, h));
 
     if (!window.rainPlaying) {
         const precipSlider = document.getElementById('precipitation') || document.getElementById('demoRainRate');
         const rainRate = parseFloat(precipSlider?.value || 0);

         // 预测值：当前雨强持续到该时刻的累计降雨和淹没高度
         rainAccumulation = rainRate * rainElapsedHours;

         const waterSlider = document.getElementById('waterHeight');
         if (waterSlider) {
             const predictedHeight = predictWaterHeight(rainRate, rainElapsedHours);
             waterLevelAccum = Math.min(parseFloat(waterSlider.max), predictedHeight);
             waterSlider.value = waterLevelAccum;
             window.updateWaterPlane(waterLevelAccum);

             // 同步预测淹没高度显示
             const predictEl = document.getElementById('waterHeightPredictDisplay');
             if (predictEl) predictEl.innerText = waterLevelAccum.toFixed(1);
         }
         updateRainUI();
     }
 }
 
 /**
  * 清理降雨系统（地形重建时调用）
  */
 function cleanupRainSystem() {
     if (window.rainSystemInstance) {
         window.rainSystemInstance.destroy();
     }
 }

// ESM 导出
window.initRainSystem = initRainSystem;
window.setupRainParticles = setupRainParticles;
window.applyRainPreset = applyRainPreset;
window.setRainTimeSpeed = setRainTimeSpeed;
window.toggleRainPlay = toggleRainPlay;
window.resetRainSimulation = resetRainSimulation;
window.onRainTimeSliderChange = onRainTimeSliderChange;
