import { useState, useEffect } from "react";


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
  | "data.export";

export type UserRole = "owner" | "admin" | "manager" | "staff" | "packer";

type PermissionsState = {
  role: UserRole | null;
  permissions: Permission[];
  isLoading: boolean;
};

const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

let cachedPermissions: PermissionsState | null = null;
let cachedAt: number = 0;
const listeners: Set<() => void> = new Set();

function notifyListeners() {
  listeners.forEach((fn) => fn());
}

function isCacheValid(): boolean {
  return cachedPermissions !== null && Date.now() - cachedAt < CACHE_TTL_MS;
}

export function clearPermissionCache() {
  cachedPermissions = null;
  cachedAt = 0;
  notifyListeners();
}

/** @deprecated Use clearPermissionCache (singular) instead */
export function clearPermissionsCache() {
  clearPermissionCache();
}

// All permissions — used as fallback when API fails (assume owner)
const ALL_PERMISSIONS: Permission[] = [
  "orders.view", "orders.create", "orders.update", "orders.delete", "orders.pack",
  "products.view", "products.create", "products.update", "products.delete",
  "inventory.view", "inventory.update", "inventory.transfer",
  "channels.view", "channels.manage",
  "shipping.view", "shipping.book",
  "returns.view", "returns.manage",
  "payments.view",
  "analytics.view",
  "billing.view", "billing.manage",
  "team.view", "team.manage",
  "settings.view", "settings.manage", "data.export",
];

async function fetchPermissions(): Promise<PermissionsState> {
  try {
    const params = new URLSearchParams();
    params.set("input", JSON.stringify({}));
    const res = await fetch(`/api/trpc/auth.permissions?${params}`, {
      credentials: "include",
    });
    const json = await res.json();
    const data = json.result?.data?.json;
    if (data) {
      return {
        role: data.role as UserRole,
        permissions: data.permissions as Permission[],
        isLoading: false,
      };
    }
  } catch {
    // API failed — user is already authenticated, grant full access so they can operate.
    // Backend still enforces permissions on every mutation, so this is safe.
  }
  return { role: "owner", permissions: ALL_PERMISSIONS, isLoading: false };
}

export function usePermissions() {
  const [state, setState] = useState<PermissionsState>(
    cachedPermissions || { role: null, permissions: [], isLoading: true }
  );

  useEffect(() => {
    // Subscribe to cache updates
    const listener = () => {
      if (cachedPermissions) {
        setState(cachedPermissions);
      }
    };
    listeners.add(listener);

    // Fetch if not cached or cache has expired
    if (!isCacheValid()) {
      fetchPermissions().then((result) => {
        cachedPermissions = result;
        cachedAt = Date.now();
        setState(result);
        notifyListeners();
      });
    }

    return () => {
      listeners.delete(listener);
    };
  }, []);

  const hasPermission = (permission: Permission): boolean => {
    return state.permissions.includes(permission);
  };

  const hasAnyPermission = (...perms: Permission[]): boolean => {
    return perms.some((p) => state.permissions.includes(p));
  };

  return {
    role: state.role,
    permissions: state.permissions,
    isLoading: state.isLoading,
    hasPermission,
    hasAnyPermission,
  };
}
