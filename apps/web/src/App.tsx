import { lazy, type ComponentType } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { useAuth } from './auth/AuthProvider';
import { Layout } from './components/Layout';
import { Loading } from './components/ui';
import { LoginPage } from './pages/LoginPage';
import { OverviewPage } from './pages/OverviewPage';

/**
 * Pages are code-split (M4): the login screen and shell load first, every
 * other page is its own chunk fetched on navigation.
 */
const page = <K extends string>(load: () => Promise<Record<K, ComponentType>>, name: K) => lazy(async () => ({ default: (await load())[name] }));

const AuditPage = page(() => import('./pages/AuditPage'), 'AuditPage');
const LocationsPage = page(() => import('./pages/LocationsPage'), 'LocationsPage');
const SalesPage = page(() => import('./pages/PosPages'), 'SalesPage');
const ShiftsPage = page(() => import('./pages/PosPages'), 'ShiftsPage');
const TillsPage = page(() => import('./pages/PosPages'), 'TillsPage');
const ProductDetailPage = page(() => import('./pages/ProductDetailPage'), 'ProductDetailPage');
const ProductsPage = page(() => import('./pages/ProductsPage'), 'ProductsPage');
const RolesPage = page(() => import('./pages/RolesPage'), 'RolesPage');
const UsersPage = page(() => import('./pages/UsersPage'), 'UsersPage');
const StockCountPage = page(() => import('./pages/inventory/CountPages'), 'StockCountPage');
const StockCountsPage = page(() => import('./pages/inventory/CountPages'), 'StockCountsPage');
const LabelsPage = page(() => import('./pages/inventory/LabelsPage'), 'LabelsPage');
const PurchasingPage = page(() => import('./pages/inventory/PurchasingPages'), 'PurchasingPage');
const StockPage = page(() => import('./pages/inventory/StockPages'), 'StockPage');
const StockReportsPage = page(() => import('./pages/inventory/StockPages'), 'StockReportsPage');
const ReservationsPage = page(() => import('./pages/inventory/TransferPages'), 'ReservationsPage');
const TransfersPage = page(() => import('./pages/inventory/TransferPages'), 'TransfersPage');
const WorkflowsPage = page(() => import('./pages/inventory/WorkflowsPage'), 'WorkflowsPage');
const DashboardPage = page(() => import('./pages/cash/DashboardPage'), 'DashboardPage');
const CashboxPage = page(() => import('./pages/cash/CashboxPage'), 'CashboxPage');
const ExpensesPage = page(() => import('./pages/cash/ExpensesPage'), 'ExpensesPage');
const ReportsPage = page(() => import('./pages/cash/ReportsPage'), 'ReportsPage');

/** Users who can see reports land on the owner dashboard; everyone else on the overview. */
function Home() {
  const { can } = useAuth();
  return can('reports.view') ? <Navigate to="/dashboard" replace /> : <OverviewPage />;
}

export function App() {
  const { status } = useAuth();
  if (status === 'loading') return <Loading />;
  if (status === 'signedOut') return <LoginPage />;
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<Home />} />
        <Route path="overview" element={<OverviewPage />} />
        <Route path="dashboard" element={<DashboardPage />} />
        <Route path="cashbox" element={<CashboxPage />} />
        <Route path="expenses" element={<ExpensesPage />} />
        <Route path="reports" element={<ReportsPage />} />
        <Route path="locations" element={<LocationsPage />} />
        <Route path="products" element={<ProductsPage />} />
        <Route path="products/:id" element={<ProductDetailPage />} />
        <Route path="roles" element={<RolesPage />} />
        <Route path="users" element={<UsersPage />} />
        <Route path="sales" element={<SalesPage />} />
        <Route path="shifts" element={<ShiftsPage />} />
        <Route path="tills" element={<TillsPage />} />
        <Route path="audit" element={<AuditPage />} />
        <Route path="stock" element={<StockPage />} />
        <Route path="transfers" element={<TransfersPage />} />
        <Route path="reservations" element={<ReservationsPage />} />
        <Route path="stock-counts" element={<StockCountsPage />} />
        <Route path="stock-counts/:id" element={<StockCountPage />} />
        <Route path="purchasing" element={<PurchasingPage />} />
        <Route path="stock-reports" element={<StockReportsPage />} />
        <Route path="labels" element={<LabelsPage />} />
        <Route path="workflows" element={<WorkflowsPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
