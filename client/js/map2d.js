// Leaflet 二维选区交互控制模块

// 选区中心标记：使用内联 SVG 的 divIcon（不依赖 Leaflet 默认 marker 图片资源，dev/build 均不会裂图），
// 红色水滴与红色选区框配色一致
const CENTER_PIN_ICON = L.divIcon({
    className: 'map-center-pin',
    html: '<svg xmlns="http://www.w3.org/2000/svg" width="28" height="38" viewBox="0 0 28 38">' +
        '<path d="M14 1.5C7.1 1.5 1.5 7.1 1.5 14c0 9.1 12.5 21.5 12.5 21.5S26.5 23.1 26.5 14C26.5 7.1 20.9 1.5 14 1.5z" ' +
        'fill="#e94560" stroke="#ffffff" stroke-width="2.2" stroke-linejoin="round"/>' +
        '<circle cx="14" cy="14" r="4.6" fill="#ffffff"/></svg>',
    iconSize: [28, 38],
    iconAnchor: [14, 36]
});

function initLeafletMap() {
    window.map2d = L.map('leafletMap', {
        zoomControl: false,
        attributionControl: false
    }).setView([window.activeLat, window.activeLon], 10);

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png').addTo(window.map2d);

    window.marker2d = L.marker([window.activeLat, window.activeLon], { icon: CENTER_PIN_ICON }).addTo(window.map2d);
    drawSelectionBox(window.activeLat, window.activeLon);

    window.map2d.on('click', function(e) {
        window.activeLon = parseFloat(e.latlng.lng.toFixed(4));
        window.activeLat = parseFloat(e.latlng.lat.toFixed(4));
        window.marker2d.setLatLng(e.latlng);
        drawSelectionBox(window.activeLat, window.activeLon);
        
        document.getElementById('mapLon').innerText = window.activeLon.toFixed(4);
        document.getElementById('mapLat').innerText = window.activeLat.toFixed(4);
        window.activeName = "自定义选区";
        
        window.generate3DTerrain(); // 主控制器回调，触发重绘
    });
}

function drawSelectionBox(lat, lon) {
    if (window.selectionRect) {
        window.map2d.removeLayer(window.selectionRect);
    }
    const meshPhysicalSize = parseFloat(document.getElementById('meshSize').value);
    const mapDelta = (meshPhysicalSize / 2400) * 0.05;
    const mapLonDelta = mapDelta / Math.cos(lat * Math.PI / 180); // 地面正方形选框

    const bounds = [
        [lat - mapDelta, lon - mapLonDelta],
        [lat + mapDelta, lon + mapLonDelta]
    ];
    window.selectionRect = L.rectangle(bounds, {color: "#e94560", weight: 1.5, fillOpacity: 0.1}).addTo(window.map2d);
    window.map2d.panTo([lat, lon]);
}

// ESM 导出 — 供其他模块调用
window.initLeafletMap = initLeafletMap;
window.drawSelectionBox = drawSelectionBox;
