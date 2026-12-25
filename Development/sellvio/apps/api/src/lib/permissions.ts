export type Permission =
  | "orders.view"
  | "orders.create"
  | "orders.update"
  | "orders.delete"
  | "orders.pack"
  | "products.view"
  | "products.create"
  | "products.update"
  | "products.delete"
  | "inventory.view"
  | "inventory.update"
  | "inventory.transfer"
  | "channels.view"
  | "channels.manage"
  | "shipping.view"
  | "shipping.book"
  | "returns.view"
  | "returns.manage"
  | "payments.view"
  | "analytics.view"
  | "billing.view"
  | "billing.manage"
  | "team.view"
  | "team.manage"
  | "settings.view"
  | "settings.manage"
  /** Bulk extraction of buyer data — a different act from viewing one order. */
  | "data.export";

export type UserRole = "owner" | "admin" | "manager" | "staff" | "packer";

const ALL_PERMISSIONS: Permission[] = [
  "orders.view",
  "orders.create",
  "orders.update",
  "orders.delete",
  "products.view",
  "products.create",
  "products.update",
  "products.delete",
  "inventory.view",
  "inventory.update",
  "inventory.transfer",
  "channels.view",
  "channels.manage",
  "shipping.view",
  "shipping.book",
  "returns.view",
  "returns.manage",
  "payments.view",
  "analytics.view",
  "billing.view",
  "billing.manage",
  "team.view",
  "team.manage",
  "settings.view",
  "settings.manage",
  "data.export",
];

const ROLE_PERMISSIONS: Record<UserRole, Permission[]> = {
  owner: [...ALL_PERMISSIONS],

  admin: [
    "orders.view",
    "orders.create",
    "orders.update",
    "orders.delete",
    "products.view",
    "products.create",
    "products.update",
    "products.delete",
    "inventory.view",
    "inventory.update",
    "inventory.transfer",
    "channels.view",
    "channels.manage",
    "shipping.view",
    "shipping.book",
    "returns.view",
    "returns.manage",
    "payments.view",
    "analytics.view",
    "team.view",
    "team.manage",
    "settings.view",
    "settings.manage",
    "data.export"
  ],

  manager: [
    "orders.view",
    "orders.create",
    "orders.update",
    "products.view",
    "products.create",
    "products.update",
    "inventory.view",
    "inventory.update",
    "inventory.transfer",
    "channels.view",
    "shipping.view",
    "shipping.book",
    "returns.view",
    "returns.manage",
    "analytics.view",
    "settings.view",
  ],

  /**
   * Warehouse staff who pack parcels and record packing videos.
   *
   * Deliberately the narrowest role there is: orders and nothing else. A
   * packer needs to know what goes in the box, not who it is going to, what it
   * cost, or anything about the seller's business. The order payload is
   * stripped of buyer identity server-side to match — see the orders router.
   */
  packer: ["orders.view", "orders.pack"],
  staff: [
    "orders.view",
    "orders.create",
    "orders.update",
    "orders.pack",
    "products.view",
    "inventory.view",
    "inventory.update",
    "shipping.view",
    "returns.view",
  ],
};

export function hasPermission(
  role: UserRole,
  permission: Permission
): boolean {
  return ROLE_PERMISSIONS[role]?.includes(permission) ?? false;
}

export function getPermissions(role: UserRole): Permission[] {
  return ROLE_PERMISSIONS[role] || [];
}
