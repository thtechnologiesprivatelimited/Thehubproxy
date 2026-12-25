import type { RouteObject } from 'react-router-dom'
import ItemsPage from './pages/ItemsPage'
import ItemDetailPage from './pages/ItemDetailPage'

export const itemsRoutes: RouteObject[] = [
  { path: 'items', element: <ItemsPage /> },
  { path: 'items/:id', element: <ItemDetailPage /> },
]
