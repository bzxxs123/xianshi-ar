import { SlamSolver, type SolverRequest, type SolverReply } from './slamSolver.ts';

const solver = new SlamSolver();
let ctx: OffscreenCanvasRenderingContext2D | null = null;
function reply(message: SolverReply) {
  self.postMessage(message);
}

self.onmessage = async ({ data }: MessageEvent<SolverRequest>) => {
  try {
    if (data.type === 'init') {
      const focal = await solver.start(data.url, data.w, data.h);
      if (typeof OffscreenCanvas !== 'undefined' && typeof VideoFrame !== 'undefined') {
        ctx = new OffscreenCanvas(data.w, data.h).getContext('2d', { willReadFrequently: true });
      }
      reply({ type: 'ready', focal, acceptsVideo: !!ctx });
    } else if (data.type === 'reset') {
      solver.reset();
    } else {
      let pixels: ImageData;
      const frame = data.frame;
      if (frame instanceof ImageData) pixels = frame;
      else {
        try {
          const { width, height } = ctx!.canvas;
          ctx!.drawImage(frame, 0, 0, width, height);
          pixels = ctx!.getImageData(0, 0, width, height);
        } catch {
          reply({ type: 'retry-pixels' });
          return;
        } finally {
          frame.close();
        }
      }
      reply({ type: 'result', epoch: data.epoch, result: solver.solve(pixels, data.time, true) });
    }
  } catch (error) {
    reply({ type: 'error', message: String(error) });
  }
};
