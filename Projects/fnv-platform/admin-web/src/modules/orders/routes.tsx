import type { RouteObject } from 'react-router-dom'
import OrdersPage from './pages/OrdersPage'
import ImportPage from './pages/ImportPage'
import ManualIndentPage from './pages/ManualIndentPage'
import QuarantinePage from './pages/QuarantinePage'
import MappingGridPage from './pages/MappingGridPage'
import MappingUnitsPage from './pages/MappingUnitsPage'

export const ordersRoutes: RouteObject[] = [
  { path: 'orders', element: <OrdersPage /> },
  { path: 'orders/import', element: <ImportPage /> },
  { path: 'orders/manual', element: <ManualIndentPage /> },
  { path: 'orders/quarantine', element: <QuarantinePage /> },
  { path: 'orders/mapping', element: <MappingGridPage /> },
  { path: 'orders/units', element: <MappingUnitsPage /> },
]
