import type { ReceiptBlock, ReceiptDocument } from '@mbr/shared';

/**
 * ESC/POS encoder for 58/80 mm thermal printers.
 *
 * Text is RASTERISED on a canvas and sent as a bitmap (GS v 0). Cheap
 * thermal printers have no Arabic code page and cannot shape Arabic letters,
 * so printing text natively would come out garbled; a bitmap prints the
 * browser's correctly shaped, right-to-left text on any printer. The receipt
 * number barcode uses the printer's native CODE128 command, which is crisp
 * and scannable.
 */

const ESC = 0x1b;
const GS = 0x1d;

/** Printable dots per line at 203 dpi. */
export const DOTS = { 58: 384, 80: 576 } as const;

export const commands = {
  init: () => [ESC, 0x40],
  /** Pulse drawer pin 2 (most cash drawers): ESC p m t1 t2. */
  drawerKick: () => [ESC, 0x70, 0x00, 0x19, 0xfa],
  feed: (lines: number) => [ESC, 0x64, Math.min(255, lines)],
  cut: () => [GS, 0x56, 0x42, 0x00],
  center: () => [ESC, 0x61, 0x01],
  left: () => [ESC, 0x61, 0x00],
  code128: (value: string) => {
    const data = [0x7b, 0x42, ...Array.from(value, (c) => c.charCodeAt(0) & 0x7f)]; // {B = code set B
    return [GS, 0x68, 64, GS, 0x77, 2, GS, 0x48, 0x00, GS, 0x6b, 73, data.length, ...data];
  },
};

/** 1-bit raster image command (GS v 0) from an RGBA bitmap. */
export function rasterCommand(rgba: Uint8ClampedArray, width: number, height: number): number[] {
  const bytesPerRow = Math.ceil(width / 8);
  const out = [GS, 0x76, 0x30, 0x00, bytesPerRow & 0xff, bytesPerRow >> 8, height & 0xff, height >> 8];
  for (let y = 0; y < height; y++) {
    for (let bx = 0; bx < bytesPerRow; bx++) {
      let byte = 0;
      for (let bit = 0; bit < 8; bit++) {
        const x = bx * 8 + bit;
        if (x >= width) continue;
        const i = (y * width + x) * 4;
        const lum = 0.299 * rgba[i]! + 0.587 * rgba[i + 1]! + 0.114 * rgba[i + 2]!;
        if (rgba[i + 3]! > 127 && lum < 140) byte |= 0x80 >> bit;
      }
      out.push(byte);
    }
  }
  return out;
}

const FONT = "'Noto Sans Arabic', 'Segoe UI', Tahoma, sans-serif";
const SIZES = { sm: 20, md: 24, lg: 32 } as const;

/** Draws the text blocks of a receipt onto a canvas the width of the paper. */
function renderBlocks(blocks: ReceiptBlock[], width: number, rtl: boolean): HTMLCanvasElement {
  const pad = 4;
  const measure = document.createElement('canvas').getContext('2d')!;
  const lineHeight = (b: ReceiptBlock) => ('size' in b && b.size ? SIZES[b.size] : SIZES.md) + 8;

  // Wrap long text blocks to the paper width first, to know the height.
  const rows: { block: ReceiptBlock; text?: string }[] = [];
  for (const b of blocks) {
    if (b.type !== 'text') {
      rows.push({ block: b });
      continue;
    }
    measure.font = `${b.bold ? 700 : 400} ${SIZES[b.size ?? 'md']}px ${FONT}`;
    let line = '';
    for (const word of b.text.split(' ')) {
      const next = line ? `${line} ${word}` : word;
      if (measure.measureText(next).width > width - pad * 2 && line) {
        rows.push({ block: b, text: line });
        line = word;
      } else line = next;
    }
    rows.push({ block: b, text: line });
  }

  const height = rows.reduce((h, r) => h + (r.block.type === 'rule' ? 14 : r.block.type === 'feed' ? 0 : lineHeight(r.block)), 0) + pad;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = Math.max(1, height);
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, width, canvas.height);
  ctx.fillStyle = '#000';
  ctx.direction = rtl ? 'rtl' : 'ltr';
  ctx.textBaseline = 'top';

  const start = rtl ? width - pad : pad;
  const end = rtl ? pad : width - pad;
  let y = pad;
  for (const { block: b, text } of rows) {
    if (b.type === 'rule') {
      ctx.fillRect(pad, y + 6, width - pad * 2, 2);
      y += 14;
      continue;
    }
    if (b.type === 'feed' || b.type === 'barcode') continue;
    const size = SIZES[b.size ?? 'md'];
    ctx.font = `${b.bold ? 700 : 400} ${size}px ${FONT}`;
    if (b.type === 'text') {
      const align = b.align ?? 'start';
      ctx.textAlign = align === 'center' ? 'center' : align;
      ctx.fillText(text ?? '', align === 'center' ? width / 2 : align === 'end' ? end : start, y);
    } else {
      ctx.textAlign = 'start';
      ctx.fillText(b.start, start, y);
      ctx.textAlign = 'end';
      ctx.fillText(b.end, end, y);
    }
    y += size + 8;
  }
  return canvas;
}

/** Full print job: bitmap receipt, native barcode, feed, cut, optional drawer kick. */
export function encodeReceipt(doc: ReceiptDocument, opts: { openDrawer?: boolean } = {}): Uint8Array {
  const width = DOTS[doc.widthMm];
  const barcode = doc.blocks.find((b): b is Extract<ReceiptBlock, { type: 'barcode' }> => b.type === 'barcode');
  const canvas = renderBlocks(
    doc.blocks.filter((b) => b.type !== 'barcode'),
    width,
    doc.dir === 'rtl',
  );
  const img = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);

  const bytes: number[] = [...commands.init()];
  if (opts.openDrawer) bytes.push(...commands.drawerKick());
  // Some printers buffer limited raster heights; send in bands of 256 rows.
  for (let y0 = 0; y0 < canvas.height; y0 += 256) {
    const h = Math.min(256, canvas.height - y0);
    bytes.push(...rasterCommand(img.data.subarray(y0 * width * 4, (y0 + h) * width * 4), width, h));
  }
  if (barcode) bytes.push(...commands.center(), ...commands.code128(barcode.value), ...commands.left());
  bytes.push(...commands.feed(4), ...commands.cut());
  return Uint8Array.from(bytes);
}
