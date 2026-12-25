import type { RouteObject } from 'react-router-dom'
import BrandingPage from './pages/BrandingPage'
import ConfigPage from './pages/ConfigPage'
import UsagePage from './pages/UsagePage'

export const settingsRoutes: RouteObject[] = [
  { path: 'settings', element: <BrandingPage /> },
  { path: 'settings/config', element: <ConfigPage /> },
  { path: 'settings/usage', element: <UsagePage /> },
]
