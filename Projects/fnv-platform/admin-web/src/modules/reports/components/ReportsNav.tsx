import { NavLink } from 'react-router-dom'

/** Section switcher shared by all reports pages. */
export function ReportsNav() {
  const cls = ({ isActive }: { isActive: boolean }) =>
    'subnav-link' + (isActive ? ' active' : '')
  return (
    <nav className="subnav" aria-label="Reports sections">
      <NavLink to="/reports" end className={cls}>
        Wastage
      </NavLink>
      <NavLink to="/reports/sales" className={cls}>
        Sales
      </NavLink>
      <NavLink to="/reports/top-items" className={cls}>
        Top items
      </NavLink>
      <NavLink to="/reports/fill-rate" className={cls}>
        Fill rate
      </NavLink>
      <NavLink to="/reports/reconcile" className={cls}>
        Reconcile
      </NavLink>
      <NavLink to="/reports/fulfilment" className={cls}>
        Day fulfilment
      </NavLink>
      <NavLink to="/reports/gate" className={cls}>
        Goods-in gate
      </NavLink>
      <NavLink to="/reports/goods-in-tickets" className={cls}>
        Goods-in problems
      </NavLink>
      <NavLink to="/reports/loss" className={cls}>
        Loss
      </NavLink>
      <NavLink to="/reports/count-variance" className={cls}>
        Count variance
      </NavLink>
      <NavLink to="/reports/stock-valuation" className={cls}>
        Stock value
      </NavLink>
    </nav>
  )
}
