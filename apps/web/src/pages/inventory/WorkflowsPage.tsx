import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AMOUNT_PROCESSES,
  CURRENCY_CODES,
  STAGE_PERMISSIONS,
  STAGE_SIDES,
  WORKFLOW_PROCESSES,
  type WorkflowDto,
  type WorkflowProcess,
  type WorkflowStageDto,
} from '@mbr/shared';
import { api } from '../../api/client';
import { usePermissions, useRoles } from '../../api/hooks';
import { useAuth } from '../../auth/AuthProvider';
import { Button, Card, Empty, ErrorNote, Loading, PageHeader, Select, TextInput } from '../../components/ui';
import { Icon } from '../../components/Icon';
import { useI18n } from '../../i18n/I18nProvider';
import type { MessageKey } from '../../i18n/messages';
import { Tabs } from './common';

type Draft = Omit<WorkflowStageDto, 'stageNo'>;

export function WorkflowsPage() {
  const { t, locale } = useI18n();
  const { can } = useAuth();
  const qc = useQueryClient();
  const [process, setProcess] = useState<WorkflowProcess>('transfer');
  const [stages, setStages] = useState<Draft[]>([]);
  const [saved, setSaved] = useState(false);
  const workflows = useQuery({ queryKey: ['workflows'], queryFn: () => api.get<WorkflowDto[]>('/workflows') });
  const roles = useRoles();
  const perms = usePermissions();
  const editable = can('workflows.manage');
  useEffect(() => {
    const wf = workflows.data?.find((w) => w.process === process);
    setStages((wf?.stages ?? []).map(({ stageNo: _n, ...s }) => s));
    setSaved(false);
  }, [workflows.data, process]);
  const save = useMutation({
    mutationFn: () => api.put(`/workflows/${process}`, { stages }),
    onSuccess: () => {
      setSaved(true);
      void qc.invalidateQueries({ queryKey: ['workflows'] });
    },
  });
  const permName = (code: string) => {
    const p = perms.data?.flatMap((g) => g.permissions).find((x) => x.code === code);
    return p ? (locale === 'ar' ? p.nameAr : p.nameEn) : code;
  };
  const set = (i: number, patch: Partial<Draft>) => {
    setSaved(false);
    setStages(stages.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  };
  const add = () =>
    setStages([
      ...stages,
      {
        nameEn: '',
        nameAr: '',
        permission: STAGE_PERMISSIONS[process][0],
        roleId: null,
        side: STAGE_SIDES[process][0],
        minQty: null,
        minValue: null,
        valueCurrency: null,
      },
    ]);

  return (
    <>
      <PageHeader title={t('inv.wf.title')} subtitle={t('inv.wf.subtitle')} />
      <Tabs
        value={process}
        onChange={setProcess}
        tabs={WORKFLOW_PROCESSES.map((p) => ({ id: p, label: t(`inv.approval.process.${p}` as MessageKey) }))}
      />
      <ErrorNote error={workflows.error} />
      {workflows.isLoading ? (
        <Loading />
      ) : (
        <Card padded={false} className="table-scroll">
          {!stages.length ? (
            <Empty>{t('inv.wf.none')}</Empty>
          ) : (
            <table className="table table-compact">
              <thead>
                <tr>
                  <th>{t('inv.wf.stage')}</th>
                  <th>{t('inv.wf.nameEn')}</th>
                  <th>{t('inv.wf.nameAr')}</th>
                  <th>{t('inv.wf.permission')}</th>
                  <th>{t('inv.wf.role')}</th>
                  <th>{t('inv.wf.side')}</th>
                  <th>{t('inv.wf.minQty')}</th>
                  <th>{t('inv.wf.minValue')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {stages.map((s, i) => (
                  <tr key={i}>
                    <td className="strong">{i + 1}</td>
                    <td>
                      <TextInput value={s.nameEn} disabled={!editable} onChange={(e) => set(i, { nameEn: e.target.value })} dir="ltr" />
                    </td>
                    <td>
                      <TextInput value={s.nameAr} disabled={!editable} onChange={(e) => set(i, { nameAr: e.target.value })} dir="rtl" />
                    </td>
                    <td>
                      <Select
                        value={s.permission}
                        disabled={!editable}
                        onChange={(e) => set(i, { permission: e.target.value as Draft['permission'] })}
                      >
                        {STAGE_PERMISSIONS[process].map((p) => (
                          <option key={p} value={p}>
                            {permName(p)}
                          </option>
                        ))}
                      </Select>
                    </td>
                    <td>
                      <Select value={s.roleId ?? ''} disabled={!editable} onChange={(e) => set(i, { roleId: e.target.value || null })}>
                        <option value="">{t('inv.wf.anyRole')}</option>
                        {roles.data?.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.name}
                          </option>
                        ))}
                      </Select>
                    </td>
                    <td>
                      <Select value={s.side} disabled={!editable} onChange={(e) => set(i, { side: e.target.value as Draft['side'] })}>
                        {STAGE_SIDES[process].map((side) => (
                          <option key={side} value={side}>
                            {t(`inv.wf.side.${side}` as MessageKey)}
                          </option>
                        ))}
                      </Select>
                    </td>
                    <td>
                      <TextInput
                        type="number"
                        min={1}
                        className="input input-qty"
                        disabled={!editable || (AMOUNT_PROCESSES as readonly string[]).includes(process)}
                        value={s.minQty ?? ''}
                        onChange={(e) => set(i, { minQty: e.target.value ? Math.max(1, Number(e.target.value)) : null })}
                      />
                    </td>
                    <td className="nowrap">
                      {process === 'stock_count' ? (
                        <span className="muted">—</span>
                      ) : (
                        <div className="row-gap">
                          <TextInput
                            type="number"
                            min={1}
                            className="input input-qty"
                            disabled={!editable}
                            value={s.minValue ?? ''}
                            onChange={(e) =>
                              set(i, {
                                minValue: e.target.value ? Number(e.target.value) : null,
                                valueCurrency: e.target.value ? (s.valueCurrency ?? 'EGP') : null,
                              })
                            }
                          />
                          <Select
                            value={s.valueCurrency ?? ''}
                            disabled={!editable || s.minValue === null}
                            onChange={(e) => set(i, { valueCurrency: (e.target.value || null) as Draft['valueCurrency'] })}
                          >
                            <option value="">—</option>
                            {CURRENCY_CODES.map((c) => (
                              <option key={c}>{c}</option>
                            ))}
                          </Select>
                        </div>
                      )}
                    </td>
                    <td className="cell-actions">
                      {editable && (
                        <button
                          type="button"
                          className="icon-btn"
                          aria-label={t('inv.remove')}
                          onClick={() => setStages(stages.filter((_, j) => j !== i))}
                        >
                          ×
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Card>
      )}
      <ErrorNote error={save.error} />
      {saved && <p className="text-success small">{t('inv.wf.saved')}</p>}
      {editable && (
        <div className="row-gap toolbar-bottom">
          <Button onClick={add} disabled={stages.length >= 6}>
            <Icon name="plus" size={16} /> {t('inv.wf.addStage')}
          </Button>
          <Button
            variant="primary"
            onClick={() => save.mutate()}
            disabled={save.isPending || stages.some((s) => !s.nameEn.trim() || !s.nameAr.trim())}
          >
            {t('inv.save')}
          </Button>
        </div>
      )}
    </>
  );
}
