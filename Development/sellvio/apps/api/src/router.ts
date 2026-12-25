import { router } from "./lib/trpc";
import { authRouter } from "./modules/auth/router";
import { storageRouter } from "./modules/storage/router";
import { captureRouter } from "./modules/capture/router";
import { analyticsRouter } from "./modules/analytics/router";
import { productsRouter } from "./modules/products/router";
import { ordersRouter } from "./modules/orders/router";
import { inventoryRouter } from "./modules/inventory/router";
import { channelsRouter } from "./modules/channels/router";
import { warehousesRouter } from "./modules/warehouses/router";
import { shippingRouter } from "./modules/shipping/router";
import { returnsRouter } from "./modules/returns/router";
import { paymentsRouter } from "./modules/payments/router";
import { invoicesRouter } from "./modules/invoices/router";
import { codRouter } from "./modules/cod/router";
import { billingRouter } from "./modules/billing/router";
import { bulkRouter } from "./modules/bulk/router";
import { csvRouter } from "./modules/csv/router";
import { adminRouter } from "./modules/admin/router";
import { teamRouter } from "./modules/team/router";
import { purchaseOrdersRouter } from "./modules/purchase-orders/router";
import { barcodesRouter } from "./modules/barcodes/router";
import { notificationsRouter } from "./modules/notifications/router";
import { auditRouter } from "./modules/audit/router";
import { syncRouter } from "./modules/sync/router";
import { featuresRouter } from "./modules/features/router";
import { tenantRouter } from "./modules/tenant/router";

export const appRouter = router({
  storage: storageRouter,
  capture: captureRouter,
  analytics: analyticsRouter,
  auth: authRouter,
  products: productsRouter,
  orders: ordersRouter,
  inventory: inventoryRouter,
  channels: channelsRouter,
  warehouses: warehousesRouter,
  shipping: shippingRouter,
  returns: returnsRouter,
  payments: paymentsRouter,
  invoices: invoicesRouter,
  cod: codRouter,
  billing: billingRouter,
  bulk: bulkRouter,
  csv: csvRouter,
  admin: adminRouter,
  team: teamRouter,
  purchaseOrders: purchaseOrdersRouter,
  barcodes: barcodesRouter,
  notifications: notificationsRouter,
  audit: auditRouter,
  sync: syncRouter,
  features: featuresRouter,
  tenant: tenantRouter,
});

export type AppRouter = typeof appRouter;
