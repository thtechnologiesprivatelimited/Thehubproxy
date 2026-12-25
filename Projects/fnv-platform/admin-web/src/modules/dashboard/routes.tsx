import type { RouteObject } from 'react-router-dom'
import DashboardPage from './pages/DashboardPage'
import TodayProgressPage from './pages/TodayProgressPage'

export const dashboardRoutes: RouteObject[] = [
  { index: true, element: <DashboardPage /> },
  { path: 'today', element: <TodayProgressPage /> },
]
