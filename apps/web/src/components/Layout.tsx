import { Suspense, useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import type { InboxSummaryDto } from '@mbr/shared';
import { api } from '../api/client';
import { useAuth } from '../auth/AuthProvider';
import { useI18n } from '../i18n/I18nProvider';
import type { MessageKey } from '../i18n/messages';
import { Icon, type IconName } from './Icon';
import { Avatar, Loading } from './ui';

interface NavItem {
  to: string;
  label: MessageKey;
  icon: IconName;
  permission?: string;
  /** Shown when the user holds any of these (anywhere). */
  anyOf?: string[];
}

const NAV: NavItem[] = [
  { to: '/', label: 'nav.overview', icon: 'overview' },
  { to: '/locations', label: 'nav.locations', icon: 'locations', permission: 'locations.view' },
  { to: '/products', label: 'nav.products', icon: 'products', permission: 'catalog.view' },
  { to: '/roles', label: 'nav.roles', icon: 'roles', permission: 'roles.view' },
  { to: '/users', label: 'nav.users', icon: 'users', permission: 'users.view' },
  { to: '/sales', label: 'nav.sales', icon: 'receipt', permission: 'pos.monitor' },
  { to: '/shifts', label: 'nav.shifts', icon: 'cash', permission: 'pos.monitor' },
  { to: '/tills', label: 'nav.tills', icon: 'pos', permission: 'pos.monitor' },
  { to: '/audit', label: 'nav.audit', icon: 'audit', permission: 'audit.view' },
];

const INVENTORY_NAV: NavItem[] = [
  { to: '/stock', label: 'nav.stock', icon: 'inventory', permission: 'inventory.view' },
  { to: '/transfers', label: 'nav.transfers', icon: 'transfer', anyOf: ['transfers.request', 'transfers.approve', 'transfers.dispatch'] },
  { to: '/reservations', label: 'nav.reservations', icon: 'users', anyOf: ['transfers.request', 'transfers.approve', 'transfers.dispatch'] },
  { to: '/stock-counts', label: 'nav.counts', icon: 'scan', anyOf: ['stock_counts.run', 'stock_counts.approve'] },
  { to: '/purchasing', label: 'nav.purchasing', icon: 'truck', anyOf: ['purchases.manage', 'suppliers.manage'] },
  { to: '/stock-reports', label: 'nav.stockReports', icon: 'reports', permission: 'inventory.view' },
  { to: '/labels', label: 'nav.labels', icon: 'tag', anyOf: ['inventory.view', 'purchases.manage', 'transfers.dispatch'] },
  { to: '/workflows', label: 'nav.workflows', icon: 'roles', permission: 'workflows.manage' },
];

const CASH_NAV: NavItem[] = [
  { to: '/dashboard', label: 'nav.dashboard', icon: 'overview', permission: 'reports.view' },
  { to: '/cashbox', label: 'nav.cashbox', icon: 'cash', anyOf: ['cashbox.view', 'cashbox.remit', 'cashbox.approve', 'cashbox.confirm'] },
  { to: '/expenses', label: 'nav.expenses', icon: 'receipt', anyOf: ['expenses.record', 'expenses.approve', 'settings.manage'] },
  { to: '/reports', label: 'nav.reportsCenter', icon: 'reports', permission: 'reports.view' },
];

export function Layout() {
  const { me, can, logout } = useAuth();
  const { t, locale, setLocale } = useI18n();
  const canApprove =
    !!me && ['transfers.approve', 'transfers.dispatch', 'stock_counts.approve', 'expenses.approve', 'cashbox.approve'].some((p) => can(p));
  const summary = useQuery({
    queryKey: ['approval-summary'],
    enabled: canApprove,
    queryFn: () => api.get<InboxSummaryDto>('/approvals/summary'),
    refetchInterval: 60_000,
  });
  // The transfers inbox shows stock processes; money processes have their own pages.
  const location = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);
  // Close the off-canvas menu on navigation, and with Escape.
  useEffect(() => {
    setMenuOpen(false);
    // Keep the current page's link visible in the scrolling sidebar.
    document.querySelector('.sidebar .nav-link.active')?.scrollIntoView({ block: 'nearest' });
  }, [location.pathname]);
  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setMenuOpen(false);
    document.addEventListener('keydown', onKey);
    document.body.classList.add('no-scroll');
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.classList.remove('no-scroll');
    };
  }, [menuOpen]);
  const pending = (summary.data?.byProcess.transfer ?? 0) + (summary.data?.byProcess.reservation ?? 0) + (summary.data?.byProcess.stock_count ?? 0);
  if (!me) return null;
  const visible = (n: NavItem) => (n.anyOf ? n.anyOf.some((p) => can(p)) : !n.permission || can(n.permission));

  return (
    <div className={`shell ${menuOpen ? 'menu-open' : ''}`}>
      <header className="topbar">
        <button type="button" className="icon-btn topbar-menu" onClick={() => setMenuOpen(true)} aria-label={t('nav.menu')} aria-expanded={menuOpen}>
          <Icon name="menu" size={22} />
          {pending + (summary.data?.byProcess.expense ?? 0) + (summary.data?.byProcess.remittance ?? 0) > 0 && <span className="topbar-dot" />}
        </button>
        <div className="brand brand-compact">
          <span className="brand-mark">{locale === 'ar' ? 'ف' : 'F'}</span>
          <div>
            <strong>{t('appName')}</strong>
            <small>{me.tenant.name}</small>
          </div>
        </div>
        <Avatar name={me.user.fullName} />
      </header>
      <div className="sidebar-backdrop" onClick={() => setMenuOpen(false)} aria-hidden="true" />
      <aside className="sidebar" id="sidebar">
        <div className="brand">
          <span className="brand-mark">{locale === 'ar' ? 'ف' : 'F'}</span>
          <div>
            <strong>{t('appName')}</strong>
            <small>{me.tenant.name}</small>
          </div>
          <button type="button" className="icon-btn sidebar-close" onClick={() => setMenuOpen(false)} aria-label={t('common.close')}>
            <Icon name="close" size={20} />
          </button>
        </div>

        <nav className="nav">
          {NAV.filter(visible).map((n) => (
            <NavLink key={n.to} to={n.to} end={n.to === '/'} className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
              <Icon name={n.icon} />
              <span>{t(n.label)}</span>
            </NavLink>
          ))}
          {INVENTORY_NAV.some(visible) && <div className="nav-section">{t('nav.sectionInventory')}</div>}
          {INVENTORY_NAV.filter(visible).map((n) => (
            <NavLink key={n.to} to={n.to} className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
              <Icon name={n.icon} />
              <span>{t(n.label)}</span>
              {n.to === '/transfers' && pending > 0 && <span className="nav-count">{pending}</span>}
            </NavLink>
          ))}
          {CASH_NAV.some(visible) && <div className="nav-section">{t('nav.sectionCash')}</div>}
          {CASH_NAV.filter(visible).map((n) => (
            <NavLink key={n.to} to={n.to} className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
              <Icon name={n.icon} />
              <span>{t(n.label)}</span>
              {n.to === '/expenses' && (summary.data?.byProcess.expense ?? 0) > 0 && (
                <span className="nav-count">{summary.data!.byProcess.expense}</span>
              )}
              {n.to === '/cashbox' && (summary.data?.byProcess.remittance ?? 0) > 0 && (
                <span className="nav-count">{summary.data!.byProcess.remittance}</span>
              )}
            </NavLink>
          ))}
        </nav>

        <div className="sidebar-footer">
          <div className="me">
            <Avatar name={me.user.fullName} />
            <div>
              <strong>{me.user.fullName}</strong>
              <small>{me.user.email}</small>
            </div>
          </div>
          <div className="sidebar-actions">
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setLocale(locale === 'ar' ? 'en' : 'ar')}>
              <Icon name="globe" size={16} /> {t('lang.switch')}
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => void logout()}>
              <Icon name="logout" size={16} /> {t('nav.signOut')}
            </button>
          </div>
        </div>
      </aside>
      <main className="content">
        <Suspense fallback={<Loading />}>
          <Outlet />
        </Suspense>
      </main>
    </div>
  );
}
