import type { RouteObject } from 'react-router-dom'
import TransportReportPage from './pages/TransportReportPage'

// This module is surfaced under the "Dispatch" menu: the ordered-vs-dispatched
// report. Trips and drivers live under the "Transport" menu (dispatch module).
export const transportRoutes: RouteObject[] = [
  { path: 'transport', element: <TransportReportPage /> },
]
