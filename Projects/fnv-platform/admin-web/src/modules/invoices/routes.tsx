import type { RouteObject } from 'react-router-dom'
import InvoicesPage from './pages/InvoicesPage'
import InvoiceDetailPage from './pages/InvoiceDetailPage'

export const invoicesRoutes: RouteObject[] = [
  { path: 'invoices', element: <InvoicesPage /> },
  { path: 'invoices/:id', element: <InvoiceDetailPage /> },
]
