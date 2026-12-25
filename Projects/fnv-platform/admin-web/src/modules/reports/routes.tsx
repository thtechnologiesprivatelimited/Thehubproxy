import type { RouteObject } from 'react-router-dom'
import GoodsInTicketsPage from './pages/GoodsInTicketsPage'
import ReconcilePage from './pages/ReconcilePage'

// Reports is now a single report — Reconcile — which folds the day's
// fulfilment, returns and P&L into one insight. The older per-metric pages
// (wastage, sales, fill rate, …) are retired from the menu. goods-in-tickets
// stays routed only because Payables deep-links to it; it is not in the menu.
export const reportsRoutes: RouteObject[] = [
  { path: 'reports', element: <ReconcilePage /> },
  { path: 'reports/goods-in-tickets', element: <GoodsInTicketsPage /> },
]
