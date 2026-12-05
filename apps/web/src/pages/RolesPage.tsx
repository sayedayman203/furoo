import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { RoleDto } from '@mbr/shared';
import { api } from '../api/client';
import { usePermissions, useRoles } from '../api/hooks';
import { useAuth } from '../auth/AuthProvider';
import { Icon } from '../components/Icon';
import { Badge, Button, Card, ErrorNote, Field, Loading, Modal, PageHeader, TextInput } from '../components/ui';
import { useI18n } from '../i18n/I18nProvider';

export function RolesPage() {
  const { t } = useI18n();
  const { can, reload } = useAuth();
  const roles = useRoles();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    if (!selectedId && roles.data?.length) setSelectedId(roles.data.find((r) => !r.isSystem)?.id ?? roles.data[0]!.id);
  }, [roles.data, selectedId]);

  const selected = roles.data?.find((r) => r.id === selectedId) ?? null;
  const canManage = can('roles.manage');

  return (
    <>
      <PageHeader
        title={t('roles.title')}
        subtitle={t('roles.subtitle')}
        actions={
          canManage && (
            <Button variant="primary" onClick={() => setCreating(true)}>
              <Icon name="plus" size={16} /> {t('roles.new')}
            </Button>
          )
        }
      />
      {roles.isLoading ? (
        <Loading />
      ) : (
        <div className="split">
          <Card padded={false} className="role-list">
            {roles.data?.map((r) => (
              <button key={r.id} type="button" className={`role-item ${r.id === selectedId ? 'active' : ''}`} onClick={() => setSelectedId(r.id)}>
                <div>
                  <strong>{r.name}</strong>
                  <small className="muted">{t('roles.users', { n: r.userCount })}</small>
                </div>
                {r.isSystem ? <Badge tone="warning">{t('roles.system')}</Badge> : <Badge tone="muted">{r.permissions.length}</Badge>}
              </button>
            ))}
          </Card>
          {selected ? (
            <RoleEditor
              key={selected.id}
              role={selected}
              canManage={canManage}
              onSaved={reload}
              onDeleted={() => setSelectedId(null)}
              onCopied={setSelectedId}
            />
          ) : (
            <Card>{t('roles.pick')}</Card>
          )}
        </div>
      )}
      {creating && (
        <NewRoleModal
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            setCreating(false);
            setSelectedId(id);
          }}
        />
      )}
    </>
  );
}

function RoleEditor({
  role,
  canManage,
  onSaved,
  onDeleted,
  onCopied,
}: {
  role: RoleDto;
  canManage: boolean;
  onSaved: () => Promise<void>;
  onDeleted: () => void;
  onCopied: (id: string) => void;
}) {
  const { t, name, locale } = useI18n();
  const qc = useQueryClient();
  const catalogue = usePermissions();
  const [selected, setSelected] = useState(() => new Set(role.permissions));
  const [roleName, setRoleName] = useState(role.name);
  const readOnly = role.isSystem || !canManage;
  const total = useMemo(() => catalogue.data?.reduce((n, g) => n + g.permissions.length, 0) ?? 0, [catalogue.data]);
  const dirty = roleName !== role.name || selected.size !== role.permissions.length || role.permissions.some((p) => !selected.has(p));

  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ['roles'] });
    await onSaved(); // my own grants may have changed
  };
  const save = useMutation({ mutationFn: () => api.patch(`/roles/${role.id}`, { name: roleName, permissions: [...selected] }), onSuccess: refresh });
  const copy = useMutation({
    mutationFn: () => api.post<RoleDto>(`/roles/${role.id}/copy`, { name: t('roles.copyName', { name: role.name }) }),
    onSuccess: async (r) => {
      await qc.invalidateQueries({ queryKey: ['roles'] });
      onCopied(r.id);
    },
  });
  const remove = useMutation({
    mutationFn: () => api.delete(`/roles/${role.id}`),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['roles'] });
      onDeleted();
    },
  });

  const toggle = (code: string, on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(code);
      else next.delete(code);
      return next;
    });

  return (
    <Card className="role-editor">
      <div className="role-editor-head">
        <div className="grow">
          {readOnly ? (
            <h2>{role.name}</h2>
          ) : (
            <TextInput aria-label={t('roles.name')} className="input input-title" value={roleName} onChange={(e) => setRoleName(e.target.value)} />
          )}
          <small className="muted">{role.isSystem ? t('roles.systemHint') : t('roles.selected', { n: selected.size, total })}</small>
        </div>
        {canManage && (
          <div className="row-gap">
            <Button className="btn-sm" onClick={() => copy.mutate()} disabled={copy.isPending}>
              <Icon name="copy" size={15} /> {t('roles.copy')}
            </Button>
            {!role.isSystem && (
              <Button
                className="btn-sm"
                variant="danger"
                disabled={role.userCount > 0 || remove.isPending}
                title={role.userCount > 0 ? t('roles.inUse') : undefined}
                onClick={() => remove.mutate()}
              >
                <Icon name="trash" size={15} /> {t('common.delete')}
              </Button>
            )}
          </div>
        )}
      </div>

      <ErrorNote error={save.error ?? copy.error ?? remove.error} />

      {catalogue.isLoading ? (
        <Loading />
      ) : (
        <div className="perm-groups">
          {catalogue.data?.map((g) => {
            const codes = g.permissions.map((p) => p.code);
            const on = codes.filter((c) => selected.has(c)).length;
            return (
              <section key={g.module} className="perm-group">
                <header>
                  <h3>{name(g)}</h3>
                  <span className="muted small">
                    {on}/{codes.length}
                  </span>
                  {!readOnly && (
                    <span className="perm-group-actions">
                      <button type="button" className="link" onClick={() => setSelected((s) => new Set([...s, ...codes]))}>
                        {t('roles.selectAll')}
                      </button>
                      <button type="button" className="link" onClick={() => setSelected((s) => new Set([...s].filter((c) => !codes.includes(c))))}>
                        {t('roles.clear')}
                      </button>
                    </span>
                  )}
                </header>
                <ul>
                  {g.permissions.map((p) => (
                    <li key={p.code} className={selected.has(p.code) ? 'on' : ''}>
                      <label>
                        <input
                          type="checkbox"
                          checked={selected.has(p.code)}
                          disabled={readOnly}
                          onChange={(e) => toggle(p.code, e.target.checked)}
                        />
                        <span className="perm-text">
                          <span>{locale === 'ar' ? p.nameAr : p.nameEn}</span>
                          <code>{p.code}</code>
                        </span>
                      </label>
                      <span className="perm-tags">
                        <Badge tone="muted">{p.scope === 'location' ? t('roles.scopeLocation') : t('roles.scopeTenant')}</Badge>
                        {p.milestone > 1 && (
                          <Badge tone="warning" title={t('roles.milestoneHint', { n: p.milestone })}>
                            {t('roles.milestone', { n: p.milestone })}
                          </Badge>
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      )}

      {!readOnly && (
        <footer className="sticky-footer">
          <Button
            onClick={() => {
              setSelected(new Set(role.permissions));
              setRoleName(role.name);
            }}
            disabled={!dirty}
          >
            {t('common.cancel')}
          </Button>
          <Button variant="primary" disabled={!dirty || save.isPending} onClick={() => save.mutate()}>
            {t('common.save')}
          </Button>
        </footer>
      )}
    </Card>
  );
}

function NewRoleModal({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const [roleName, setRoleName] = useState('');
  const [description, setDescription] = useState('');
  const create = useMutation({
    mutationFn: () => api.post<RoleDto>('/roles', { name: roleName, ...(description ? { description } : {}), permissions: [] }),
    onSuccess: async (r) => {
      await qc.invalidateQueries({ queryKey: ['roles'] });
      onCreated(r.id);
    },
  });
  return (
    <Modal
      title={t('roles.new')}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" disabled={!roleName.trim() || create.isPending} onClick={() => create.mutate()}>
            {t('common.create')}
          </Button>
        </>
      }
    >
      <Field label={t('roles.name')}>{(id) => <TextInput id={id} value={roleName} onChange={(e) => setRoleName(e.target.value)} autoFocus />}</Field>
      <Field label={t('roles.description')}>
        {(id) => <TextInput id={id} value={description} onChange={(e) => setDescription(e.target.value)} />}
      </Field>
      <ErrorNote error={create.error} />
    </Modal>
  );
}
