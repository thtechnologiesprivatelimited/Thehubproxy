import { NavLink } from 'react-router-dom'

/** Section switcher shared by all khata pages. */
export function KhataNav() {
  const cls = ({ isActive }: { isActive: boolean }) =>
    'subnav-link' + (isActive ? ' active' : '')
  return (
    <nav className="subnav" aria-label="Khata sections">
      <NavLink to="/khata" end className={cls}>
        Outstanding
      </NavLink>
      <NavLink to="/khata/payables" className={cls}>
        To pay
      </NavLink>
      <NavLink to="/khata/vendors" className={cls}>
        Vendors
      </NavLink>
    </nav>
  )
}
