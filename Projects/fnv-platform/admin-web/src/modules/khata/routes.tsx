import type { RouteObject } from 'react-router-dom'
import OutstandingPage from './pages/OutstandingPage'
import VendorsPage from './pages/VendorsPage'
import VendorKhataPage from './pages/VendorKhataPage'
import PayablesPage from './pages/PayablesPage'

export const khataRoutes: RouteObject[] = [
  { path: 'khata', element: <OutstandingPage /> },
  { path: 'khata/payables', element: <PayablesPage /> },
  { path: 'khata/vendors', element: <VendorsPage /> },
  { path: 'khata/vendors/:id', element: <VendorKhataPage /> },
]
