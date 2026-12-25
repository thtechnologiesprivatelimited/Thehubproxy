import { NavLink } from 'react-router-dom'

/** Section switcher shared by all users & roles pages. */
export function UsersNav() {
  const cls = ({ isActive }: { isActive: boolean }) =>
    'subnav-link' + (isActive ? ' active' : '')
  return (
    <nav className="subnav" aria-label="Users sections">
      <NavLink to="/users" end className={cls}>
        Employees
      </NavLink>
      <NavLink to="/users/roles" className={cls}>
        Roles
      </NavLink>
      <NavLink to="/users/audit-log" className={cls}>
        Audit log
      </NavLink>
    </nav>
  )
}
