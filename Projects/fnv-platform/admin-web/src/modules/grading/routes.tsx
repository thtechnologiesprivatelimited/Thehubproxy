import type { RouteObject } from 'react-router-dom'
import GradingPage from './pages/GradingPage'

export const gradingRoutes: RouteObject[] = [
  { path: 'grading', element: <GradingPage /> },
]
