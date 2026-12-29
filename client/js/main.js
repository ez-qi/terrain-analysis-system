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
                sprite.position.y = sprite.userData.baseY + parseFloat(value) * exaggeration;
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
function loadSatelliteTexture(material) {
    const meshPhysicalSize = parseFloat(document.getElementById('meshSize').value);
    const centerLat = window.activeLat, centerLon = window.activeLon;
    const groundSideM = selectionSideMeters(meshPhysicalSize);
    const isOverseas = centerLat < 18 || centerLat > 54 || centerLon < 73 || centerLon > 135;
    const candidates = candidateSatelliteZooms(centerLat, groundSideM, isOverseas);

    const fallback = (msg) => {
        window.showBanner(msg, true);
        const tmEl = document.getElementById('textureMode');
        material.uniforms.uSatUvOffset.value.set(0, 0);
        material.uniforms.uSatUvScale.value.set(1, 1);
        if (tmEl.value === 'satelliteFs') {
            tmEl.value = 'riskMap';
            material.uniforms.uTextureMode.value = 2.0;
        } else {
            tmEl.value = 'procedural';
            material.uniforms.uTextureMode.value = 0.0;
        }
        window.syncOverlayVisibility?.();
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
            material.uniforms.uTextureMode.value =
                document.getElementById('textureMode').value === 'satelliteFs' ? 3.0 : 1.0;
            material.needsUpdate = true;
            window.lastSatelliteInfo = { zoom: res.zoom, uvWindow: uvw, coverageSideMeters: uvw.deltaDeg * 111320 };
            return true;
        }
        return fallback('天地图各精度均为空白图，已自动降级');
    })();
}

// ==========================================
// 核心优化2：使用 async/await 彻底解决模型白屏卡顿问题
// ==========================================
async function generate3DTerrain() {
    const loadingEl = document.getElementById('loading');
    loadingEl.style.display = 'flex';
    document.getElementById('loadingTitle').innerText = "空间地形解析中...";
    document.getElementById('loadingText').innerText = `正在向高程库获取坐标 [${window.activeLon.toFixed(3)}, ${window.activeLat.toFixed(4)}] 的真实DEM网格...`;

    // 1. 获取高程数据
    window.fetchedElevationGrid = await fetchRealElevation(window.activeLat, window.activeLon);

    const gridSize = parseInt(document.getElementById('gridSize').value);
    const exaggeration = parseFloat(document.getElementById('exaggeration').value);
    const contourColor = document.getElementById('contourColor').value;
    const textureMode = document.getElementById('textureMode').value;
    const size = parseFloat(document.getElementById('meshSize').value);
    const contourLineWidth = parseFloat(document.getElementById('contourLineWidth').value);

    // 清理旧资源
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

    // 通过 WebWorker 异步构建几何体数据（失败回退主线程同步）
    const groundSpans = selectionGroundSpans(window.activeLat, parseFloat(document.getElementById('meshSize').value));
    const geomData = await buildTerrainGeometryAsync(
        window.fetchedElevationGrid, gridSize, size, exaggeration,
        window.activeLat, window.activeLon, groundSpans.x, groundSpans.z
    );

    const { positions, normals, uvs, indices, slopeDeg, minHeight, maxHeight } = geomData;

    // 组装 Three.js BufferGeometry
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geometry.setAttribute('aSlopeDeg', new THREE.BufferAttribute(slopeDeg, 1));
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));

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

    const azimuthVal = parseFloat(document.getElementById('lightAzimuth').value);
    const phi = (90 - 45) * Math.PI / 180;
    const theta = azimuthVal * Math.PI / 180;
    const sunVector = new THREE.Vector3(
        Math.sin(phi) * Math.sin(theta),
        Math.cos(phi),
        Math.sin(phi) * Math.cos(theta)
    ).normalize();

    const initialWaterHeight = parseFloat(document.getElementById('waterHeight').value) * exaggeration;

    let textureModeEnum = 0.0;
    if (textureMode === 'satellite') textureModeEnum = 1.0;
    else if (textureMode === 'riskMap') textureModeEnum = 2.0;
    else if (textureMode === 'satelliteFs') textureModeEnum = 3.0;

    const terrainMaterial = new THREE.ShaderMaterial({
        vertexShader: window.terrainVertexShader,
        fragmentShader: window.terrainFragmentShader,
        uniforms: {
            uShowContours: { value: 1.0 },
            uContourSpacing: { value: spacing * exaggeration },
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
            uTime: { value: 0.0 }
        },
        extensions: { derivatives: true }
    });

    window.terrainMesh = new THREE.Mesh(geometry, terrainMaterial);
    window.terrainMesh.material.wireframe = document.getElementById('showWireframe').checked;
    window.scene3d.add(window.terrainMesh);

    buildTerrainSidesAndBottom(positions, gridSize, size, minHeight * exaggeration, maxHeight * exaggeration);
    renderContourLabels(minHeight, maxHeight, spacing, exaggeration);

    const waterHeightSlider = document.getElementById('waterHeight');
    waterHeightSlider.max = Math.ceil((maxHeight - minHeight) * 0.5 + minHeight);
    updateWaterPlane(parseFloat(waterHeightSlider.value));

    // UI面板数据展示
    document.getElementById('measureName').innerText = window.activeName;
    document.getElementById('measureStyle').innerText = window.fetchedElevationGrid ? "SRTM 真实全球高程" : "智能地形生成 (本地重建)";
    document.getElementById('measureCoord').innerText = `${window.activeLon.toFixed(4)}, ${window.activeLat.toFixed(4)}`;
    document.getElementById('measureHeight').innerText = `${minHeight.toFixed(0)} - ${maxHeight.toFixed(0)} 米`;

    window.camera3d.position.set(size * 0.9, size * 0.9, size * 0.9);
    window.controls3d.target.set(0, (minHeight + maxHeight) * 0.5 * exaggeration, 0);
    window.controls3d.update();

    // ==========================================
    // 强制等待：如果需要卫星贴图，必须等待下载完成再关闭Loading遮罩
    // ==========================================
    if (textureMode === 'satellite' || textureMode === 'satelliteFs') {
        await loadSatelliteTexture(terrainMaterial);
    }

    // 重建降雨粒子系统
    setupRainParticles();

    // 恢复暂停时的水位状态
    if (window.rainPlaying) {
        window.rainSystemInstance?.setOpacity(1.0);
    }

    window.applyDemoUniforms?.();
    loadingEl.style.display = 'none'; // 此时资源全部就绪，关闭加载遮罩
    window.isFirstRender = false;

    if (window.fetchedElevationGrid) {
        window.showBanner(`地形生成成功！范围：${(size / 1000).toFixed(1)}千米，最大高差：${(maxHeight - minHeight).toFixed(0)}米`);
    } else {
        window.showBanner(`高程接口超时，已自动适配本地程序化地形噪声渲染`);
    }
}

window.onload = async () => {
    window.initLeafletMap();
    window.initThree();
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

    // 几何参数：拖动时只更新文字，松手（change）自动重建地形，不必再去找底部按钮
    document.getElementById('exaggeration').addEventListener('input', (e) => {
        document.getElementById('exaggerationVal').innerText = e.target.value;
    });
    document.getElementById('exaggeration').addEventListener('change', generate3DTerrain);

    document.getElementById('gridSize').addEventListener('input', (e) => {
        document.getElementById('gridSizeVal').innerText = e.target.value;
    });
    document.getElementById('gridSize').addEventListener('change', generate3DTerrain);

    document.getElementById('meshSize').addEventListener('input', (e) => {
        document.getElementById('meshSizeVal').innerText = e.target.value + " 米";
        window.drawSelectionBox(window.activeLat, window.activeLon);
    });
    document.getElementById('meshSize').addEventListener('change', generate3DTerrain);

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