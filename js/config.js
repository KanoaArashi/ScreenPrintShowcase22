/* 可調整的數值都集中在這裡。尺寸表是「一般圓領 T 恤的參考範例」，不是任何品牌的實際尺寸，
   正式使用請換成你自己進貨的衣服的尺寸表（介面裡可以直接改或上傳 CSV）。 */

/* 平量尺寸，單位 cm：胸寬（腋下一圈的一半）、衣長（肩頸點到下擺）、肩寬、袖長 */
export const SIZE_TABLE = [
  { id: 'S',   label: 'S',   group: 'A', on: true,  chest: 46, length: 71, shoulder: 43, sleeve: 19, youth: false },
  { id: 'M',   label: 'M',   group: 'A', on: true,  chest: 51, length: 74, shoulder: 46, sleeve: 20, youth: false },
  { id: 'L',   label: 'L',   group: 'B', on: true,  chest: 56, length: 76, shoulder: 50, sleeve: 21, youth: false },
  { id: 'XL',  label: 'XL',  group: 'B', on: true,  chest: 61, length: 79, shoulder: 54, sleeve: 22, youth: false },
  { id: '2XL', label: '2XL', group: 'B', on: true,  chest: 66, length: 81, shoulder: 58, sleeve: 23, youth: false },
  { id: 'Y110', label: '童 110', group: 'C', on: false, chest: 38, length: 48, shoulder: 31, sleeve: 12, youth: true },
  { id: 'Y130', label: '童 130', group: 'C', on: false, chest: 42, length: 54, shoulder: 35, sleeve: 14, youth: true },
  { id: 'Y150', label: '童 150', group: 'C', on: false, chest: 46, length: 61, shoulder: 39, sleeve: 16, youth: true },
];
export const GROUPS = ['A', 'B', 'C', 'D'];

/* 印刷位置。ratio = 建議圖寬 ÷ 胸寬；top = 圖案上緣離領口的距離（mm，M 號的值，其他尺碼依胸寬比例放縮）；
   cx = 圖案中心離中線的距離（mm，正值 = 畫面右邊 = 穿的人的左胸） */
export const POSITIONS = {
  front: { label: '正面', side: 'front', ratio: 0.55, top: 70, topYouth: 50, cx: 0 },
  chest: { label: '左胸', side: 'front', ratio: 0.17, top: 60, topYouth: 45, cx: 100 },
  back:  { label: '背面', side: 'back',  ratio: 0.60, top: 100, topYouth: 70, cx: 0 },
};
export const EDGE_CLEAR = 20;          // 圖案離衣服邊緣至少要留的距離（mm）

export const FABRICS = [
  { hex: '#f4f3ee', name: '白' }, { hex: '#e6dfcf', name: '米白' }, { hex: '#b9bcc0', name: '麻灰' },
  { hex: '#1f2023', name: '黑' }, { hex: '#1f2c4a', name: '藏青' }, { hex: '#7a1f2b', name: '酒紅' },
  { hex: '#22503f', name: '墨綠' }, { hex: '#d9a425', name: '芥黃' },
];
export const INKS = ['#141414', '#ffffff', '#d7282f', '#f2b705', '#1f5fbf', '#1e8a4c', '#f06c1b', '#6b3fa0', '#8a5a36', '#f4a6b8'];
export const DARK_FABRIC_L = 55;       // 布色亮度低於這個值就建議先印白底

export const BEDS = [
  { id: '180', label: '180 × 180 mm', x: 180, y: 180 },
  { id: '220', label: '220 × 220 mm', x: 220, y: 220 },
  { id: '256', label: '256 × 256 mm', x: 256, y: 256 },
  { id: '300', label: '300 × 300 mm', x: 300, y: 300 },
  { id: '350', label: '350 × 350 mm', x: 350, y: 350 },
];
export const PLASTIC = '#2f7c7a';      // 模板塑膠在預覽裡的顏色
export const MESH = '#e9ecea';         // 網布
export const MAX_IMAGE_PX = 1600;      // 上傳的圖最長邊縮到這個大小再處理
export const MIN_SOURCE_PX_PER_MM = 2; // 原圖解析度低於這個值就提醒
