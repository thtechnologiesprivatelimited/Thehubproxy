import { NavLink } from 'react-router-dom'

/** Section switcher shared by all orders pages. */
export function OrdersNav() {
  const cls = ({ isActive }: { isActive: boolean }) =>
    'subnav-link' + (isActive ? ' active' : '')
  return (
    <nav className="subnav" aria-label="Orders sections">
      <NavLink to="/orders" end className={cls}>
        Today&rsquo;s orders
      </NavLink>
      <NavLink to="/orders/import" className={cls}>
        Import file
      </NavLink>
      <NavLink to="/orders/mapping" className={cls}>
        Item mapping
      </NavLink>
      <NavLink to="/orders/quarantine" className={cls}>
        Quarantine
      </NavLink>
      <NavLink to="/orders/units" className={cls}>
        Buying units
      </NavLink>
    </nav>
  )
}
