import type { RouteObject } from 'react-router-dom'
import DispatchPage from './pages/DispatchPage'
import DriversPage from './pages/DriversPage'
import TripPage from './pages/TripPage'

export const dispatchRoutes: RouteObject[] = [
  { path: 'dispatch', element: <DispatchPage /> },
  { path: 'dispatch/drivers', element: <DriversPage /> },
  { path: 'dispatch/:id', element: <TripPage /> },
]
