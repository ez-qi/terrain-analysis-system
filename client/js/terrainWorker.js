// client/js/terrainWorker.js
// WebWorker 入口：仅做消息收发，几何数学与主线程回退共用 terrainField.js 的 buildGeometryData。
import { buildGeometryData } from './terrainField.js';

self.onmessage = (e) => {
    const { type, reqId, elevation, gridSize, size, exaggeration, activeLat, activeLon, sideMetersX, sideMetersZ, allowUint32 } = e.data;
    if (type !== 'build') return;
    try {
        const result = buildGeometryData({
            elevationGrid: elevation,
            gridSize,
            size,
            exaggeration,
            activeLat,
            activeLon,
            sideMetersX,
            sideMetersZ,
            allowUint32: allowUint32 !== false
        });
        result.reqId = reqId;
        self.postMessage(result, [
            result.positions.buffer,
            result.normals.buffer,
            result.uvs.buffer,
            result.indices.buffer,
            result.slopeDeg.buffer
        ]);
    } catch (err) {
        self.postMessage({ reqId, error: err.message });
    }
};
