// GPU 渲染管线自定义着色器资源 (GLSL)

const terrainVertexShader = `
attribute float aSlopeDeg; // 顶点真实坡角（度，按地面实际间距中心差分求得）
varying vec3 vPosition;
varying vec3 vNormal;
varying vec2 vUv;
varying float vSlopeDeg;
void main() {
    vPosition = position;
    vNormal = normal;
    vUv = uv;
    vSlopeDeg = aSlopeDeg;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;



const terrainFragmentShader = `
varying vec3 vPosition;
varying vec3 vNormal;
varying vec2 vUv;
varying float vSlopeDeg;

uniform float uShowContours;
uniform float uContourSpacing;
uniform vec3 uContourColor;
uniform float uContourLineWidth; 
uniform float uTextureMode; 
uniform sampler2D uSatelliteTex;
uniform vec2 uSatUvOffset; // 卫星图 UV 子窗口偏移（精确裁剪到地面正方形选区）
uniform vec2 uSatUvScale;  // 卫星图 UV 子窗口缩放
uniform vec3 uSunDirection;      

uniform float uWaterHeight; 
uniform float uTime;        

// 【新增】灾害推演 Uniforms
uniform float uPrecipitation; // 降水量 (mm)
uniform float uBaseVeg;       // AI评估的基准植被覆盖率 (0.0~1.0)
uniform float uSaturation;    // 演示模型：土体饱和度 0~1
uniform float uSoilC;         // 演示模型：黏聚力+根系固土 (kPa)
uniform float uTanPhi;        // 演示模型：tan(内摩擦角)
uniform float uGammaZ;        // 演示模型：容重×土层厚 (kPa)
uniform float uWaterRatio;    // 演示模型：γw/γ
uniform float uExaggeration;  // 垂直夸张系数（坡角校正）
uniform float uFsOverlayAlpha; // 卫星+FS叠加浓度 0~1
uniform float uBetaRef;        // 场景标定坡角 β_ref（32/38/24，非面板当前坡角）
uniform float uThicknessK;     // 土层厚度-坡度耦合系数 k（可调 0 / 0.01 / 0.02）
uniform float uBedrockMask;    // >uBedrockSlope 基岩灰掩膜开关（1 开 / 0 关）
uniform float uBedrockSlope;   // 基岩坡度阈值（默认 55°）

void main() {
    vec3 baseColor;
    vec3 norm = normalize(vNormal);
    
    // 1. 提取坡度 (0.0=平地, 1.0=90度垂直峭壁)
    float slope = 1.0 - max(0.0, dot(norm, vec3(0.0, 1.0, 0.0))); 

    // 无限边坡安全系数（与演示面板同一模型）
    // 坡角 β 直接取顶点属性 aSlopeDeg：在 worker 里已按「地面实际间距」用高度函数中心差分算好，
    // 避免用视觉法线反推时把 11km 的水平范围当成 2400 网格单位（坡度会被放大 4.6 倍）。
    // 注：uExaggeration 不再参与 FS 计算（仅保留 uniform 兼容旧调用）。
    float betaRad = clamp(vSlopeDeg, 0.5, 89.0) * 0.01745329252;
    float cosB = cos(betaRad);
    float sinB = sin(betaRad);
    // 土层厚度-坡度耦合：陡坡残积土薄、缓坡/坡脚厚；β_ref 取场景标定坡角（uniform 传入）
    // u（孔压）随 γz_eff 同步缩放；k=0 时 f=1 完全退化为原模型
    float thicknessF = clamp(1.0 - uThicknessK * (vSlopeDeg - uBetaRef), 0.4, 1.25);
    float gammaZEff = uGammaZ * thicknessF;
    float poreU = uSaturation * uWaterRatio * gammaZEff * cosB * cosB;
    float fs = (uSoilC + (gammaZEff * cosB * cosB - poreU) * uTanPhi)
             / max(gammaZEff * sinB * cosB, 0.001);
    fs = clamp(fs, 0.4, 2.0);
    // FS 设色：>=1.3 安全绿 → 1.1 黄 → 1.0 橙 → <0.9 红（1.0 失稳阈值与色带均不改）
    vec3 safeColor = vec3(0.1, 0.7, 0.2);
    vec3 warnColor = vec3(0.9, 0.8, 0.1);
    vec3 dangerColor = vec3(0.9, 0.1, 0.1);
    vec3 riskColor = mix(dangerColor, warnColor, smoothstep(0.9, 1.1, fs));
    riskColor = mix(riskColor, safeColor, smoothstep(1.1, 1.3, fs));
    // 极陡基岩壁（>55°）不属于土质边坡，可开关灰色掩膜
    bool isBedrock = uBedrockMask > 0.5 && vSlopeDeg > uBedrockSlope;
    vec3 bedrockColor = vec3(0.48, 0.49, 0.52);

    vec2 satUv = clamp(vUv * uSatUvScale + uSatUvOffset, 0.001, 0.999);
    if (uTextureMode > 2.5) {
        // 模式4：卫星影像打底 + FS 风险色叠加
        // 安全区叠加淡（看清真实地貌），危险区叠加浓（红色警示）
        vec3 satColor = texture2D(uSatelliteTex, satUv).rgb;
        float overlay = mix(0.78, 0.12, smoothstep(0.9, 1.35, fs)) * uFsOverlayAlpha;
        baseColor = mix(satColor, riskColor, overlay);
        if (isBedrock) baseColor = mix(vec3(0.48, 0.49, 0.52), satColor, 0.28);
    } else if (uTextureMode > 1.5) {
        // 模式3：安全系数 FS 风险图（滑坡演示模型）
        float gray = dot(vec3(0.38, 0.31, 0.21), vec3(0.333));
        baseColor = mix(vec3(gray), riskColor, 0.85);
        if (isBedrock) baseColor = bedrockColor;

    } else if (uTextureMode > 0.5) {
        baseColor = texture2D(uSatelliteTex, satUv).rgb;
    } else {
        vec3 dirtColor = vec3(0.38, 0.31, 0.21);
        vec3 grassColor = vec3(0.19, 0.45, 0.16);
        vec3 rockColor = vec3(0.36, 0.38, 0.40);
        vec3 snowColor = vec3(0.95, 0.95, 0.98);

        baseColor = mix(dirtColor, grassColor, 1.0 - slope);
        float rockBlend = smoothstep(0.25, 0.50, slope);
        baseColor = mix(baseColor, rockColor, rockBlend);

        float heightFactor = clamp(vPosition.y / 2500.0, 0.0, 1.0);
        float snowBlend = smoothstep(0.70, 0.90, heightFactor) * (1.0 - smoothstep(0.2, 0.4, slope));
        baseColor = mix(baseColor, snowColor, snowBlend);
    }

    // GPU 等高线计算
    if (uShowContours > 0.5) {
        float f = vPosition.y / uContourSpacing;
        float df = fwidth(f);
        float distanceToLine = abs(fract(f + 0.5) - 0.5);
        
        float lineAlpha = smoothstep(df * uContourLineWidth, df * (uContourLineWidth * 0.15), distanceToLine);
        
        float majorF = vPosition.y / (uContourSpacing * 5.0);
        float majorDf = fwidth(majorF);
        float majorDistance = abs(fract(majorF + 0.5) - 0.5);
        float majorLineAlpha = smoothstep(majorDf * (uContourLineWidth * 1.8), majorDf * 0.4, majorDistance);
        
        float finalLineAlpha = max(lineAlpha * 0.6, majorLineAlpha * 0.95);
        baseColor = mix(baseColor, uContourColor, finalLineAlpha);
    }

    // 贴地自适应积水仿真渲染
    float waterDepth = uWaterHeight - vPosition.y;
    if (waterDepth > 0.0) {
        float depthFactor = clamp(waterDepth / 120.0, 0.0, 1.0);
        vec3 shallowWaterColor = vec3(0.0, 0.45, 0.62);
        vec3 deepWaterColor = vec3(0.01, 0.12, 0.32);
        vec3 waterColor = mix(shallowWaterColor, deepWaterColor, depthFactor);

        float wave = sin(vPosition.x * 0.12 + uTime * 2.5) * cos(vPosition.z * 0.12 + uTime * 2.1) * 0.05;
        wave += sin(vPosition.x * 0.35 - uTime * 3.5) * cos(vPosition.z * 0.35 + uTime * 2.8) * 0.02;

        vec3 viewDir = normalize(vec3(0.0, 1.0, 0.0));
        vec3 halfDir = normalize(uSunDirection + viewDir);
        float spec = pow(max(dot(norm, halfDir), 0.0), 64.0) * 0.65;

        float waterOpacity = smoothstep(0.0, 15.0, waterDepth) * 0.82 + 0.12;
        waterOpacity = clamp(waterOpacity + wave * 0.1, 0.0, 1.0);

        baseColor = mix(baseColor, waterColor + vec3(wave) + vec3(spec), waterOpacity);
    }

    float diff = max(dot(norm, uSunDirection), 0.0);
    float ambient = 0.45;

    vec3 finalColor = baseColor * (diff + ambient);
    gl_FragColor = vec4(finalColor, 1.0);
}
`;

const sideVertexShader = `
varying vec3 vPosition;
void main() {
    vPosition = position;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const sideFragmentShader = `
varying vec3 vPosition;
void main() {
    float h = vPosition.y;
    float layer = sin(h * 0.04) * 0.4 + sin(h * 0.12) * 0.2 + sin(h * 0.35) * 0.1;
    
    vec3 darkEarth = vec3(0.25, 0.18, 0.12);
    vec3 clayOchre = vec3(0.38, 0.28, 0.18);
    vec3 slateGray = vec3(0.20, 0.21, 0.23);
    
    vec3 finalColor = darkEarth;
    if (layer < -0.15) {
        finalColor = mix(darkEarth, slateGray, smoothstep(-0.4, -0.15, layer));
    } else {
        finalColor = mix(darkEarth, clayOchre, smoothstep(-0.15, 0.3, layer));
    }
    
    gl_FragColor = vec4(finalColor * 0.85, 1.0);
}
`;

// ESM 导出 — 供 main.js 的 generate3DTerrain 使用
window.terrainVertexShader = terrainVertexShader;
window.terrainFragmentShader = terrainFragmentShader;
window.sideVertexShader = sideVertexShader;
window.sideFragmentShader = sideFragmentShader;
