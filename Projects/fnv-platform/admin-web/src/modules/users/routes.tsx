import type { RouteObject } from 'react-router-dom'
import EmployeesPage from './pages/EmployeesPage'
import RolesPage from './pages/RolesPage'
import AuditLogPage from './pages/AuditLogPage'

export const usersRoutes: RouteObject[] = [
  { path: 'users', element: <EmployeesPage /> },
  { path: 'users/roles', element: <RolesPage /> },
  { path: 'users/audit-log', element: <AuditLogPage /> },
]
