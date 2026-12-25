import { NavLink } from 'react-router-dom'

/** Section switcher shared by the settings pages. */
export function SettingsNav() {
  const cls = ({ isActive }: { isActive: boolean }) =>
    'subnav-link' + (isActive ? ' active' : '')
  return (
    <nav className="subnav" aria-label="Settings sections">
      <NavLink to="/settings" end className={cls}>
        Branding
      </NavLink>
      <NavLink to="/settings/config" className={cls}>
        Configuration
      </NavLink>
      <NavLink to="/settings/usage" className={cls}>
        Usage
      </NavLink>
    </nav>
  )
}
