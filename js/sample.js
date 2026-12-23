/* 一開始載入的範例圖稿：程式畫的山與太陽徽章（原創圖形，沒有使用任何人的圖片）。
   三個顏色，裡面故意放了兩條太細的線，讓「可印性檢查」一打開就有東西可看。 */
export function sampleArt(size = 1200) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d'), s = size / 1200;
  g.scale(s, s);
  const NAVY = '#1c3557', ORANGE = '#e2562b', GOLD = '#f0b93a';
  const disc = (r) => { g.beginPath(); g.arc(600, 600, r, 0, Math.PI * 2); };

  g.save(); disc(488); g.clip();
  // 太陽和光芒
  g.fillStyle = GOLD;
  g.beginPath(); g.arc(600, 430, 150, 0, Math.PI * 2); g.fill();
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2, w = 0.075;
    g.beginPath();
    g.moveTo(600 + Math.cos(a - w) * 185, 430 + Math.sin(a - w) * 185);
    g.lineTo(600 + Math.cos(a) * (i % 2 ? 250 : 300), 430 + Math.sin(a) * (i % 2 ? 250 : 300));
    g.lineTo(600 + Math.cos(a + w) * 185, 430 + Math.sin(a + w) * 185);
    g.fill();
  }
  // 遠山、近山
  g.fillStyle = ORANGE;
  g.beginPath(); g.moveTo(60, 800); g.lineTo(330, 455); g.lineTo(470, 610); g.lineTo(640, 380); g.lineTo(900, 700); g.lineTo(1140, 800); g.fill();
  g.fillStyle = NAVY;
  g.beginPath(); g.moveTo(60, 820); g.lineTo(250, 640); g.lineTo(400, 730); g.lineTo(760, 430); g.lineTo(1000, 690); g.lineTo(1140, 820); g.fill();
  // 山頂的雪（留空，露出布色）
  g.globalCompositeOperation = 'destination-out';
  g.beginPath(); g.moveTo(760, 430); g.lineTo(700, 480); g.lineTo(735, 500); g.lineTo(762, 478); g.lineTo(792, 505); g.lineTo(822, 497); g.fill();
  g.globalCompositeOperation = 'source-over';
  // 水面
  const wave = (y, amp, color, h) => {
    g.fillStyle = color; g.beginPath(); g.moveTo(60, y);
    for (let x = 60; x <= 1140; x += 6) g.lineTo(x, y + Math.sin((x - 60) / 58) * amp);
    for (let x = 1140; x >= 60; x -= 6) g.lineTo(x, y + h + Math.sin((x - 60) / 58) * amp);
    g.fill();
  };
  g.clearRect(0, 790, 1200, 420);
  wave(800, 9, NAVY, 46); wave(866, 9, ORANGE, 30); wave(916, 9, NAVY, 46); wave(982, 9, ORANGE, 30); wave(1032, 9, NAVY, 80);
  g.restore();

  // 外框：一條粗的、一條故意太細的
  g.strokeStyle = NAVY; g.lineWidth = 34; disc(545); g.stroke();
  g.lineWidth = 3.5; disc(506); g.stroke();
  // 天空裡的小星星和一條細線
  g.fillStyle = NAVY;
  for (const [x, y, r] of [[300, 300, 9], [372, 228, 6], [868, 262, 9], [930, 345, 6], [240, 392, 6]]) { g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill(); }
  return c;
}

/* 明暗範例：有漸層和立體陰影的山景（原創圖形），用來試「線條」和「網點」。
   整張圖只有一個色相，深淺從接近白到深藍，分成 1 色就能看到線條粗細的變化。 */
export function sampleTone(size = 1200) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d'), s = size / 1200;
  g.scale(s, s);
  const tone = (l) => `hsl(214 46% ${l}%)`;
  const lin = (x0, y0, x1, y1, stops) => { const gr = g.createLinearGradient(x0, y0, x1, y1); stops.forEach(([p, l]) => gr.addColorStop(p, tone(l))); return gr; };
  const rad = (x, y, r0, r1, stops) => { const gr = g.createRadialGradient(x, y, r0, x, y, r1); stops.forEach(([p, l]) => gr.addColorStop(p, tone(l))); return gr; };
  const poly = (pts, fill) => { g.fillStyle = fill; g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.closePath(); g.fill(); };

  g.save();
  g.beginPath(); g.arc(600, 600, 520, 0, Math.PI * 2); g.clip();
  // 天空：上深下淺，月亮周圍一圈光暈
  g.fillStyle = lin(0, 80, 0, 800, [[0, 34], [0.55, 62], [1, 86]]); g.fillRect(0, 0, 1200, 1200);
  g.fillStyle = rad(430, 380, 120, 420, [[0, 96], [0.35, 84], [1, 62]]); g.globalAlpha = 0.85; g.beginPath(); g.arc(430, 380, 420, 0, Math.PI * 2); g.fill(); g.globalAlpha = 1;
  // 月亮：左上受光的球
  g.fillStyle = rad(385, 335, 10, 215, [[0, 100], [0.45, 95], [0.8, 78], [1, 60]]); g.beginPath(); g.arc(430, 380, 138, 0, Math.PI * 2); g.fill();
  for (const [x, y, r] of [[470, 345, 26], [395, 430, 18], [500, 440, 14]]) { g.fillStyle = rad(x - r * 0.3, y - r * 0.3, 1, r, [[0, 72], [1, 84]]); g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill(); }
  // 遠山：一片由淺到深
  poly([[40, 800], [250, 560], [380, 650], [560, 470], [760, 640], [900, 560], [1160, 800]], lin(0, 470, 0, 800, [[0, 58], [1, 74]]));
  // 近山：受光面和背光面
  poly([[80, 830], [420, 520], [600, 830]], lin(250, 560, 520, 830, [[0, 70], [1, 44]]));
  poly([[420, 520], [600, 830], [760, 830], [560, 640]], lin(420, 520, 700, 830, [[0, 26], [1, 14]]));
  poly([[520, 830], [840, 440], [1160, 830]], lin(640, 500, 1000, 830, [[0, 60], [1, 36]]));
  poly([[840, 440], [1160, 830], [1000, 830], [880, 600]], lin(840, 440, 1120, 830, [[0, 22], [1, 12]]));
  // 山頂的雪
  poly([[840, 440], [790, 502], [828, 520], [852, 498], [876, 524], [896, 508]], tone(98));
  poly([[420, 520], [378, 558], [410, 574], [428, 556], [450, 580], [466, 566]], tone(98));
  // 湖面：越近越深，幾道月光
  g.fillStyle = lin(0, 820, 0, 1130, [[0, 52], [1, 16]]); g.fillRect(0, 820, 1200, 400);
  for (const [y, x0, x1, l] of [[858, 300, 560, 90], [900, 250, 620, 84], [948, 330, 540, 76], [1000, 380, 500, 62]]) { g.fillStyle = tone(l); g.beginPath(); g.ellipse((x0 + x1) / 2, y, (x1 - x0) / 2, 9, 0, 0, Math.PI * 2); g.fill(); }
  g.restore();
  g.strokeStyle = tone(14); g.lineWidth = 30; g.beginPath(); g.arc(600, 600, 535, 0, Math.PI * 2); g.stroke();
  return c;
}
