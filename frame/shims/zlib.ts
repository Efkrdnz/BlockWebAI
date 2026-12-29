import { unzlibSync, zlibSync } from 'fflate';
export const deflateSync = (data: Uint8Array, { level = 6 }: { level?: number } = {}) => zlibSync(data, { level: level as 6 });
export const inflateSync = (data: Uint8Array) => unzlibSync(data);
