/**
 * 控件图标 —— 全部尺寸与路径取自设计文件（设计文件.pix · 画板 02 / 01）
 * 每个工具两枚：off = 空心描边，on = 实心。两态都不带底色，
 * 因为"线变块"已经把选中说完了，再加底色就是两条信号打架。
 */

const INK = '#3F444B'

const line = (d: string, w = 1.6, color = INK) =>
  `<path d="${d}" fill="none" stroke="${color}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`

/**
 * 对齐校正：以下 dy 是实测值，不是估的。
 * 把每个图标的"墨迹包围盒中心"量出来，和按钮中心比对，差多少补多少 ——
 * 箭头形体重心偏上，笔是斜的、bbox 中心天然偏右上，靠眼睛摆永远差一两像素。
 */
const NUDGE_SELECT = 'translate(0 0.9)'

/** 选择：整段填 */
export const selectOff = `<svg viewBox="0 0 24 24" width="24" height="24"><g transform="translate(6.2 2.6) ${NUDGE_SELECT}">${line(
  'M 0 15.4 L 3.8 11.8 L 6 17 L 8.4 15.9 L 6.2 10.7 L 11.6 10.2 L 0 0 L 0 15.4 Z',
)}</g></svg>`

export const selectOn = `<svg viewBox="0 0 24 24" width="24" height="24"><g transform="translate(6.2 2.6) ${NUDGE_SELECT}"><path d="M 0 15.4 L 3.8 11.8 L 6 17 L 8.4 15.9 L 6.2 10.7 L 11.6 10.2 L 0 0 L 0 15.4 Z" fill="${INK}" stroke="${INK}" stroke-width="1.6" stroke-linejoin="round"/></g></svg>`

/**
 * 笔：圆尾、平头的笔身 + 五边形笔尖，先在竖直方向画，再整体旋转 45°。
 * 未选中：笔身与笔尖共边，分界线就是那条灰色描边；
 * 选中：笔身与笔尖各自向内缩 0.6，留出一条透明的缝，避免两块填色连在一起。
 */
const PEN_BODY = 'M9.2 16.8 L9.2 4.8 A2.8 2.8 0 0 1 14.8 4.8 L14.8 16.8 Z'
const PEN_TIP = 'M9.8 16.8 L9.8 19.2 L12 21.6 L14.2 19.2 L14.2 16.8 Z'
const PEN_BODY_FILL = 'M9.2 16.2 L9.2 4.8 A2.8 2.8 0 0 1 14.8 4.8 L14.8 16.2 Z'
const PEN_TIP_FILL = 'M9.8 17.6 L9.8 19.2 L12 21.6 L14.2 19.2 L14.2 17.6 Z'

export const penOff = `<svg viewBox="0 0 24 24" width="32" height="32" fill="none"><g transform="translate(-2.75 0.75) rotate(45 12 12)" stroke="${INK}" stroke-linejoin="round" stroke-linecap="round"><path d="${PEN_BODY}" stroke-width="1.6"/><path d="${PEN_TIP}" stroke-width="1.6"/></g></svg>`

export const penOn = `<svg viewBox="0 0 24 24" width="32" height="32" fill="none"><g transform="translate(-2.75 0.75) rotate(45 12 12)"><path d="${PEN_BODY_FILL}" fill="${INK}"/><path d="${PEN_TIP_FILL}" fill="var(--pen-ring,var(--pen-color,#FF1200))" style="stroke:var(--pen-ring,var(--pen-color,#FF1200))" stroke-width="0.6" stroke-linejoin="round"/><path d="${PEN_TIP_FILL}" fill="var(--pen-color,#FF1200)" style="stroke:var(--pen-color,#FF1200)" stroke-width="0.2" stroke-linejoin="round"/></g></svg>`

/** 橡皮：只填轮廓段，底边与分界线仍是线 */
const ERASER_BODY =
  'M 5.05 18.05 L 0.75 13.75 C -0.25 12.75 -0.25 11.25 0.75 10.35 L 10.35 0.75 C 11.35 -0.25 12.85 -0.25 13.75 0.75 L 19.35 6.35 C 20.35 7.35 20.35 8.85 19.35 9.75 L 11.05 18.05'
const ERASER_BASE = 'M 15 0 L 0 0'
const ERASER_SEAM = 'M 0 0 L 9 9'
const ERASER_FILL_1 =
  'M 0.75 10.35 C -0.25 11.25 -0.25 12.75 0.75 13.75 L 5.05 18.05 L 11.05 18.05 L 11.485 17.615 L 2.485 8.615 L 0.75 10.35 Z'
const ERASER_FILL_2 =
  'M 10.35 0.75 C 11.35 -0.25 12.85 -0.25 13.75 0.75 L 19.35 6.35 C 20.35 7.35 20.35 8.85 19.35 9.75 L 12.615 16.485 L 3.616 7.484 L 10.35 0.75 Z'

export const eraserOff = `<svg viewBox="0 0 24 24" width="24" height="24"><g transform="translate(1.9 2.9)">${line(
  ERASER_BODY,
)}</g><g transform="translate(7 21)">${line(ERASER_BASE)}</g><g transform="translate(5 11)">${line(
  ERASER_SEAM,
)}</g></svg>`

export const eraserOn = `<svg viewBox="0 0 24 24" width="24" height="24"><g transform="translate(1.9 3)"><path d="${ERASER_FILL_1}" fill="${INK}"/><path d="${ERASER_FILL_2}" fill="${INK}"/></g><g transform="translate(7 21)">${line(
  ERASER_BASE,
)}</g></svg>`

/** 放大镜：只填圆，手柄仍是线 */
export const magnifierOff = `<svg viewBox="0 0 24 24" width="24" height="24"><circle cx="11" cy="11" r="7" fill="none" stroke="${INK}" stroke-width="1.6"/><g transform="translate(16.2 16.2)">${line(
  'M 4.3 4.3 L 0 0',
)}</g></svg>`

export const magnifierOn = `<svg viewBox="0 0 24 24" width="24" height="24"><circle cx="11" cy="11" r="7" fill="${INK}" stroke="${INK}" stroke-width="1.6"/><g transform="translate(16.2 16.2)">${line(
  'M 4.3 4.3 L 0 0',
)}</g></svg>`

/** 板中板：只填幕框，横托与支点仍是线 */
const BOARD_SCREEN =
  'M 18 0 L 18 11 C 18 11.3511 17.9076 11.696 17.732 12 C 17.5565 12.304 17.304 12.5565 17 12.7321 C 16.696 12.9076 16.3511 13 16 13 L 2 13 C 1.64893 13 1.30404 12.9076 1 12.7321 C 0.695961 12.5565 0.443486 12.304 0.267949 12 C 0.0924125 11.696 0 11.3511 0 11 L 0 0'

export const boardOff = `<svg viewBox="0 0 24 24" width="24" height="24"><g transform="translate(3.5 3)">${line(
  'M 0 0 L 20 0',
)}</g><g transform="translate(4.5 3)">${line(BOARD_SCREEN)}</g><g transform="translate(8.5 16)">${line(
  'M 0 5 L 5 0 L 10 5',
)}</g></svg>`

export const boardOn = `<svg viewBox="0 0 24 24" width="24" height="24"><g transform="translate(3.5 3)">${line(
  'M 0 0 L 20 0',
)}</g><g transform="translate(4.5 3)"><path d="${BOARD_SCREEN}" fill="${INK}" stroke="${INK}" stroke-width="1.6" stroke-linejoin="round"/></g><g transform="translate(8.5 16)">${line(
  'M 0 5 L 5 0 L 10 5',
)}</g></svg>`

/** 展开 / 收起：只有一态，永不实心 */
export const chevronDown = `<svg viewBox="0 0 24 24" width="24" height="24"><g transform="translate(7.5 9)">${line(
  'M 0 0 L 6 6 L 12 0',
  1.7,
)}</g></svg>`

/** 收起态柄上的 ⌃ */
export const chevronUp = (color = '#2F3540') =>
  `<svg viewBox="0 0 22 22" width="22" height="22"><g transform="translate(5.5 8.2)">${line(
    'M 0 5.5 L 5.5 0 L 11 5.5',
    1.56,
    color,
  )}</g></svg>`

/** 结束放映：投影幕 + ×。它是命令不是工具，没有选中态 */
export const exitIcon = `<svg viewBox="0 0 26 26" width="26" height="26"><rect x="3.9" y="5" width="18.2" height="13.9" rx="1.52" fill="none" stroke="#3F444B" stroke-width="1.95"/><path d="M 13 1.9 L 13 4.93 M 13 18.8 L 13 22.48 M 8 23 L 17.97 23 M 10.2 8.9 L 15.83 14.53 M 15.83 8.9 L 10.2 14.53" fill="none" stroke="#3F444B" stroke-width="1.95" stroke-linecap="round"/></svg>`

/** 浮标上下键：细折线，不是实心三角 */
export const floatPrev = (color = 'currentColor') =>
  `<svg viewBox="0 0 21 21" width="21" height="21"><g transform="translate(5.2 7.9)">${line(
    'M 0 5.25 L 5.25 0 L 10.5 5.25',
    1.49,
    color,
  )}</g></svg>`

export const floatNext = (color = 'currentColor') =>
  `<svg viewBox="0 0 21 21" width="21" height="21"><g transform="translate(5.2 7.9)">${line(
    'M 0 0 L 5.25 5.25 L 10.5 0',
    1.49,
    color,
  )}</g></svg>`

/** 笔宽三档：设计稿的示意字形，实际线宽 2 / 4 / 7 */
export const widthGlyph = (w: number) =>
  `<svg viewBox="0 0 26 26" width="26" height="26"><g transform="translate(8.6 5.8)"><path d="M 10.5083 0 C 4.33333 0 0 4.11667 0 8.775 C 0 13.4333 4.33333 17.55 10.5083 17.55" fill="none" stroke="#111111" stroke-width="${w}" stroke-linecap="round"/></g></svg>`

/** 调色板 8 色（含白、黑）—— 选中环 42，色块 28 */
export const PALETTE_COLORS = [
  '#FF1200',
  '#FF8B00',
  '#331EB5',
  '#306ED9',
  '#306C01',
  '#66D552',
  '#FFFFFF',
  '#000000',
]
