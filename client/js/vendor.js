// 第三方库入口：由 npm 依赖打包，不再走 CDN。
// 版本与原 CDN 保持一致（three 0.128.0 / leaflet 1.9.4），升级大版本另开 PR 验证。
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import markerIcon from 'leaflet/dist/images/marker-icon.png';
import markerIcon2x from 'leaflet/dist/images/marker-icon-2x.png';
import markerShadow from 'leaflet/dist/images/marker-shadow.png';
import '../css/style.css';

// 现有模块通过全局 THREE / L 访问（render3d.js 用 THREE.OrbitControls）
window.THREE = { ...THREE, OrbitControls };
window.L = L;

// 打包后 Leaflet 无法自动探测默认 marker 图标路径，显式指定
L.Icon.Default.mergeOptions({
    iconUrl: markerIcon,
    iconRetinaUrl: markerIcon2x,
    shadowUrl: markerShadow,
});
// Leaflet 1.9 的 Icon.Default._getIconUrl 会把 CSS 自动探测到的 imagePath（/node_modules/leaflet/dist/images/）
// 再拼到已合并的 iconUrl 前面，dev 下得到 .../images//node_modules/.../marker-icon.png 重复路径而 404（图标裂图）。
// 置空静态 imagePath 跳过自动探测前缀；Vite 生成的资源 URL 本身已是完整路径。
L.Icon.Default.imagePath = '';
