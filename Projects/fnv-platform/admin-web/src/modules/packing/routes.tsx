import type { RouteObject } from 'react-router-dom'
import PackingPage from './pages/PackingPage'

export const packingRoutes: RouteObject[] = [
  { path: 'packing', element: <PackingPage /> },
]
