import { NavLink } from 'react-router-dom'

/** Section switcher shared by all dispatch pages. */
export function DispatchNav() {
  const cls = ({ isActive }: { isActive: boolean }) =>
    'subnav-link' + (isActive ? ' active' : '')
  return (
    <nav className="subnav" aria-label="Dispatch sections">
      <NavLink to="/dispatch" end className={cls}>
        Trips
      </NavLink>
      <NavLink to="/dispatch/drivers" className={cls}>
        Drivers
      </NavLink>
    </nav>
  )
}
