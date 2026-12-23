/* 背景執行緒：分色和可印性檢查都在這裡算，操作介面才不會卡住。圖片不會離開瀏覽器。 */
import { analyze, makePlates } from './imaging.js';

let an = null;
self.onmessage = (ev) => {
  const { id, type, arg } = ev.data;
  try {
    if (type === 'analyze') {
      an = analyze(arg);
      self.postMessage({ id, ok: { palette: an.palette, bbox: an.bbox, w: an.w, h: an.h, mixed: an.mixed } });
    } else if (type === 'plates') {
      if (!an || !an.bbox) throw new Error('EMPTY');
      const r = makePlates(an, arg);
      self.postMessage({ id, ok: r }, r.plates.flatMap((p) => [p.mask.buffer, p.thin.buffer, p.gap.buffer]));
    }
  } catch (err) { self.postMessage({ id, err: String(err && err.message || err) }); }
};
