import { createBrowserRouter, RouterProvider } from 'react-router-dom'
import { AppShell } from './components/AppShell'
import { ProtectedRoute } from './components/ProtectedRoute'
import LoginPage from './pages/LoginPage'
import { modules } from './modules/registry'

// All module routes mount as children of the authenticated shell layout.
// The route tree is derived from the module registry — see modules/registry.ts.
const router = createBrowserRouter(
  [
    { path: '/login', element: <LoginPage /> },
    {
      path: '/',
      element: (
        <ProtectedRoute>
          <AppShell />
        </ProtectedRoute>
      ),
      children: modules.flatMap((m) => m.routes),
    },
  ],
  // Mount the router under Vite's build base so the SPA also works when it is
  // served from a sub-path (e.g. /adminnilgiri). BASE_URL is '/' in dev and in
  // a root-mounted build, so this is a no-op there.
  // The trailing slash is stripped so the app boots at the bare sub-path too
  // (/adminnilgiri as well as /adminnilgiri/) — with it, React Router matches
  // nothing on the slash-less URL and renders a blank page. Falls back to '/'
  // for a root-mounted build, where BASE_URL is just '/'.
  { basename: import.meta.env.BASE_URL.replace(/\/+$/, '') || '/' },
)

export default function App() {
  return <RouterProvider router={router} />
}
