import type { RouteObject } from 'react-router-dom'
import RemindersPage from './pages/RemindersPage'
import ContactsPage from './pages/ContactsPage'
import NotesPage from './pages/NotesPage'

export const crmRoutes: RouteObject[] = [
  { path: 'crm', element: <RemindersPage /> },
  { path: 'crm/contacts', element: <ContactsPage /> },
  { path: 'crm/notes', element: <NotesPage /> },
]
