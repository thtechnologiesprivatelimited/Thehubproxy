import type { RouteObject } from 'react-router-dom'
import CratesPage from './pages/CratesPage'

export const cratesRoutes: RouteObject[] = [
  { path: 'crates', element: <CratesPage /> },
]
