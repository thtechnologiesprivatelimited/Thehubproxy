import type { ModuleDef } from './types'
import { icons } from '../components/icons'
import { dashboardRoutes } from './dashboard/routes'
import { itemsRoutes } from './items/routes'
import { channelsRoutes } from './channels/routes'
import { ordersRoutes } from './orders/routes'
import { purchaseRoutes } from './purchase/routes'
import { stockRoutes } from './stock/routes'
import { pricingRoutes } from './pricing/routes'
import { gradingRoutes } from './grading/routes'
import { packingRoutes } from './packing/routes'
import { cutProcessRoutes } from './cutprocess/routes'
import { transportRoutes } from './transport/routes'
import { segregationRoutes } from './segregation/routes'
import { dispatchRoutes } from './dispatch/routes'
import { returnsRoutes } from './returns/routes'
import { khataRoutes } from './khata/routes'
import { invoicesRoutes } from './invoices/routes'
import { cratesRoutes } from './crates/routes'
import { crmRoutes } from './crm/routes'
import { reportsRoutes } from './reports/routes'
import { usersRoutes } from './users/routes'
import { settingsRoutes } from './settings/routes'

/**
 * THE module registry — the only place a module gets added.
 *
 * The shell derives everything from this list: sidebar order and labels,
 * route mounting, and permission gating (`requiredModule` is matched
 * against the user's backend module permissions; "none"/missing hides
 * the module).
 */
export const modules: ModuleDef[] = [
  { key: 'dashboard', title: 'Dashboard',        icon: icons['dashboard'], path: '/',          routes: dashboardRoutes, requiredModule: 'ANL' },
  // Its routes are mounted with the dashboard's (both live under '/'), so this
  // entry carries none of its own — it exists to put the day's timings in the
  // sidebar, where somebody asking "are we behind?" will look.
  { key: 'today',     title: "Today's progress", icon: icons['dashboard'], path: '/today',     routes: [],              requiredModule: 'ANL' },
  { key: 'items',     title: 'Items',            icon: icons['items'],     path: '/items',     routes: itemsRoutes,     requiredModule: 'ITM' },
  { key: 'pricing',   title: 'Pricing',          icon: icons['pricing'],   path: '/pricing',   routes: pricingRoutes,   requiredModule: 'ITM' },
  { key: 'channels',  title: 'Channels',         icon: icons['channels'],  path: '/channels',  routes: channelsRoutes,  requiredModule: 'CHN' },
  { key: 'orders',    title: 'Orders & imports', icon: icons['orders'],    path: '/orders',    routes: ordersRoutes,    requiredModule: 'IND' },
  { key: 'purchase',  title: 'Purchase list',    icon: icons['purchase'],  path: '/purchase',  routes: purchaseRoutes,  requiredModule: 'PUR' },
  { key: 'stock',     title: 'Stock',            icon: icons['stock'],     path: '/stock',     routes: stockRoutes,     requiredModule: 'STK' },
  { key: 'grading',   title: 'Grading',          icon: icons['grading'],   path: '/grading',   routes: gradingRoutes,   requiredModule: 'GRD' },
  { key: 'packing',   title: 'Packing board',    icon: icons['packing'],   path: '/packing',   routes: packingRoutes,   requiredModule: 'PCK' },
  { key: 'cutprocess', title: 'Cut & Process',   icon: icons['items'],     path: '/cut-process', routes: cutProcessRoutes, requiredModule: 'ITM' },
  { key: 'segregation', title: 'Segregation',    icon: icons['segregation'], path: '/segregation', routes: segregationRoutes, requiredModule: 'SEG' },
  // Transport = the trips + drivers management (dispatchRoutes, /dispatch/*).
  // Dispatch  = the ordered-vs-dispatched report (transportRoutes, /transport).
  { key: 'dispatch',  title: 'Transport',        icon: icons['dispatch'],  path: '/dispatch',  routes: dispatchRoutes,  requiredModule: 'DSP' },
  { key: 'transport', title: 'Dispatch',         icon: icons['dispatch'],  path: '/transport', routes: transportRoutes, requiredModule: 'DSP' },
  { key: 'returns',   title: 'Returns & loss',   icon: icons['returns'],   path: '/returns',   routes: returnsRoutes,   requiredModule: 'RTV' },
  { key: 'khata',     title: 'Vendor khata',     icon: icons['khata'],     path: '/khata',     routes: khataRoutes,     requiredModule: 'VND' },
  { key: 'invoices',  title: 'Invoices',         icon: icons['invoices'],  path: '/invoices',  routes: invoicesRoutes,  requiredModule: 'INV' },
  { key: 'crates',    title: 'Crates & boxes',   icon: icons['crates'],    path: '/crates',    routes: cratesRoutes,    requiredModule: 'CRT' },
  { key: 'crm',       title: 'CRM',              icon: icons['crm'],       path: '/crm',       routes: crmRoutes,       requiredModule: 'CRM' },
  { key: 'reports',   title: 'Reports',          icon: icons['reports'],   path: '/reports',   routes: reportsRoutes,   requiredModule: 'ANL' },
  { key: 'users',     title: 'Users & roles',    icon: icons['users'],     path: '/users',     routes: usersRoutes,     requiredModule: 'USR' },
  { key: 'settings',  title: 'Settings',         icon: icons['settings'],  path: '/settings',  routes: settingsRoutes,  requiredModule: 'TEN' },
]
