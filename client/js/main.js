// 系统核心 Orchestrator 驱动控制器（ESM 入口）

// 导入所有模块（vendor 必须最先：挂载全局 THREE / L 并引入样式）
import './vendor.js';
import './config.js';
import './shaders.js';
import './terrainEngine.js';
import './map2d.js';
import './render3d.js';
import './aiAgent.js';
import './rainSystem.js';
import './demoPanel.js';
import './llmPanel.js';
import { selectionGroundSpans } from './terrainSlope.js';
import { selectionSideMeters, candidateSatelliteZooms, computeSelectionUvWindow, isPlaceholderImageStats } from './satelliteAlign.js';
import { createTerrainHeightSampler } from './terrainHeight.js';
import { initVegetation3D, rebuildVegetation3D } from './vegetation3d.js';

// 共享变量声明 — 通过 window.* 跨模块共享（不使用 let+window 双绑定）
window.map2d = undefined;
window.marker2d = undefined;
window.selectionRect = undefined;
window.raycaster = undefined;
window.mouse = undefined;
// 叠加浓度滑块只在“卫星影像 + FS 叠加”模式下显示
window.syncOverlayVisibility = function () {
    const tm = document.getElementById('textureMode');
    const group = document.getElementById('demoOverlayGroup');
    if (tm && group) group.classList.toggle('hidden', tm.value !== 'satelliteFs');
};

// 共享原始类型直接挂在 window 上（其他模块通过 window.* 读取）
window.activeLat = 36.2500;
window.activeLon = 117.1000;
window.activeName = '泰山';
window.fetchedElevationGrid = null;

function selectPreset(lon, lat, name) {
    window.activeLon = lon;
    window.activeLat = lat;
    window.activeName = name;

    document.getElementById('mapLon').innerText = lon.toFixed(4);
    document.getElementById('mapLat').innerText = lat.toFixed(4);
    window.marker2d.setLatLng([lat, lon]);
    window.drawSelectionBox(lat, lon);

    generate3DTerrain();
}

function updateLabelOffset(value) {
    document.getElementById('labelOffsetVal').innerText = value + " 米";
    if (window.labelGroup && window.terrainMesh) {
        const exaggeration = parseFloat(document.getElementById('exaggeration').value);
        window.labelGroup.children.forEach(sprite => {
            if (sprite.userData && sprite.userData.baseY !== undefined) {
                const lift = sprite.userData.liftMeters || 0;
                sprite.position.y = sprite.userData.baseY + (parseFloat(value) + lift) * exaggeration;
            }
        });
    }
}

function updateWaterPlane(height) {
    const exaggeration = parseFloat(document.getElementById('exaggeration').value);
    document.getElementById('waterHeightVal').innerText = parseFloat(height).toFixed(0) + " 米";

    if (window.terrainMesh && window.terrainMesh.material.uniforms && window.terrainMesh.material.uniforms.uWaterHeight) {
        window.terrainMesh.material.uniforms.uWaterHeight.value = height * exaggeration;
    }
}

function updateSunDirection(azimuth) {
    document.getElementById('lightAzimuthVal').innerText = azimuth + "°";
    if (window.terrainMesh) {
        const phi = (90 - 45) * Math.PI / 180;
        const theta = azimuth * Math.PI / 180;
        const sunVector = new THREE.Vector3(
            Math.sin(phi) * Math.sin(theta),
            Math.cos(phi),
            Math.sin(phi) * Math.cos(theta)
        ).normalize();
        window.terrainMesh.material.uniforms.uSunDirection.value.copy(sunVector);
    }
}

function updateContourWidth(width) {
    document.getElementById('contourLineWidthVal').innerText = width + " 像素";
    if (window.terrainMesh) {
        window.terrainMesh.material.uniforms.uContourLineWidth.value = parseFloat(width);
    }
}

// ==========================================
// 卫星贴图：地面正方形选区 + 非空白 zoom 自适应 + Plate Carrée UV 子窗口裁剪
// ==========================================
function loadSatelliteTexture(material, requestedMode) {
    const meshPhysicalSize = parseFloat(document.getElementById('meshSize').value);
    const centerLat = window.activeLat, centerLon = window.activeLon;
    const mode = requestedMode || document.getElementById('textureMode').value;
    const groundSideM = selectionSideMeters(meshPhysicalSize);
    const isOverseas = centerLat < 18 || centerLat > 54 || centerLon < 73 || centerLon > 135;
    const candidates = candidateSatelliteZooms(centerLat, groundSideM, isOverseas);

    const fallback = (msg) => {
        // 只改本材质 uniform，不改全局下拉框（防止过期异步请求回写 UI 状态）
        material.uniforms.uSatUvOffset.value.set(0, 0);
        material.uniforms.uSatUvScale.value.set(1, 1);
        material.uniforms.uTextureMode.value = mode === 'satelliteFs' ? 2.0 : 0.0;
        material.needsUpdate = true;
        if (mode === document.getElementById('textureMode').value) {
            window.showBanner(msg, true);
            window.syncOverlayVisibility?.();
        }
        return false;
    };

    // 拉一张静态图并检测是否为天地图灰白占位图；占位图自动尝试更低 zoom（不写死国外=12）
    const tryLoadAtZoom = (zoom) => new Promise((resolve) => {
        const url = `/api/tiles/static?lon=${centerLon}&lat=${centerLat}&zoom=${zoom}`;
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => {
            try {
                const canvas = document.createElement('canvas');
                canvas.width = img.width; canvas.height = img.height;
                const ctx = canvas.getContext('2d');
                ctx.drawImage(img, 0, 0);
                const d = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
                const colors = new Set();
                let s = 0, s2 = 0, n = 0;
                for (let i = 0; i < d.length; i += 64) {
                    const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
                    s += lum; s2 += lum * lum; n++;
                    colors.add((d[i] >> 3) * 1024 + (d[i + 1] >> 3) * 32 + (d[i + 2] >> 3));
                }
                const mean = s / n, std = Math.sqrt(Math.max(0, s2 / n - mean * mean));
                if (isPlaceholderImageStats({ std, approxColors: colors.size })) {
                    resolve({ zoom, placeholder: true });
                    return;
                }
                resolve({ zoom, placeholder: false, canvas });
            } catch (e) {
                resolve({ zoom, placeholder: true });
            }
        };
        img.onerror = () => resolve({ zoom, placeholder: true });
        img.src = url;
    });

    return (async () => {
        material.uniforms.uSatUvOffset.value.set(0, 0);
        material.uniforms.uSatUvScale.value.set(1, 1);
        for (const z of candidates) {
            const res = await tryLoadAtZoom(z);
            if (res.placeholder) {
                console.warn(`天地图 zoom=${z} 为空白/占位图，尝试更低 zoom`);
                continue;
            }
            const tex = new THREE.CanvasTexture(res.canvas);
            tex.needsUpdate = true;
            material.uniforms.uSatelliteTex.value = tex;
            const uvw = computeSelectionUvWindow(centerLat, centerLon, meshPhysicalSize, res.zoom);
            material.uniforms.uSatUvOffset.value.set(uvw.offsetU, uvw.offsetV);
            material.uniforms.uSatUvScale.value.set(uvw.scaleU, uvw.scaleV);
            material.uniforms.uTextureMode.value = mode === 'satelliteFs' ? 3.0 : 1.0;
            material.needsUpdate = true;
            window.lastSatelliteInfo = { zoom: res.zoom, uvWindow: uvw, coverageSideMeters: uvw.deltaDeg * 111320 };
            return true;
        }
        return fallback('天地图各精度均为空白图，已自动降级');
    })();
}

// ==========================================
// 核心优化2：并行拉取 DEM 与卫星贴图 + 递增请求序号防旧请求覆盖新地形
// ==========================================
let terrainLoadSeq = 0;

function disposeTemporaryMaterial(material) {
    if (!material) return;
    const tex = material.uniforms?.uSatelliteTex?.value;
    if (tex && typeof tex.dispose === 'function') tex.dispose();
    material.dispose();
}

let lastTerrainGeoKey = null;
async function generate3DTerrain() {
    const seq = ++terrainLoadSeq;
    const tStart = performance.now();
    const loadingEl = document.getElementById('loading');
    loadingEl.style.display = 'flex';
    document.getElementById('loadingTitle').innerText = "空间地形解析中...";
    document.getElementById('loadingText').innerText = "正在并行获取真实高程 DEM 与卫星遥感贴图...";

    // 快照本次请求的参数与选区（异步过程中用户切换地点不影响本次计算一致性）
    const lat = window.activeLat, lon = window.activeLon, name = window.activeName;
    const gridSize = parseInt(document.getElementById('gridSize').value);
    const exaggeration = parseFloat(document.getElementById('exaggeration').value);
    const contourColor = document.getElementById('contourColor').value;
    const textureMode = document.getElementById('textureMode').value;
    const size = parseFloat(document.getElementById('meshSize').value);
    const geoKey = [lat.toFixed(5), lon.toFixed(5), size, exaggeration, gridSize].join(',');
    const geoChanged = geoKey !== lastTerrainGeoKey;
    lastTerrainGeoKey = geoKey;
    const contourLineWidth = parseFloat(document.getElementById('contourLineWidth').value);
    const azimuthVal = parseFloat(document.getElementById('lightAzimuth').value);

    const phi = (90 - 45) * Math.PI / 180;
    const theta = azimuthVal * Math.PI / 180;
    const sunVector = new THREE.Vector3(
        Math.sin(phi) * Math.sin(theta), Math.cos(phi), Math.sin(phi) * Math.cos(theta)
    ).normalize();
    const initialWaterHeight = parseFloat(document.getElementById('waterHeight').value) * exaggeration;

    let textureModeEnum = 0.0;
    if (textureMode === 'satellite') textureModeEnum = 1.0;
    else if (textureMode === 'riskMap') textureModeEnum = 2.0;
    else if (textureMode === 'satelliteFs') textureModeEnum = 3.0;

    // 先构建材质对象，不挂载场景；DEM 与卫星贴图立即并行发起（Promise.all 语义）
    const terrainMaterial = new THREE.ShaderMaterial({
        vertexShader: window.terrainVertexShader,
        fragmentShader: window.terrainFragmentShader,
        uniforms: {
            uShowContours: { value: 1.0 },
            uContourSpacing: { value: parseFloat(document.getElementById('contourSpacing').value) * exaggeration },
            uContourColor: { value: new THREE.Color(contourColor) },
            uContourLineWidth: { value: contourLineWidth },
            uTextureMode: { value: textureModeEnum },
            uSatelliteTex: { value: new THREE.Texture() },
            uSatUvOffset: { value: new THREE.Vector2(0, 0) },
            uSatUvScale: { value: new THREE.Vector2(1, 1) },
            uSunDirection: { value: sunVector },
            uWaterHeight: { value: initialWaterHeight },
            uPrecipitation: { value: 0 },
            uBaseVeg: { value: 0.7 },
            uSaturation: { value: 0.15 },
            uSoilC: { value: 13.6 },
            uTanPhi: { value: Math.tan(28 * Math.PI / 180) },
            uGammaZ: { value: 17 * 3.5 },
            uWaterRatio: { value: 9.81 / 17 },
            uExaggeration: { value: exaggeration },
            uFsOverlayAlpha: { value: 1.0 },
            uBetaRef: { value: 32.0 },
            uThicknessK: { value: 0.01 },
            uBedrockMask: { value: 1.0 },
            uBedrockSlope: { value: 55.0 },
            uTime: { value: 0.0 }
        },
        extensions: { derivatives: true }
    });

    const tDem0 = performance.now();
    const demPromise = window.fetchRealElevation(lat, lon);
    const tSat0 = performance.now();
    const satPromise = (textureMode === 'satellite' || textureMode === 'satelliteFs')
        ? loadSatelliteTexture(terrainMaterial, textureMode)
        : Promise.resolve(false);
    const satMsPromise = satPromise.then(v => ({ satMs: Math.round(performance.now() - tSat0), ok: v }));

    // 1. 等待 DEM
    const fetchedElevation = await demPromise;
    const demMs = Math.round(performance.now() - tDem0);
    if (seq !== terrainLoadSeq) { disposeTemporaryMaterial(terrainMaterial); return; } // 已有更新请求，丢弃过期结果
    window.fetchedElevationGrid = fetchedElevation;

    // 2. WebWorker 构建几何体
    const groundSpans = selectionGroundSpans(lat, size);
    const tGeom0 = performance.now();
    const geomData = await window.buildTerrainGeometryAsync(
        fetchedElevation, gridSize, size, exaggeration,
        lat, lon, groundSpans.x, groundSpans.z
    );
    const geomMs = Math.round(performance.now() - tGeom0);
    if (seq !== terrainLoadSeq) { disposeTemporaryMaterial(terrainMaterial); return; }

    const { positions, normals, uvs, indices, slopeDeg, minHeight, maxHeight } = geomData;
    const effGridSize = geomData.gridSize || gridSize;

    let spacing = parseFloat(document.getElementById('contourSpacing').value);
    const isAuto = document.getElementById('autoContourSpacing').checked;
    if (isAuto) {
        const heightDiff = maxHeight - minHeight;
        let autoSpacing = Math.max(5.0, heightDiff / 25.0);
        if (autoSpacing > 15.0) autoSpacing = Math.ceil(autoSpacing / 10.0) * 10.0;
        else autoSpacing = Math.ceil(autoSpacing / 5.0) * 5.0;
        spacing = autoSpacing;
        document.getElementById('contourSpacing').value = spacing;
        document.getElementById('contourSpacingVal').innerText = `${spacing.toFixed(0)} 米(自动适配)`;
    }
    terrainMaterial.uniforms.uContourSpacing.value = spacing * exaggeration;

    // 3. 等待并行中的卫星贴图也完成后，再原子替换场景中的地形（期间保留旧地形不闪空）
    const { satMs } = await satMsPromise;
    if (seq !== terrainLoadSeq) { disposeTemporaryMaterial(terrainMaterial); return; }

    // 清理旧资源并替换
    if (window.terrainMesh) {
        window.scene3d.remove(window.terrainMesh);
        window.terrainMesh.geometry.dispose();
        window.terrainMesh.material.dispose();
    }
    if (window.terrainSidesGroup) {
        window.scene3d.remove(window.terrainSidesGroup);
        window.terrainSidesGroup.traverse(child => {
            if (child.geometry) child.geometry.dispose();
            if (child.material) {
                if (Array.isArray(child.material)) child.material.forEach(m => m.dispose());
                else child.material.dispose();
            }
        });
    }
    window.terrainSidesGroup = new THREE.Group();
    window.scene3d.add(window.terrainSidesGroup);

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geometry.setAttribute('aSlopeDeg', new THREE.BufferAttribute(slopeDeg, 1));
    geometry.setIndex(new THREE.BufferAttribute(indices, 1)); // Three 自动识别 Uint16 / Uint32

    window.terrainMesh = new THREE.Mesh(geometry, terrainMaterial);
    window.terrainMesh.material.wireframe = document.getElementById('showWireframe').checked;
    window.scene3d.add(window.terrainMesh);

    // 阶段 5C：当前地表高度采样器（直接引用几何体实时 position 数组；5B 原地形变后自动生效）
    // 供降雨粒子落地判定与后续阶段 6 植被小树贴地共用
    window.terrainHeightSampler = createTerrainHeightSampler(positions, effGridSize, size);
    window.terrainHeightAt = (x, z) => (window.terrainHeightSampler ? window.terrainHeightSampler.sample(x, z) : null);

    // 阶段 5B：基线快照（局部坡体形变始终从该快照计算，地形重建时刷新；不修改 fetchedElevationGrid）
    window.terrainBaseline = {
        positions: new Float32Array(positions),
        slopeDeg: new Float32Array(slopeDeg),
        normals: new Float32Array(normals),
        minH: minHeight, maxH: maxHeight,
        gridSize: effGridSize, size, spans: groundSpans, exaggeration,
        geoKey
    };

    buildTerrainSidesAndBottom(positions, effGridSize, size, minHeight * exaggeration, maxHeight * exaggeration);
    renderContourLabels(minHeight, maxHeight, spacing, exaggeration);

    const waterHeightSlider = document.getElementById('waterHeight');
    waterHeightSlider.max = Math.ceil((maxHeight - minHeight) * 0.5 + minHeight);
    updateWaterPlane(parseFloat(waterHeightSlider.value));

    // UI 面板数据源标注
    const demMeta = window.lastDemFetchMeta || {};
    const sourceLabels = {
        geotiff: '本地 GeoTIFF SRTM 高程',
        terrarium: `SRTM 高程瓦片 (${demMeta.resolution}×${demMeta.resolution})`,
        'open-meteo': `Open-Meteo 高程 (${demMeta.resolution}×${demMeta.resolution})`,
        procedural: '程序化噪声 (高程接口全部失败)'
    };
    document.getElementById('measureName').innerText = name;
    document.getElementById('measureStyle').innerText = fetchedElevation
        ? (sourceLabels[demMeta.source] || 'SRTM 真实全球高程')
        : '智能地形生成 (本地重建)';
    document.getElementById('measureCoord').innerText = `${lon.toFixed(4)}, ${lat.toFixed(4)}`;
    document.getElementById('measureHeight').innerText = `${minHeight.toFixed(0)} - ${maxHeight.toFixed(0)} 米`;

    window.camera3d.position.set(size * 0.9, size * 0.9, size * 0.9);
    window.controls3d.target.set(0, (minHeight + maxHeight) * 0.5 * exaggeration, 0);
    // 视距上/下限与远裁剪面随选区尺寸、地形高差动态更新（防止滚轮无限后退把地形缩没）
    window.updateViewportBounds?.(size, minHeight * exaggeration, maxHeight * exaggeration);
    window.controls3d.update();

    setupRainParticles();
    // 阶段 6：地形重建后按当前网格位置与坡度重新生成/贴地植被小树（保留滑块当前覆盖率）
    rebuildVegetation3D(window.terrainMesh, exaggeration);
    if (window.rainPlaying) {
        window.rainSystemInstance?.setOpacity(1.0);
    }

    // 阶段 5A：首次生成或换地区/换选区/改几何参数后清空选中坡体并应用新地区山地 P70 自动坡角；
    // 仅切换贴图模式等不改变几何的重建保留当前点选并刷新高亮贴合。
    if (geoChanged) {
        window.clearPatchSelection?.({ reason: 'terrain' });
    } else {
        window.refreshPatchSelection?.();
    }
    window.applyDemoUniforms?.();
    loadingEl.style.display = 'none';
    window.isFirstRender = false;

    const totalMs = Math.round(performance.now() - tStart);
    window.lastTerrainPerf = {
        totalMs, demMs, satMs, geomMs, workerBuildMs: +(geomData.buildMs || 0).toFixed(2),
        cacheHit: demMeta.cacheHit ?? null, demSource: fetchedElevation ? (demMeta.source || 'unknown') : 'procedural',
        demResolution: demMeta.resolution || null, gridSize: effGridSize,
        indexType: indices.constructor.name, minHeight, maxHeight
    };

    if (fetchedElevation) {
        window.showBanner(`地形生成成功！DEM ${demMeta.resolution || '?'}×${demMeta.resolution || '?'}（${demMeta.cacheHit ? '内存缓存' : '实时获取'}），最大高差：${(maxHeight - minHeight).toFixed(0)}米`);
    } else {
        window.showBanner(`高程接口全部失败（含重试），已临时回退本地程序化地形噪声`, true);
    }
}

window.onload = async () => {
    window.initLeafletMap();
    window.initThree();
    initVegetation3D(window.scene3d);
    window.initRainSystem();
    window.initDemoPanel?.();
    window.initLlmPanel?.();

    window.raycaster = new THREE.Raycaster();
    window.mouse = new THREE.Vector2();
    const threeDiv = document.getElementById('threeCanvas');
    threeDiv.addEventListener('click', window.onCanvasClick);

    document.getElementById('generateBtn').addEventListener('click', generate3DTerrain);

    const doAiLocate = () => {
        const prompt = document.getElementById('aiPrompt').value.trim();
        if (!prompt) { window.showBanner("请输入地名后再点击定位", true); return; }
        window.callLLMToAnalyzeRegion(prompt);
    };
    document.getElementById('aiGenerateBtn').addEventListener('click', doAiLocate);
    document.getElementById('aiPrompt').addEventListener('keydown', (e) => {
        if (e.key === 'Enter') doAiLocate();
    });

    // 几何参数：标签即时刷新，地形重建统一走 120ms 防抖（连续拖动只触发一次，change 与尾随 input 合并）
    const debouncedGenerate = (() => {
        let timer = null;
        return () => {
            if (timer) clearTimeout(timer);
            timer = setTimeout(() => { timer = null; generate3DTerrain(); }, 120);
        };
    })();
    window.scheduleGenerateTerrain = debouncedGenerate;

    document.getElementById('exaggeration').addEventListener('input', (e) => {
        document.getElementById('exaggerationVal').innerText = e.target.value;
        debouncedGenerate();
    });
    document.getElementById('exaggeration').addEventListener('change', debouncedGenerate);

    document.getElementById('gridSize').addEventListener('input', (e) => {
        document.getElementById('gridSizeVal').innerText = e.target.value;
        debouncedGenerate();
    });
    document.getElementById('gridSize').addEventListener('change', debouncedGenerate);

    document.getElementById('meshSize').addEventListener('input', (e) => {
        document.getElementById('meshSizeVal').innerText = e.target.value + " 米";
        window.drawSelectionBox(window.activeLat, window.activeLon);
        debouncedGenerate();
    });
    document.getElementById('meshSize').addEventListener('change', debouncedGenerate);

    document.getElementById('contourSpacing').addEventListener('input', (e) => {
        document.getElementById('contourSpacingVal').innerText = e.target.value + " 米";
        if (window.terrainMesh && !document.getElementById('autoContourSpacing').checked) {
            const exaggeration = parseFloat(document.getElementById('exaggeration').value);
            window.terrainMesh.material.uniforms.uContourSpacing.value = parseFloat(e.target.value) * exaggeration;
        }
    });

    document.getElementById('contourColor').addEventListener('change', (e) => {
        if (window.terrainMesh) {
            window.terrainMesh.material.uniforms.uContourColor.value.set(e.target.value);
        }
    });

    document.getElementById('textureMode').addEventListener('change', () => {
        window.syncOverlayVisibility();
        generate3DTerrain();
    });
    window.syncOverlayVisibility();

    // === 可拖拽分隔条：调整侧栏宽度 ===
    const resizer = document.getElementById('sidebarResizer');
    const sidebar = document.getElementById('sidebar');
    let isDragging = false;
    let startX = 0;
    let startWidth = 0;

    resizer.addEventListener('mousedown', (e) => {
        isDragging = true;
        startX = e.clientX;
        startWidth = sidebar.offsetWidth;
        resizer.classList.add('dragging');
        document.body.style.cursor = 'col-resize';
        document.body.style.userSelect = 'none';
        e.preventDefault();
    });

    document.addEventListener('mousemove', (e) => {
        if (!isDragging) return;
        const delta = e.clientX - startX;
        const min = parseInt(getComputedStyle(sidebar).minWidth, 10) || 280;
        const max = parseInt(getComputedStyle(sidebar).maxWidth, 10) || 800;
        const newWidth = Math.min(max, Math.max(min, startWidth + delta));
        sidebar.style.width = newWidth + 'px';
    });

    document.addEventListener('mouseup', () => {
        if (!isDragging) return;
        isDragging = false;
        resizer.classList.remove('dragging');
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
    });

    // 双击恢复默认宽度
    resizer.addEventListener('dblclick', () => {
        sidebar.style.width = '380px';
    });

    generate3DTerrain();
};

// 显式挂载 HTML onclick 回调到 window（ESM 兼容）
// 以下函数定义在当前模块中，直接导出
window.selectPreset = selectPreset;
window.updateWaterPlane = updateWaterPlane;
window.updateSunDirection = updateSunDirection;
window.updateContourWidth = updateContourWidth;
window.updateLabelOffset = updateLabelOffset;
window.generate3DTerrain = generate3DTerrain;

// 以下函数在 HTML inline script 或各模块中已挂载到 window
// toggleMenu / toggleWireframe / toggleAutoSpacing / toggleLabels / applyRainPreset
// setRainTimeSpeed / toggleRainPlay / resetRainSimulation / onRainTimeSliderChange
// 它们由各自定义文件通过 window.xxx = xxx 导出，无需重复导出