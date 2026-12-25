import { NavLink } from 'react-router-dom'

/** Section switcher shared by all CRM pages. */
export function CrmNav() {
  const cls = ({ isActive }: { isActive: boolean }) =>
    'subnav-link' + (isActive ? ' active' : '')
  return (
    <nav className="subnav" aria-label="CRM sections">
      <NavLink to="/crm" end className={cls}>
        Reminders
      </NavLink>
      <NavLink to="/crm/contacts" className={cls}>
        Contacts
      </NavLink>
      <NavLink to="/crm/notes" className={cls}>
        Notes
      </NavLink>
    </nav>
  )
}
