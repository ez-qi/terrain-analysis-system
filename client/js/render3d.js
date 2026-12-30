// Three.js 三维 WebGL 渲染管线与标准覆盖模式

import { computeCameraBounds } from './cameraBounds.js';

// 共享变量挂在 window 上，方便其他 ESM 模块访问
window.scene3d = undefined;
window.camera3d = undefined;
window.renderer3d = undefined;
window.controls3d = undefined;
window.terrainMesh = undefined;
window.terrainSidesGroup = undefined;
window.labelGroup = undefined;
window.bannerTimer = undefined;
window.satelliteTexture = undefined;
window.lastMinHeight = 0;
window.lastMaxHeight = 0;
window.isFirstRender = false;
window.viewportBounds = undefined;

// 按当前选区尺寸与地形高差动态设置相机裁剪面与 OrbitControls 视距/平移边界，
// 解决滚轮无限后退导致地形缩小直至被远裁剪面裁掉的问题。
function updateViewportBounds(size, minHeight = 0, maxHeight = 0) {
    if (!window.camera3d || !window.controls3d) return null;
    const cam = window.camera3d;
    const controls = window.controls3d;
    const bounds = computeCameraBounds({ size, minHeight, maxHeight, fovDeg: cam.fov });
    window.viewportBounds = bounds;

    controls.minDistance = bounds.minDistance;
    controls.maxDistance = bounds.maxDistance;

    cam.near = bounds.near;
    cam.far = bounds.far;
    cam.updateProjectionMatrix();

    // 当前机位若落在新边界之外（如刚切换选区大小、或旧状态残留），夹回边界内
    const offset = cam.position.clone().sub(controls.target);
    const dist = offset.length();
    if (dist > bounds.maxDistance) {
        offset.setLength(bounds.maxDistance);
        cam.position.copy(controls.target).add(offset);
    } else if (dist < bounds.minDistance) {
        if (dist < 1e-6) offset.set(0, 0, bounds.defaultDistance);
        offset.setLength(bounds.minDistance);
        cam.position.copy(controls.target).add(offset);
    }
    controls.update();
    return bounds;
}

function initThree() {
    const container = document.getElementById('threeCanvas');

    window.scene3d = new THREE.Scene();
    window.scene3d.background = new THREE.Color(0x0b0f19);

    window.camera3d = new THREE.PerspectiveCamera(45, container.clientWidth / container.clientHeight, 0.1, 10000);
    window.camera3d.position.set(0, 900, 1200);

    const ambientLight = new THREE.AmbientLight(0xffffff, 0.65);
    window.scene3d.add(ambientLight);
    const directionalLight = new THREE.DirectionalLight(0xffffff, 0.85);
    directionalLight.position.set(1000, 1200, 700);
    window.scene3d.add(directionalLight);

    const grid = new THREE.GridHelper(5000, 50, 0x334155, 0x1e293b);
    grid.position.y = -1;
    window.scene3d.add(grid);

    window.terrainSidesGroup = new THREE.Group();
    window.scene3d.add(window.terrainSidesGroup);

    window.renderer3d = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    window.renderer3d.setPixelRatio(window.devicePixelRatio);
    window.renderer3d.setSize(container.clientWidth, container.clientHeight);
    window.renderer3d.domElement.style.display = 'block';
    container.appendChild(window.renderer3d.domElement);

    window.controls3d = new THREE.OrbitControls(window.camera3d, window.renderer3d.domElement);
    window.controls3d.enableDamping = true;
    window.controls3d.target.set(0, 0, 0);
    // 初始化视距边界与裁剪面（首次地形加载完成后 main.js 会按实际 size / 高差再更新一次）
    const meshSizeEl = document.getElementById('meshSize');
    const initSize = meshSizeEl ? (parseFloat(meshSizeEl.value) || 2400) : 2400;
    updateViewportBounds(initSize, 0, 0);
    window.controls3d.update();

    window.addEventListener('resize', onWindowResize);
    // 区分单击选坡与拖拽旋转视角：位移超过 5px 视为拖拽，不触发坡体点选
    window.renderer3d.domElement.addEventListener('pointerdown', (e) => {
        pointerDownInfo = { x: e.clientX, y: e.clientY, ts: performance.now() };
    });

    const data = new Uint8Array([200, 200, 200, 255, 200, 200, 200, 255, 200, 200, 200, 255, 200, 200, 200, 255]);
    window.satelliteTexture = new THREE.DataTexture(data, 2, 2, THREE.RGBAFormat);
    window.satelliteTexture.needsUpdate = true;

    animate();
}

function onWindowResize() {
    const container = document.getElementById('threeCanvas');
    if (!window.renderer3d || !window.camera3d) return;
    window.camera3d.aspect = container.clientWidth / container.clientHeight;
    window.camera3d.updateProjectionMatrix();
    window.renderer3d.setSize(container.clientWidth, container.clientHeight);
}

let lastLabelVisibilityCheck = 0;
let pointerDownInfo = null;

// 按当前地形网格（高度数组）双线性采样任意 (x, z) 的视觉地表高度，用于标注视线遮挡判断
function terrainVisualHeightAt(x, z) {
    const mesh = window.terrainMesh;
    if (!mesh || !mesh.geometry) return null;
    const pos = mesh.geometry.attributes.position.array;
    const vertsPerSide = Math.round(Math.sqrt(pos.length / 3));
    const segs = vertsPerSide - 1;
    if (segs < 1) return null;
    const size = parseFloat(document.getElementById('meshSize').value) || 2400;
    const u = x / size + 0.5;
    const v = z / size + 0.5;
    if (u < 0 || u > 1 || v < 0 || v > 1) return null;
    const fc = u * segs, fr = v * segs;
    const c0 = Math.min(segs - 1, Math.floor(fc));
    const r0 = Math.min(segs - 1, Math.floor(fr));
    const tx = fc - c0, tz = fr - r0;
    const hAt = (r, c) => pos[(r * vertsPerSide + c) * 3 + 1];
    const h00 = hAt(r0, c0), h01 = hAt(r0, c0 + 1), h10 = hAt(r0 + 1, c0), h11 = hAt(r0 + 1, c0 + 1);
    return (h00 * (1 - tx) + h01 * tx) * (1 - tz) + (h10 * (1 - tx) + h11 * tx) * tz;
}

// 从相机向标注锚点做视线采样：若中途进入地表以下，说明被山体遮挡，整块淡出（避免文字被裁半截）
function updateContourLabelVisibility() {
    if (!window.labelGroup || !window.camera3d || !window.terrainMesh) return;
    const cam = window.camera3d.position;
    for (const sprite of window.labelGroup.children) {
        const p = sprite.position;
        const dx = p.x - cam.x, dy = p.y - cam.y, dz = p.z - cam.z;
        let occluded = false;
        const samples = 14;
        for (let s = 1; s <= samples; s++) {
            const t = 0.08 + (s / samples) * 0.84;
            const px = cam.x + dx * t, py = cam.y + dy * t, pz = cam.z + dz * t;
            const th = terrainVisualHeightAt(px, pz);
            if (th !== null && py < th - 3) { occluded = true; break; }
        }
        sprite.userData.targetVisible = !occluded;
    }
}

// 标注透明度平滑过渡到目标值（避免经过山脊轮廓时突然闪断）
function updateContourLabelFade() {
    if (!window.labelGroup) return;
    for (const sprite of window.labelGroup.children) {
        const target = sprite.userData.targetVisible === false ? 0 : 1;
        const cur = sprite.material.opacity;
        const next = cur + (target - cur) * 0.25;
        sprite.material.opacity = Math.abs(next - target) < 0.02 ? target : next;
        sprite.visible = sprite.material.opacity > 0.02;
    }
}

function animate() {
    requestAnimationFrame(animate);
    if (window.terrainMesh && window.terrainMesh.material && window.terrainMesh.material.uniforms && window.terrainMesh.material.uniforms.uTime) {
        window.terrainMesh.material.uniforms.uTime.value += 0.01;
    }
    if (window.controls3d) window.controls3d.update();
    clampOrbitTarget();
    const labelNow = performance.now();
    if (labelNow - lastLabelVisibilityCheck > 80) {
        lastLabelVisibilityCheck = labelNow;
        updateContourLabelVisibility();
    }
    updateContourLabelFade();
    if (window.renderer3d) window.renderer3d.render(window.scene3d, window.camera3d);
}

// 平移（右键/双指拖拽）目标点限制在选区水平范围与地形高程范围内，防止把地形拖出视野
function clampOrbitTarget() {
    const b = window.viewportBounds;
    if (!b || !window.controls3d || !window.camera3d) return;
    const t = window.controls3d.target;
    const cx = Math.max(-b.panLimitXZ, Math.min(b.panLimitXZ, t.x));
    const cy = Math.max(b.panMinY, Math.min(b.panMaxY, t.y));
    const cz = Math.max(-b.panLimitXZ, Math.min(b.panLimitXZ, t.z));
    const dx = cx - t.x, dy = cy - t.y, dz = cz - t.z;
    if (dx === 0 && dy === 0 && dz === 0) return;
    t.x = cx; t.y = cy; t.z = cz;
    window.camera3d.position.x += dx;
    window.camera3d.position.y += dy;
    window.camera3d.position.z += dz;
}

function disposeGroup(group) {
    while (group && group.children.length > 0) {
        const child = group.children[0];
        if (child.geometry) {
            child.geometry.dispose();
        }
        if (child.material) {
            if (Array.isArray(child.material)) {
                child.material.forEach(mat => mat.dispose());
            } else {
                child.material.dispose();
            }
        }
        group.remove(child);
    }
}

function disposeTerrain() {
    if (window.terrainMesh) {
        if (window.terrainMesh.geometry) window.terrainMesh.geometry.dispose();
        if (window.terrainMesh.material) window.terrainMesh.material.dispose();
        window.scene3d.remove(window.terrainMesh);
        window.terrainMesh = null;
    }
    // 清理降雨粒子系统
    cleanupRainSystem();

    disposeGroup(window.terrainSidesGroup);
    if (window.labelGroup) {
        disposeGroup(window.labelGroup);
    }
}

function computeContourSpacing(size, exaggeration) {
    if (document.getElementById('autoContourSpacing').checked) {
        return Math.max(15, size / 10) * exaggeration;
    }
    return parseFloat(document.getElementById('contourSpacing').value) * exaggeration;
}

function generate3DTerrain() {
    const gridSize = parseInt(document.getElementById('gridSize').value, 10);
    const size = parseFloat(document.getElementById('meshSize').value);
    const exaggeration = parseFloat(document.getElementById('exaggeration').value);
    const textureMode = document.getElementById('textureMode').value;
    const contourColor = new THREE.Color(document.getElementById('contourColor').value);
    const waterHeight = parseFloat(document.getElementById('waterHeight').value) * exaggeration;
    const contourSpacing = computeContourSpacing(size, exaggeration);

    // 同步UI：滑块显示缩放后的实际米数，自动模式附带标注
    try {
        const displaySpacing = contourSpacing / exaggeration;
        const contourInput = document.getElementById('contourSpacing');
        const contourValEl = document.getElementById('contourSpacingVal');
        const isAuto = document.getElementById('autoContourSpacing')?.checked;
        if (contourInput) contourInput.value = displaySpacing;
        if (contourValEl) contourValEl.innerText = `${displaySpacing.toFixed(0)} 米 ${isAuto ? ' (自动适配)' : ''}`;
    } catch (e) {
        // 忽略DOM访问错误（非浏览器环境或测试时）
        console.warn('无法回写等高线UI', e);
    }

    showBanner('正在生成3D地形...', false);

    fetchRealElevation(activeLat, activeLon).then((elevationGrid) => {
        disposeTerrain();

        const geometry = new THREE.PlaneGeometry(size, size, gridSize, gridSize);
        geometry.rotateX(-Math.PI / 2);

        const positions = geometry.attributes.position.array;
        let minH = Infinity;
        let maxH = -Infinity;

        for (let i = 0; i < positions.length; i += 3) {
            const x = positions[i];
            const z = positions[i + 2];
            const u = (x / size) + 0.5;
            const v = (z / size) + 0.5;
            let height = 0;

            if (elevationGrid) {
                height += interpolateHeight(u, v, elevationGrid) * exaggeration;
            }
            height += fbm(u * 5.0, v * 5.0) * 180.0 * exaggeration;
            positions[i + 1] = height;
            minH = Math.min(minH, height);
            maxH = Math.max(maxH, height);
        }

        geometry.computeVertexNormals();

        const uniforms = {
            uShowContours: { value: 1.0 },
            uContourSpacing: { value: contourSpacing },
            uContourColor: { value: contourColor },
            uContourLineWidth: { value: parseFloat(document.getElementById('contourLineWidth').value) },
            uTextureMode: { value: textureMode === 'satellite' ? 1.0 : 0.0 },
            uSatelliteTex: { value: window.satelliteTexture },
            uSunDirection: { value: new THREE.Vector3(0.4, 0.8, 0.3).normalize() },
            uWaterHeight: { value: waterHeight },
            uTime: { value: 0.0 }
        };

        const terrainMaterial = new THREE.ShaderMaterial({
            vertexShader: terrainVertexShader,
            fragmentShader: terrainFragmentShader,
            uniforms,
            side: THREE.DoubleSide
        });

        window.terrainMesh = new THREE.Mesh(geometry, terrainMaterial);
        window.terrainMesh.receiveShadow = true;
        window.terrainMesh.castShadow = false;
        window.scene3d.add(window.terrainMesh);

        if (textureMode === 'satellite') {
            loadSatelliteTexture(terrainMaterial);
        }

        window.lastMinHeight = minH;
        window.lastMaxHeight = maxH;

        if (window.terrainSidesGroup) {
            // 清理降雨粒子系统
            cleanupRainSystem();

            disposeGroup(window.terrainSidesGroup);
        }
        window.terrainSidesGroup = new THREE.Group();
        window.scene3d.add(window.terrainSidesGroup);
        buildTerrainSidesAndBottom(positions, gridSize, size, minH, maxH);

        renderContourLabels(minH, maxH, contourSpacing, exaggeration);

        const center = new THREE.Vector3(0, (minH + maxH) / 2, 0);
        window.controls3d.target.copy(center);
        window.controls3d.update();

        document.getElementById('measureName').innerText = activeName;
        document.getElementById('measureCoord').innerText = `${activeLon.toFixed(4)}, ${activeLat.toFixed(4)}`;

        setTimeout(() => {
            const loadingEl = document.getElementById('loading');
            if (loadingEl) loadingEl.style.display = 'none';
        }, 300);
    }).catch((error) => {
        showBanner(`地形生成失败：${error.message}`, true);
        const loadingEl = document.getElementById('loading');
        if (loadingEl) loadingEl.style.display = 'none';
    });
}

// ==================== 阶段 5A：坡体点选圆环 + A—B 剖面线 + A/B 标注 ====================
function disposePatchGroup() {
    if (!window.patchHighlightGroup) return;
    for (const child of [...window.patchHighlightGroup.children]) {
        child.geometry?.dispose?.();
        const mat = child.material;
        if (Array.isArray(mat)) mat.forEach(m => { m.map?.dispose?.(); m.dispose(); });
        else if (mat) { mat.map?.dispose?.(); mat.dispose(); }
        window.patchHighlightGroup.remove(child);
    }
    window.scene3d?.remove(window.patchHighlightGroup);
    window.patchHighlightGroup = null;
}

function clearPatchHighlight() {
    disposePatchGroup();
}

function makePatchTextSprite(text, accentColor, sizeWorld) {
    const cv = document.createElement('canvas');
    cv.width = 128; cv.height = 128;
    const ctx = cv.getContext('2d');
    ctx.clearRect(0, 0, 128, 128);
    ctx.font = 'bold 88px "Segoe UI", Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(4, 10, 20, 0.95)';
    ctx.lineWidth = 14;
    ctx.strokeText(text, 64, 68);
    ctx.fillStyle = accentColor;
    ctx.fillText(text, 64, 68);
    const tex = new THREE.CanvasTexture(cv);
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false });
    const sp = new THREE.Sprite(mat);
    sp.scale.set(sizeWorld * 0.042, sizeWorld * 0.042, 1);
    sp.renderOrder = 22;
    return sp;
}

/**
 * 在 3D 场景绘制选中坡体圆环、圆心点、贴合地表的 A—B 剖面折线与 A/B 端点标注。
 * @param {{u:number, v:number, radiusWorld:number, profile:Array<{u:number,v:number}>}} opts
 */
function renderPatchHighlight({ u, v, radiusWorld, profile }) {
    if (!window.scene3d || !window.terrainMesh || !THREE) return null;
    disposePatchGroup();
    const group = new THREE.Group();
    group.name = 'patchHighlightGroup';
    const size = parseFloat(document.getElementById('meshSize').value) || 5000;
    const lift = Math.max(4, size * 0.0018); // 视觉单位抬升，避免与地形面共面闪烁

    // 1. 选中圆环（圆半径 R 以世界平面单位计，钳在选区 [0,1] UV 内）
    const ringPts = [];
    for (let i = 0; i < 96; i++) {
        const a = (i / 96) * Math.PI * 2;
        const uu = Math.min(1, Math.max(0, u + Math.cos(a) * radiusWorld / size));
        const vv = Math.min(1, Math.max(0, v + Math.sin(a) * radiusWorld / size));
        const x = (uu - 0.5) * size, z = (vv - 0.5) * size;
        const y = (terrainVisualHeightAt(x, z) ?? 0) + lift;
        ringPts.push(new THREE.Vector3(x, y, z));
    }
    const ringCurve = new THREE.CatmullRomCurve3(ringPts, true, 'centripetal', 0.5);
    const tubeR = Math.max(3.5, size * 0.0024); // 细管半径让圆环在远距离截图下清晰可见（WebGL 原生 lineWidth 恒为 1px）
    const ringGeo = new THREE.TubeGeometry(ringCurve, 128, tubeR, 6, true);
    const ringMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.95, depthTest: false, depthWrite: false });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.renderOrder = 20;
    group.add(ring);

    // 2. A—B 剖面细管（沿地形表面走，肉眼可直接比对剖面形状）
    if (profile && profile.length >= 2) {
        const abPts = profile.map(p => {
            const x = (p.u - 0.5) * size, z = (p.v - 0.5) * size;
            return new THREE.Vector3(x, (terrainVisualHeightAt(x, z) ?? 0) + lift * 1.6, z);
        });
        const abCurve = new THREE.CatmullRomCurve3(abPts, false, 'centripetal', 0.5);
        const abGeo = new THREE.TubeGeometry(abCurve, 96, tubeR * 0.95, 6, false);
        const abMat = new THREE.MeshBasicMaterial({ color: 0xfacc15, transparent: true, opacity: 1.0, depthTest: false, depthWrite: false });
        const abLine = new THREE.Mesh(abGeo, abMat);
        abLine.renderOrder = 21;
        group.add(abLine);

        const pa = profile[0], pb = profile[profile.length - 1];
        for (const [label, p, color] of [['A', pa, '#38bdf8'], ['B', pb, '#facc15']]) {
            const x = (p.u - 0.5) * size, z = (p.v - 0.5) * size;
            const y = (terrainVisualHeightAt(x, z) ?? 0) + size * 0.022;
            const sp = makePatchTextSprite(label, color, size);
            sp.position.set(x, y, z);
            group.add(sp);
        }
    }

    // 3. 圆心标记点
    const cx = (u - 0.5) * size, cz = (v - 0.5) * size;
    const dotGeo = new THREE.SphereGeometry(Math.max(6, size * 0.007), 16, 16);
    const dotMat = new THREE.MeshBasicMaterial({ color: 0xfacc15, depthTest: false, depthWrite: false });
    const dot = new THREE.Mesh(dotGeo, dotMat);
    dot.position.set(cx, (terrainVisualHeightAt(cx, cz) ?? 0) + lift * 1.8, cz);
    dot.renderOrder = 22;
    group.add(dot);

    window.scene3d.add(group);
    window.patchHighlightGroup = group;
    return group;
}

window.clearPatchHighlight = clearPatchHighlight;
window.renderPatchHighlight = renderPatchHighlight;

function onCanvasClick(event) {
    if (!window.terrainMesh || !window.renderer3d) return;

    // 拖拽旋转视角松手产生的 click 不触发选坡（无 pointerdown 的合成 click 视为单击）
    if (pointerDownInfo) {
        const dt = performance.now() - pointerDownInfo.ts;
        const moved = Math.hypot(event.clientX - pointerDownInfo.x, event.clientY - pointerDownInfo.y);
        pointerDownInfo = null;
        if (moved > 5 && dt < 2000) return;
    }

    const rect = window.renderer3d.domElement.getBoundingClientRect();
    if (!window.mouse) window.mouse = new THREE.Vector2();
    if (!window.raycaster) window.raycaster = new THREE.Raycaster();
    window.mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    window.mouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;

    window.raycaster.setFromCamera(window.mouse, window.camera3d);
    const intersects = window.raycaster.intersectObject(window.terrainMesh, false);
    if (intersects.length > 0) {
        const point = intersects[0].point;
        const exag = parseFloat(document.getElementById('exaggeration')?.value) || 1.5;
        const elevReal = point.y / exag;
        const measureEl = document.getElementById('measureHeight');
        if (measureEl) measureEl.innerText = `${elevReal.toFixed(1)} 米（海拔）`;

        const size = parseFloat(document.getElementById('meshSize')?.value) || 5000;
        const u = Math.min(1, Math.max(0, point.x / size + 0.5));
        const v = Math.min(1, Math.max(0, point.z / size + 0.5));
        window.lastPickedPoint = { x: point.x, y: point.y, z: point.z, u, v, elevReal };
        window.selectPatchAtUV?.({ u, v, point: { x: point.x, y: point.y, z: point.z } });
    }
}

function showBanner(message, persistent = false) {
    const banner = document.getElementById('notification-banner');
    if (!banner) return;
    banner.innerText = message;
    banner.style.display = 'block';
    if (!persistent) {
        clearTimeout(window.bannerTimer);
        window.bannerTimer = setTimeout(() => {
            banner.style.display = 'none';
        }, 4000);
    }
}

function loadSatelliteTexture(material) {
    if (!material || !material.uniforms) return;

    const loadingEl = document.getElementById('loading');
    const loadingTitle = document.getElementById('loadingTitle');
    const loadingText = document.getElementById('loadingText');
    if (loadingEl) {
        loadingEl.style.display = 'flex';
        loadingTitle.innerText = '正在拉取天地图卫星影像...';
        loadingText.innerText = '稍等，正在获取当前选区真实遥感贴图';
    }

    const zoom = 12;
    const staticUrl = `/api/tiles/static?lon=${activeLon}&lat=${activeLat}&zoom=${zoom}`;

    const loader = new THREE.TextureLoader();
    loader.setCrossOrigin('anonymous');
    loader.load(
        staticUrl,
        (texture) => {
            texture.wrapS = THREE.ClampToEdgeWrapping;
            texture.wrapT = THREE.ClampToEdgeWrapping;
            texture.minFilter = THREE.LinearMipMapLinearFilter;
            texture.magFilter = THREE.LinearFilter;
            texture.needsUpdate = true;

            if (material.uniforms.uSatelliteTex) {
                material.uniforms.uSatelliteTex.value = texture;
            }
            if (material.uniforms.uTextureMode) {
                material.uniforms.uTextureMode.value = 1.0;
            }
            material.needsUpdate = true;

            if (loadingEl) loadingEl.style.display = 'none';
        },
        undefined,
        (err) => {
            console.warn('卫星纹理加载失败', err);
            if (material.uniforms && material.uniforms.uTextureMode) {
                material.uniforms.uTextureMode.value = 0.0;
                material.needsUpdate = true;
            }
            showBanner('天地图卫星贴图加载失败，已自动回退程序生成纹理', true);
            if (loadingEl) loadingEl.style.display = 'none';
        }
    );
}

function toggleWireframe() {
    if (window.terrainMesh && window.terrainMesh.material) {
        window.terrainMesh.material.wireframe = document.getElementById('showWireframe').checked;
    }
}

function toggleAutoSpacing() {
    const enabled = document.getElementById('autoContourSpacing').checked;
    const manualGroup = document.getElementById('manualContourGroup');
    const contourInput = document.getElementById('contourSpacing');

    // 自动模式开启时隐藏手动间隔滑块，减少无效占位
    if (manualGroup) manualGroup.classList.toggle('hidden', enabled);
    if (contourInput) contourInput.disabled = enabled;

    // 同步滑块显示与文字（滑块显示未缩放米数）
    try {
        const size = parseFloat(document.getElementById('meshSize').value);
        const exaggeration = parseFloat(document.getElementById('exaggeration').value);
        const spacingEx = computeContourSpacing(size, exaggeration); // 已包含缩放
        const display = spacingEx / (exaggeration || 1);
        if (contourInput) contourInput.value = display;
        const contourValEl = document.getElementById('contourSpacingVal');
        if (contourValEl) contourValEl.innerText = `${display.toFixed(0)} 米 ${enabled ? ' (自动适配)' : ''}`;

        if (window.terrainMesh && window.terrainMesh.material && window.terrainMesh.material.uniforms) {
            window.terrainMesh.material.uniforms.uContourSpacing.value = spacingEx;
        }
    } catch (e) {
        console.warn('toggleAutoSpacing 同步失败', e);
    }
}

function toggleLabels() {
    const show = document.getElementById('showLabels').checked;
    const offsetGroup = document.getElementById('labelOffsetGroup');
    if (offsetGroup) offsetGroup.classList.toggle('hidden', !show);
    if (window.terrainMesh) {
        const spacing = computeContourSpacing(parseFloat(document.getElementById('meshSize').value), parseFloat(document.getElementById('exaggeration').value));
        renderContourLabels(window.lastMinHeight, window.lastMaxHeight, spacing, parseFloat(document.getElementById('exaggeration').value));
    }
}

function buildTerrainSidesAndBottom(positions, gridSize, size, minH, maxH) {
    const baseHeight = Math.min(-150, minH - 250);

    const northPoints = [];
    const southPoints = [];
    const westPoints = [];
    const eastPoints = [];

    function getVertexFromPlane(r, c) {
        const idx = r * (gridSize + 1) + c;
        return new THREE.Vector3(positions[idx * 3], positions[idx * 3 + 1], positions[idx * 3 + 2]);
    }

    for (let c = 0; c <= gridSize; c++) northPoints.push(getVertexFromPlane(0, c));
    for (let c = 0; c <= gridSize; c++) southPoints.push(getVertexFromPlane(gridSize, c));
    for (let r = 0; r <= gridSize; r++) westPoints.push(getVertexFromPlane(r, 0));
    for (let r = 0; r <= gridSize; r++) eastPoints.push(getVertexFromPlane(r, gridSize));

    function createWallSegment(borderPoints, reverseWinding) {
        const wallGeo = new THREE.BufferGeometry();
        const verts = [];
        const indices = [];

        for (let i = 0; i < borderPoints.length; i++) {
            const pt = borderPoints[i];
            verts.push(pt.x, pt.y, pt.z);
            verts.push(pt.x, baseHeight, pt.z);
        }

        for (let i = 0; i < borderPoints.length - 1; i++) {
            const t0 = 2 * i;
            const b0 = 2 * i + 1;
            const t1 = 2 * (i + 1);
            const b1 = 2 * (i + 1) + 1;

            if (reverseWinding) {
                indices.push(t0, t1, b0);
                indices.push(b0, t1, b1);
            } else {
                indices.push(t0, b0, t1);
                indices.push(b0, b1, t1);
            }
        }

        wallGeo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
        wallGeo.setIndex(indices);
        wallGeo.computeVertexNormals();

        const sideMat = new THREE.MeshBasicMaterial({ color: 0x3e2f25, side: THREE.DoubleSide });
        const wallMesh = new THREE.Mesh(wallGeo, sideMat);
        window.terrainSidesGroup.add(wallMesh);
    }

    createWallSegment(northPoints, false);
    createWallSegment(southPoints, true);
    createWallSegment(westPoints, false);
    createWallSegment(eastPoints, true);

    const bottomGeo = new THREE.PlaneGeometry(size, size);
    bottomGeo.rotateX(Math.PI / 2);
    const bottomMat = new THREE.MeshBasicMaterial({
        color: 0x1a120b,
        side: THREE.DoubleSide
    });
    const bottomMesh = new THREE.Mesh(bottomGeo, bottomMat);
    bottomMesh.position.y = baseHeight;
    window.terrainSidesGroup.add(bottomMesh);
}

// 等高线标注底边离地表顶点至少抬升的米数（乘垂直夸张后生效），避免标注与地形相交
const CONTOUR_LABEL_LIFT_METERS = 6;

function renderContourLabels(minH, maxH, spacing, exaggeration) {
    if (!window.labelGroup) {
        window.labelGroup = new THREE.Group();
        window.scene3d.add(window.labelGroup);
    }

    if (window.labelGroup.children.length > 0) {
        disposeGroup(window.labelGroup);
    }

    if (!document.getElementById('showLabels').checked) return;

    const startH = Math.ceil(minH / spacing) * spacing;
    let addedCount = 0;
    const stepRatio = Math.max(1, Math.floor(((maxH - startH) / spacing) / 8));
    const offsetVal = parseFloat(document.getElementById('labelOffset').value);

    for (let h = startH; h < maxH; h += spacing * stepRatio) {
        if (addedCount > 12) break;
        const targetHeight = h * exaggeration;

        if (window.terrainMesh) {
            const pos = window.terrainMesh.geometry.attributes.position.array;
            let bestIdx = -1;
            let minDiff = Infinity;
            for (let idx = 0; idx < pos.length / 3; idx++) {
                const vy = pos[idx * 3 + 1];
                const diff = Math.abs(vy - targetHeight);
                if (diff < minDiff) {
                    minDiff = diff;
                    bestIdx = idx;
                }
            }

            if (bestIdx !== -1 && minDiff < 40) {
                // 透明底描边文字：不画深色矩形背景和边框，只保留带深色描边的高亮数值
                const labelCanvas = document.createElement('canvas');
                labelCanvas.width = 256;
                labelCanvas.height = 128;
                const ctx = labelCanvas.getContext('2d');
                ctx.clearRect(0, 0, 256, 128);
                const labelText = h.toFixed(0) + 'm';
                ctx.font = 'bold 56px "Segoe UI", "Microsoft YaHei", Arial, sans-serif';
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.lineJoin = 'round';
                ctx.miterLimit = 2;
                ctx.strokeStyle = 'rgba(4, 10, 20, 0.92)';
                ctx.lineWidth = 10;
                ctx.strokeText(labelText, 128, 66);
                ctx.fillStyle = '#f0fdfa';
                ctx.fillText(labelText, 128, 66);

                const texture = new THREE.CanvasTexture(labelCanvas);
                texture.minFilter = THREE.LinearMipmapLinearFilter;
                texture.magFilter = THREE.LinearFilter;
                texture.generateMipmaps = true;
                if (window.renderer3d && window.renderer3d.capabilities && window.renderer3d.capabilities.getMaxAnisotropy) {
                    texture.anisotropy = Math.min(8, window.renderer3d.capabilities.getMaxAnisotropy());
                }
                // depthTest=false + depthWrite=false：标注始终完整绘制、不与地形做深度比较，从根源避免遮挡闪烁；
                // 是否被山体挡住改由 updateContourLabelVisibility() 按视线采样整块淡出/淡入处理
                const spriteMat = new THREE.SpriteMaterial({
                    map: texture,
                    transparent: true,
                    depthTest: false,
                    depthWrite: false
                });
                const sprite = new THREE.Sprite(spriteMat);
                const sizeVal = parseFloat(document.getElementById('meshSize').value);
                const scaleFactor = sizeVal / 2400;
                sprite.scale.set(120 * scaleFactor, 60 * scaleFactor, 1);
                sprite.renderOrder = 10;
                // 锚点改为底边中心：整个标注从地表顶点向上展开，不再有一半插入地形内部造成遮挡闪烁
                sprite.center.set(0.5, 0);

                sprite.userData = { baseY: pos[bestIdx * 3 + 1], liftMeters: CONTOUR_LABEL_LIFT_METERS, targetVisible: true };
                sprite.position.set(pos[bestIdx * 3], pos[bestIdx * 3 + 1] + (offsetVal + CONTOUR_LABEL_LIFT_METERS) * exaggeration, pos[bestIdx * 3 + 2]);
                window.labelGroup.add(sprite);
                addedCount++;
            }
        }
    }
}

// 实时更新等高间距：value为滑块上的米数（未乘缩放），finalize=true代表拖拽结束需要重建文字标注
function updateContourSpacing(value, finalize = false) {
    try {
        const isAuto = document.getElementById('autoContourSpacing')?.checked;
        if (isAuto) return; // 自动模式由generate3DTerrain控制

        const val = parseFloat(value);
        if (isNaN(val)) return;

        const exaggeration = parseFloat(document.getElementById('exaggeration').value) || 1.0;
        const spacingEx = val * exaggeration; // 着色器使用的缩放高度单位

        // 更新着色器uniform（即时生效）
        if (window.terrainMesh && window.terrainMesh.material && window.terrainMesh.material.uniforms && window.terrainMesh.material.uniforms.uContourSpacing) {
            window.terrainMesh.material.uniforms.uContourSpacing.value = spacingEx;
        }

        // 更新UI显示文字
        const contourValEl = document.getElementById('contourSpacingVal');
        if (contourValEl) contourValEl.innerText = val.toFixed(0) + ' 米';

        // 如果用户完成拖拽（或需要立刻重建标注），则重新渲染文字标签而不重建地形
        if (finalize) {
            renderContourLabels(window.lastMinHeight, window.lastMaxHeight, spacingEx, exaggeration);
        }
    } catch (e) {
        console.warn('updateContourSpacing 失败', e);
    }
}

// ESM 导出 — 供其他模块调用
window.initThree = initThree;
window.onCanvasClick = onCanvasClick;
window.showBanner = showBanner;
window.updateViewportBounds = updateViewportBounds;
window.toggleWireframe = toggleWireframe;
window.toggleAutoSpacing = toggleAutoSpacing;
window.toggleLabels = toggleLabels;
window.buildTerrainSidesAndBottom = buildTerrainSidesAndBottom;
// 5B：局部坡体形变/恢复后按当前顶点坐标重绘侧壁与底板（清空原侧壁子网格并释放资源，避免外边缘露缝或重影）
window.updateTerrainSides = function (positions, gridSize, size, minH, maxH) {
    if (!window.terrainSidesGroup) return;
    disposeGroup(window.terrainSidesGroup);
    buildTerrainSidesAndBottom(positions, gridSize, size, minH, maxH);
};
window.renderContourLabels = renderContourLabels;
window.updateContourSpacing = updateContourSpacing;