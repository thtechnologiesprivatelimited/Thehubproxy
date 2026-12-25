import type { RouteObject } from 'react-router-dom'
import PurchasePage from './pages/PurchasePage'

export const purchaseRoutes: RouteObject[] = [
  { path: 'purchase', element: <PurchasePage /> },
]
