import { receiptToHtml, type ReceiptDocument } from '@mbr/shared';
import { meta } from '../lib/db';
import { commands, encodeReceipt } from './escpos';

/**
 * Receipt printer over WebUSB (Chrome/Edge on desktop and Android), with the
 * browser print dialog as the fallback when no printer is paired, the browser
 * has no WebUSB, or a print fails.
 */

let device: USBDevice | null = null;
let endpoint: { iface: number; ep: number } | null = null;

export const webUsbSupported = () => typeof navigator !== 'undefined' && !!navigator.usb;

function findBulkOut(d: USBDevice): { iface: number; ep: number } | null {
  for (const i of d.configuration?.interfaces ?? []) {
    const ep = i.alternate.endpoints.find((e) => e.direction === 'out' && e.type === 'bulk');
    if (ep) return { iface: i.interfaceNumber, ep: ep.endpointNumber };
  }
  return null;
}

async function prepare(d: USBDevice): Promise<void> {
  if (!d.opened) await d.open();
  if (!d.configuration) await d.selectConfiguration(1);
  const found = findBulkOut(d);
  if (!found) throw new Error('No bulk OUT endpoint (not a receipt printer?)');
  const iface = d.configuration!.interfaces.find((i) => i.interfaceNumber === found.iface)!;
  if (!iface.claimed) await d.claimInterface(found.iface);
  device = d;
  endpoint = found;
}

/** Asks the user to pick a printer (needs a click). Remembers it for next time. */
export async function pairPrinter(): Promise<string> {
  if (!navigator.usb) throw new Error('WebUSB not supported');
  // classCode 7 = USB printer class; most ESC/POS printers report it.
  const d = await navigator.usb.requestDevice({ filters: [{ classCode: 7 }, {}] });
  await prepare(d);
  await meta.set('printer', { vendorId: d.vendorId, productId: d.productId });
  return printerName();
}

/** Reconnects to the remembered printer without a prompt (permission persists). */
export async function restorePrinter(): Promise<string | null> {
  if (!navigator.usb) return null;
  const saved = await meta.get('printer');
  if (!saved) return null;
  const d = (await navigator.usb.getDevices()).find((x) => x.vendorId === saved.vendorId && x.productId === saved.productId);
  if (!d) return null;
  try {
    await prepare(d);
    return printerName();
  } catch {
    return null;
  }
}

export function printerName(): string {
  if (!device) return '';
  return (
    [device.manufacturerName, device.productName].filter(Boolean).join(' ') || `USB ${device.vendorId.toString(16)}:${device.productId.toString(16)}`
  );
}

export const hasPrinter = () => !!device && !!endpoint;

async function send(bytes: Uint8Array): Promise<void> {
  if (!device || !endpoint) throw new Error('No printer');
  // Chunk: many printers have small USB buffers.
  for (let i = 0; i < bytes.length; i += 4096) {
    const res = await device.transferOut(endpoint.ep, bytes.slice(i, i + 4096));
    if (res.status !== 'ok') throw new Error(`USB transfer ${res.status}`);
  }
}

export async function openDrawer(): Promise<void> {
  await send(Uint8Array.from(commands.drawerKick()));
}

/** Prints via USB when available, otherwise (or on failure) via the browser dialog. */
export async function printReceipt(doc: ReceiptDocument, opts: { openDrawer?: boolean } = {}): Promise<'usb' | 'browser'> {
  if (hasPrinter()) {
    try {
      await send(encodeReceipt(doc, opts));
      return 'usb';
    } catch (err) {
      console.warn('USB print failed, falling back to the browser', err);
    }
  }
  printInBrowser(doc);
  return 'browser';
}

/** window.print() fallback through a hidden iframe sized to the paper width. */
export function printInBrowser(doc: ReceiptDocument): void {
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;inset-inline-end:0;bottom:0;width:0;height:0;border:0;';
  document.body.appendChild(frame);
  const w = frame.contentWindow!;
  w.document.open();
  w.document.write(receiptToHtml(doc));
  w.document.close();
  w.focus();
  setTimeout(() => {
    w.print();
    setTimeout(() => frame.remove(), 1000);
  }, 50);
}
