/**
 * 渲染热路径计数器（常开，开销只有几次加法）。
 *
 * 目的是**先量再改**：哪一段占主线程时间，用数字说话，不靠猜。
 * 读法（浏览器控制台，smart-city 里已经挂到 window 上）：
 *
 *   __s3mPerf()        // 打印快照
 *   __s3mPerfReset()   // 清零，然后推一遍镜头再看
 *
 * 各项含义：
 *   uploadBytes/uploadMs  图集分带上传搬了多少字节 / 花了多少毫秒（只统计我们自己搬的）
 *   decodeMainMs          主线程纹理解码耗时（Worker 可用时大部分应落在 decodeWorkerMs）
 *   composeMs             leaf 图集合成（逐行拼画布）—— 注释里实测整场 2.7s 的那一段
 *   packMs                拼图（packTexturePackage）+ 重建 rect/纹理表
 *   commitMs              瓦片进场景（纹理上传 + 首次编译 + 棱线）的总耗时
 *   programCompiles       program 首次编译次数（每次都会掉帧）
 *   frameMsAvg/Max        渲染帧间隔（仅 renderFrame 之间）
 */
export interface PerfSnapshot {
    frames: number;
    frameMsAvg: number;
    frameMsMax: number;
    uploadBytes: number;
    uploadMs: number;
    uploadBands: number;
    decodeMainMs: number;
    decodeMainCount: number;
    decodeWorkerMs: number;
    decodeWorkerCount: number;
    composeMs: number;
    composeCount: number;
    packMs: number;
    packCount: number;
    commitMs: number;
    commitCount: number;
    programCompiles: number;
}
export declare const perf: {
    noteUpload(bytes: number, ms: number, bands: number): void;
    noteDecode(ms: number, viaWorker: boolean): void;
    noteCompose(ms: number): void;
    notePack(ms: number): void;
    noteCommit(ms: number): void;
    noteProgramCompiles(n: number): void;
    noteFrame(ms: number): void;
    t0: () => number;
};
export declare function perfSnapshot(): PerfSnapshot;
export declare function resetPerf(): void;
//# sourceMappingURL=perf.d.ts.map