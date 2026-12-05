import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { buildTspl, ean13Modules, type LabelData, type LabelsDto, type Paginated, type TransferDto } from '@mbr/shared';
import { api } from '../../api/client';
import { Button, Card, Empty, ErrorNote, Field, Loading, PageHeader, Select } from '../../components/ui';
import { useI18n } from '../../i18n/I18nProvider';
import { LineEditor, LocationSelect, Tabs, type DraftLine } from './common';

/** EAN-13 as SVG: 95 modules plus quiet zones, sized in millimetres by the parent. */
export function Ean13({ code }: { code: string }) {
  const bars = useMemo(() => {
    try {
      return ean13Modules(code);
    } catch {
      return null;
    }
  }, [code]);
  if (!bars) return <span className="code">{code}</span>;
  const rects: { x: number; w: number }[] = [];
  for (let i = 0; i < bars.length; i++) {
    if (bars[i] !== '1') continue;
    const last = rects.at(-1);
    if (last && last.x + last.w === i + 9) last.w++;
    else rects.push({ x: i + 9, w: 1 });
  }
  const guard = (x: number) => x < 12 || (x >= 54 && x < 59) || x >= 101;
  return (
    <svg className="ean13" viewBox="0 0 113 40" preserveAspectRatio="none" role="img" aria-label={code}>
      {rects.map((r) => (
        <rect key={r.x} x={r.x} y={0} width={r.w} height={guard(r.x) ? 36 : 31} fill="#000" />
      ))}
      <text x="4" y="39.5" fontSize="6.5" fontFamily="monospace">
        {code[0]}
      </text>
      <text x="33" y="39.5" fontSize="6.5" fontFamily="monospace" textAnchor="middle" letterSpacing="1.4">
        {code.slice(1, 7)}
      </text>
      <text x="79" y="39.5" fontSize="6.5" fontFamily="monospace" textAnchor="middle" letterSpacing="1.4">
        {code.slice(7)}
      </text>
    </svg>
  );
}

function Label({ l, settings, ar }: { l: LabelData; settings: LabelsDto['settings']; ar: boolean }) {
  const has = (f: string) => settings.fields.includes(f as never);
  return (
    <div className="label" style={{ inlineSize: `${settings.widthMm}mm`, blockSize: `${settings.heightMm}mm` }}>
      {has('productName') && <div className="label-name">{ar ? (l.productNameAr ?? l.productName) : l.productName}</div>}
      <div className="label-meta">
        {has('size') && <strong>{l.size}</strong>}
        {has('colour') && <span>{ar ? (l.colourAr ?? l.colour) : l.colour}</span>}
        {has('price') && l.price && <strong className="label-price">{l.price}</strong>}
      </div>
      {has('barcode') && <Ean13 code={l.barcode} />}
      {has('sku') && <div className="label-sku">{l.sku}</div>}
    </div>
  );
}

let usbDevice: USBDevice | null = null;

async function sendTspl(text: string): Promise<string> {
  if (!navigator.usb) throw new Error('WebUSB not supported');
  usbDevice ??= await navigator.usb.requestDevice({ filters: [{ classCode: 7 }, {}] });
  const d = usbDevice;
  if (!d.opened) await d.open();
  if (!d.configuration) await d.selectConfiguration(1);
  let target: { iface: number; ep: number } | null = null;
  for (const i of d.configuration?.interfaces ?? []) {
    const ep = i.alternate.endpoints.find((e) => e.direction === 'out' && e.type === 'bulk');
    if (ep) target = { iface: i.interfaceNumber, ep: ep.endpointNumber };
  }
  if (!target) throw new Error('No bulk OUT endpoint (not a label printer?)');
  const iface = d.configuration!.interfaces.find((i) => i.interfaceNumber === target.iface)!;
  if (!iface.claimed) await d.claimInterface(target.iface);
  const bytes = new TextEncoder().encode(text);
  for (let i = 0; i < bytes.length; i += 4096) {
    const res = await d.transferOut(target.ep, bytes.slice(i, i + 4096));
    if (res.status !== 'ok') throw new Error(`USB transfer ${res.status}`);
  }
  return [d.manufacturerName, d.productName].filter(Boolean).join(' ') || 'USB printer';
}

type Source = 'receipt' | 'transfer' | 'stock';

export function LabelsPage() {
  const { t, locale, dateTime } = useI18n();
  const [params] = useSearchParams();
  const [source, setSource] = useState<Source>(params.get('transferId') ? 'transfer' : params.get('receiptId') ? 'receipt' : 'stock');
  const [locationId, setLocationId] = useState(params.get('locationId') ?? '');
  const [receiptId, setReceiptId] = useState(params.get('receiptId') ?? '');
  const [transferId, setTransferId] = useState(params.get('transferId') ?? '');
  const [lines, setLines] = useState<DraftLine[]>([]);
  const [usbMsg, setUsbMsg] = useState<string | null>(null);
  const [usbErr, setUsbErr] = useState<unknown>(null);

  const receipts = useQuery({
    queryKey: ['goods-receipts', 'labels', locationId],
    enabled: source === 'receipt' && !!locationId,
    queryFn: () =>
      api.get<Paginated<{ id: string; number: string; receivedAt: string; totalQty: number }>>(
        `/goods-receipts?pageSize=50&locationId=${locationId}`,
      ),
  });
  const transfers = useQuery({
    queryKey: ['transfers', 'labels', locationId],
    enabled: source === 'transfer' && !!locationId,
    queryFn: () => api.get<Paginated<TransferDto>>(`/transfers?pageSize=50&locationId=${locationId}&direction=in&status=received`),
  });

  const qs =
    source === 'receipt' && receiptId
      ? `receiptId=${receiptId}`
      : source === 'transfer' && transferId
        ? `transferId=${transferId}`
        : source === 'stock' && lines.length
          ? `variantIds=${lines.map((l) => `${l.variant.id}:${l.qty}`).join(',')}`
          : null;
  const labels = useQuery({
    queryKey: ['labels', locationId, qs],
    enabled: !!locationId && !!qs,
    queryFn: () => api.get<LabelsDto>(`/labels?locationId=${locationId}&${qs}`),
  });
  const settings = labels.data?.settings;
  const all = (labels.data?.items ?? []).flatMap((l) => Array.from({ length: Math.min(l.copies, 200) }, () => l));
  const total = (labels.data?.items ?? []).reduce((n, l) => n + l.copies, 0);

  const printUsb = async () => {
    setUsbErr(null);
    setUsbMsg(null);
    try {
      const name = await sendTspl(buildTspl(labels.data!.items, labels.data!.settings));
      setUsbMsg(t('inv.labels.sent', { n: total, printer: name }));
    } catch (e) {
      setUsbErr(e);
    }
  };

  return (
    <>
      <div className="no-print">
        <PageHeader title={t('inv.labels.title')} subtitle={t('inv.labels.subtitle', { w: settings?.widthMm ?? 40, h: settings?.heightMm ?? 25 })} />
        <Tabs
          value={source}
          onChange={setSource}
          tabs={[
            { id: 'receipt', label: t('inv.labels.fromReceipt') },
            { id: 'transfer', label: t('inv.labels.fromTransfer') },
            { id: 'stock', label: t('inv.labels.fromStock') },
          ]}
        />
        <Card>
          <div className="form-grid">
            <Field label={t('inv.location')}>
              {() => <LocationSelect value={locationId} onChange={setLocationId} allLabel={t('inv.pickLocation')} />}
            </Field>
            {source === 'receipt' && (
              <Field label={t('inv.labels.fromReceipt')}>
                {(id) => (
                  <Select id={id} value={receiptId} onChange={(e) => setReceiptId(e.target.value)}>
                    <option value="">—</option>
                    {receipts.data?.items.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.number} · {dateTime(r.receivedAt)} · {r.totalQty}
                      </option>
                    ))}
                    {receiptId && !receipts.data?.items.some((r) => r.id === receiptId) && <option value={receiptId}>{receiptId.slice(0, 8)}</option>}
                  </Select>
                )}
              </Field>
            )}
            {source === 'transfer' && (
              <Field label={t('inv.labels.fromTransfer')}>
                {(id) => (
                  <Select id={id} value={transferId} onChange={(e) => setTransferId(e.target.value)}>
                    <option value="">—</option>
                    {transfers.data?.items.map((tr) => (
                      <option key={tr.id} value={tr.id}>
                        {tr.number} · {tr.source.code} → {tr.destination.code} · {tr.totals.received}
                      </option>
                    ))}
                  </Select>
                )}
              </Field>
            )}
          </div>
          {source === 'stock' && locationId && <LineEditor lines={lines} onChange={setLines} locationId={locationId} />}
          <ErrorNote error={labels.error} />
          {labels.data && labels.data.items.length > 0 && (
            <div className="row-gap label-actions">
              <Button variant="primary" onClick={() => window.print()}>
                {t('inv.labels.print')}
              </Button>
              <Button onClick={() => void printUsb()} disabled={!navigator.usb}>
                {t('inv.labels.usb')}
              </Button>
              <span className="muted small">{t('inv.labels.total', { n: total })}</span>
            </div>
          )}
          {labels.data && <p className="muted small">{navigator.usb ? t('inv.labels.usbHint') : t('inv.labels.noUsb')}</p>}
          {usbMsg && <div className="text-success small">{usbMsg}</div>}
          <ErrorNote error={usbErr} />
        </Card>
        <h3 className="section-title">{t('inv.labels.preview')}</h3>
      </div>
      {labels.isFetching && !labels.data ? (
        <Loading />
      ) : !settings || !all.length ? (
        <div className="no-print">
          <Empty />
        </div>
      ) : (
        <div className="label-sheet" dir={locale === 'ar' ? 'rtl' : 'ltr'}>
          {all.map((l, i) => (
            <Label key={i} l={l} settings={settings} ar={locale === 'ar'} />
          ))}
        </div>
      )}
    </>
  );
}
