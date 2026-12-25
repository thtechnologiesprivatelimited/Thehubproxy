"use client";

import { useState, useEffect, useCallback } from "react";
import { apiCall } from "@/lib/api";
import {
  User,
  Users,
  Building2,
  Warehouse,
  Plus,
  Pencil,
  X,
  Loader2,
  MapPin,
  Phone,
  CheckCircle2,
  Mail,
  Shield,
  Trash2,
  UserPlus,
  HardDrive,
} from "lucide-react";
import { useSession } from "@/lib/auth-client";
import { usePermissions } from "@/lib/permissions";
import { showToast } from "@/lib/toast";
import { StorageConnections } from "@/components/storage-connections";

type Tab = "profile" | "business" | "warehouses" | "team" | "storage";

type BusinessForm = {
  businessName: string;
  gstNumber: string;
  pan: string;
  phone: string;
  address: string;
  city: string;
  state: string;
  pincode: string;
};

type WarehouseItem = {
  id: string;
  name: string;
  address: string | null;
  city: string | null;
  state: string | null;
  pincode: string;
  contactName: string | null;
  contactPhone: string | null;
  isDefault: boolean;
};

type WarehouseForm = {
  name: string;
  address: string;
  city: string;
  state: string;
  pincode: string;
  contactName: string;
  contactPhone: string;
  isDefault: boolean;
};

const defaultWarehouseForm: WarehouseForm = {
  name: "",
  address: "",
  city: "",
  state: "",
  pincode: "",
  contactName: "",
  contactPhone: "",
  isDefault: false,
};

type TeamMember = {
  id: string;
  name: string;
  email: string;
  role: "owner" | "admin" | "manager" | "staff" | "packer";
  joinedAt: string;
};

type PendingInvite = {
  id: string;
  email: string;
  role: "admin" | "manager" | "staff" | "packer";
  invitedAt: string;
};

const defaultBusinessForm: BusinessForm = {
  businessName: "",
  gstNumber: "",
  pan: "",
  phone: "",
  address: "",
  city: "",
  state: "",
  pincode: "",
};

const indianStates = [
  "Andhra Pradesh", "Arunachal Pradesh", "Assam", "Bihar", "Chhattisgarh",
  "Goa", "Gujarat", "Haryana", "Himachal Pradesh", "Jharkhand", "Karnataka",
  "Kerala", "Madhya Pradesh", "Maharashtra", "Manipur", "Meghalaya", "Mizoram",
  "Nagaland", "Odisha", "Punjab", "Rajasthan", "Sikkim", "Tamil Nadu",
  "Telangana", "Tripura", "Uttar Pradesh", "Uttarakhand", "West Bengal",
  "Delhi", "Jammu & Kashmir", "Ladakh", "Chandigarh", "Puducherry",
];

export default function SettingsPage() {
  const { data: session } = useSession();
  const { hasPermission } = usePermissions();
  const canManageSettings = hasPermission("settings.manage");
  const canViewTeam = hasPermission("team.view");
  const canManageTeam = hasPermission("team.manage");
  const [activeTab, setActiveTab] = useState<Tab>("profile");

  // Business state
  const [businessForm, setBusinessForm] = useState<BusinessForm>(defaultBusinessForm);
  const [businessLoading, setBusinessLoading] = useState(true);
  const [businessSaving, setBusinessSaving] = useState(false);
  const [businessSuccess, setBusinessSuccess] = useState(false);
  const [businessError, setBusinessError] = useState("");

  // Warehouses state
  const [warehouses, setWarehouses] = useState<WarehouseItem[]>([]);
  const [warehousesLoading, setWarehousesLoading] = useState(true);
  const [showWarehouseModal, setShowWarehouseModal] = useState(false);
  const [editingWarehouseId, setEditingWarehouseId] = useState<string | null>(null);
  const [warehouseForm, setWarehouseForm] = useState<WarehouseForm>(defaultWarehouseForm);
  const [warehouseSaving, setWarehouseSaving] = useState(false);
  const [warehouseError, setWarehouseError] = useState("");

  // Team state
  const [teamMembers, setTeamMembers] = useState<TeamMember[]>([]);
  const [teamLoading, setTeamLoading] = useState(true);
  const [pendingInvites, setPendingInvites] = useState<PendingInvite[]>([]);
  const [invitesLoading, setInvitesLoading] = useState(true);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<"admin" | "manager" | "staff" | "packer">("staff");
  const [inviteSending, setInviteSending] = useState(false);
  const [inviteError, setInviteError] = useState("");
  const [inviteSuccess, setInviteSuccess] = useState(false);
  const [teamError, setTeamError] = useState("");

  const allTabs: { key: Tab; label: string; icon: typeof User }[] = [
    { key: "profile", label: "Profile", icon: User },
    { key: "business", label: "Business", icon: Building2 },
    { key: "warehouses", label: "Warehouses", icon: Warehouse },
    { key: "team", label: "Team", icon: Users },
    { key: "storage", label: "Storage", icon: HardDrive },
  ];

  const tabs = allTabs.filter((tab) => {
    if (tab.key === "storage") return canManageSettings;
    if (tab.key === "team") return canViewTeam;
    if (tab.key === "business" || tab.key === "warehouses") return canManageSettings || hasPermission("settings.view");
    return true;
  });

  // Fetch business info
  const fetchBusiness = useCallback(async () => {
    setBusinessLoading(true);
    try {
      const params = new URLSearchParams();
      params.set("input", JSON.stringify({}));
      const data = await apiCall(`tenant.get?${params}`);
      if (data?.json) {
        setBusinessForm({
          businessName: data.json.businessName || "",
          gstNumber: data.json.gstNumber || "",
          pan: data.json.pan || "",
          phone: data.json.phone || "",
          address: data.json.address || "",
          city: data.json.city || "",
          state: data.json.state || "",
          pincode: data.json.pincode || "",
        });
      }
    } catch {
      showToast("Failed to load business details", "error");
    }
    setBusinessLoading(false);
  }, []);

  // Fetch warehouses
  const fetchWarehouses = useCallback(async () => {
    setWarehousesLoading(true);
    try {
      const params = new URLSearchParams();
      params.set("input", JSON.stringify({}));
      const data = await apiCall(`warehouses.list?${params}`);
      if (data?.json) {
        setWarehouses(Array.isArray(data.json) ? data.json : data.json.data || []);
      }
    } catch {
      showToast("Failed to load warehouses", "error");
      setWarehouses([]);
    }
    setWarehousesLoading(false);
  }, []);

  // Fetch team members
  const fetchTeam = useCallback(async () => {
    setTeamLoading(true);
    setTeamError("");
    try {
      const params = new URLSearchParams();
      params.set("input", JSON.stringify({}));
      const data = await apiCall(`team.list?${params}`);
      if (data?.json) {
        setTeamMembers(Array.isArray(data.json) ? data.json : data.json.data || []);
      }
    } catch {
      showToast("Failed to load team members", "error");
      setTeamError("Failed to load team members.");
      setTeamMembers([]);
    }
    setTeamLoading(false);
  }, []);

  // Fetch pending invites
  const fetchPendingInvites = useCallback(async () => {
    setInvitesLoading(true);
    try {
      const params = new URLSearchParams();
      params.set("input", JSON.stringify({}));
      const data = await apiCall(`team.pendingInvites?${params}`);
      if (data?.json) {
        setPendingInvites(Array.isArray(data.json) ? data.json : data.json.data || []);
      }
    } catch {
      showToast("Failed to load pending invites", "error");
      setPendingInvites([]);
    }
    setInvitesLoading(false);
  }, []);

  useEffect(() => {
    if (activeTab === "business") fetchBusiness();
    if (activeTab === "warehouses") fetchWarehouses();
    if (activeTab === "team") {
      fetchTeam();
      fetchPendingInvites();
    }
  }, [activeTab, fetchBusiness, fetchWarehouses, fetchTeam, fetchPendingInvites]);

  // Business save
  const handleBusinessSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusinessSaving(true);
    setBusinessError("");
    setBusinessSuccess(false);

    try {
      await apiCall("tenant.update", {
        method: "POST",
        body: JSON.stringify({
          json: {
            businessName: businessForm.businessName || undefined,
            gstNumber: businessForm.gstNumber || undefined,
            pan: businessForm.pan || undefined,
            phone: businessForm.phone || undefined,
            address: businessForm.address || undefined,
            city: businessForm.city || undefined,
            state: businessForm.state || undefined,
            pincode: businessForm.pincode || undefined,
          },
        }),
      });
      setBusinessSuccess(true);
      setTimeout(() => setBusinessSuccess(false), 3000);
    } catch {
      showToast("Failed to save business details", "error");
      setBusinessError("Failed to save business details. Please try again.");
    }
    setBusinessSaving(false);
  };

  // Warehouse modal actions
  const openCreateWarehouse = () => {
    setWarehouseForm(defaultWarehouseForm);
    setEditingWarehouseId(null);
    setWarehouseError("");
    setShowWarehouseModal(true);
  };

  const openEditWarehouse = (wh: WarehouseItem) => {
    setWarehouseForm({
      name: wh.name,
      address: wh.address || "",
      city: wh.city || "",
      state: wh.state || "",
      pincode: wh.pincode,
      contactName: wh.contactName || "",
      contactPhone: wh.contactPhone || "",
      isDefault: wh.isDefault,
    });
    setEditingWarehouseId(wh.id);
    setWarehouseError("");
    setShowWarehouseModal(true);
  };

  const handleWarehouseSave = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!/^\d{6}$/.test(warehouseForm.pincode)) {
      setWarehouseError("Pincode must be exactly 6 digits.");
      return;
    }

    setWarehouseSaving(true);
    setWarehouseError("");

    try {
      const payload = {
        name: warehouseForm.name,
        address: warehouseForm.address || undefined,
        city: warehouseForm.city || undefined,
        state: warehouseForm.state || undefined,
        pincode: warehouseForm.pincode,
        contactName: warehouseForm.contactName || undefined,
        contactPhone: warehouseForm.contactPhone || undefined,
        isDefault: warehouseForm.isDefault,
      };

      if (editingWarehouseId) {
        await apiCall("warehouses.update", {
          method: "POST",
          body: JSON.stringify({ id: editingWarehouseId, ...payload }),
        });
      } else {
        await apiCall("warehouses.create", {
          method: "POST",
          body: JSON.stringify(payload),
        });
      }

      setShowWarehouseModal(false);
      fetchWarehouses();
    } catch {
      showToast("Failed to save warehouse", "error");
      setWarehouseError("Failed to save warehouse. Please try again.");
    }
    setWarehouseSaving(false);
  };

  // Team actions
  const handleInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    setInviteSending(true);
    setInviteError("");
    setInviteSuccess(false);
    try {
      await apiCall("team.invite", {
        method: "POST",
        body: JSON.stringify({ email: inviteEmail, role: inviteRole }),
      });
      setInviteSuccess(true);
      setInviteEmail("");
      setInviteRole("staff");
      fetchPendingInvites();
      setTimeout(() => setInviteSuccess(false), 3000);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Failed to send invite.";
      setInviteError(message.includes("limit") ? "Plan limit reached. Upgrade to invite more members." : message);
    }
    setInviteSending(false);
  };

  const handleRemoveMember = async (memberId: string) => {
    try {
      await apiCall("team.removeMember", {
        method: "POST",
        body: JSON.stringify({ memberId }),
      });
      fetchTeam();
    } catch {
      showToast("Failed to remove team member", "error");
      setTeamError("Failed to remove member.");
    }
  };

  const handleChangeRole = async (memberId: string, newRole: string) => {
    try {
      await apiCall("team.updateRole", {
        method: "POST",
        body: JSON.stringify({ userId: memberId, role: newRole }),
      });
      fetchTeam();
    } catch {
      showToast("Failed to change role", "error");
      setTeamError("Failed to change role.");
    }
  };

  const handleCancelInvite = async (inviteId: string) => {
    try {
      await apiCall("team.cancelInvite", {
        method: "POST",
        body: JSON.stringify({ inviteId }),
      });
      fetchPendingInvites();
    } catch {
      showToast("Failed to cancel invite", "error");
    }
  };

  const roleBadgeClasses: Record<string, string> = {
    owner: "bg-indigo-50 text-indigo-700",
    admin: "bg-blue-50 text-blue-700",
    manager: "bg-purple-50 text-purple-700",
    staff: "bg-muted text-muted-foreground",
  };

  const userRole = session?.user ? "Owner" : "—";

  return (
    <div className="space-y-6">
      {/* Header */}
      <div>
        <h1 className="text-xl font-semibold text-foreground">Settings</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Manage your account, business details, and warehouses.
        </p>
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-2">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.key;
          return (
            <button
              key={tab.key}
              onClick={() => setActiveTab(tab.key)}
              className={`flex h-9 items-center gap-2 rounded-lg px-4 text-sm font-medium transition-colors ${
                isActive
                  ? "bg-primary text-primary-foreground"
                  : "border border-border bg-card text-muted-foreground hover:bg-muted"
              }`}
            >
              <Icon className="h-4 w-4" />
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Profile Tab */}
      {activeTab === "profile" && (
        <div className="rounded-xl border border-border bg-card p-6 shadow-[0_1px_1px_rgba(0,0,0,0.04),0_2px_2px_rgba(0,0,0,0.02)]">
          <h2 className="text-base font-semibold text-foreground">Your Profile</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            Your account information. Contact support to make changes.
          </p>

          <div className="mt-6 space-y-5">
            {/* Avatar + Name */}
            <div className="flex items-center gap-4">
              <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
                <User className="h-6 w-6" />
              </div>
              <div>
                <p className="text-sm font-medium text-foreground">
                  {session?.user?.name || "—"}
                </p>
                <p className="text-xs text-muted-foreground">
                  {session?.user?.email || "—"}
                </p>
              </div>
            </div>

            <div className="h-px bg-border" />

            {/* Info Grid */}
            <div className="grid gap-6 sm:grid-cols-2">
              <div>
                <p className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                  Full Name
                </p>
                <p className="mt-1 text-sm text-foreground">
                  {session?.user?.name || "—"}
                </p>
              </div>
              <div>
                <p className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                  Email Address
                </p>
                <p className="mt-1 text-sm text-foreground">
                  {session?.user?.email || "—"}
                </p>
              </div>
              <div>
                <p className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                  Role
                </p>
                <span className="mt-1 inline-flex rounded-full bg-primary/10 px-2.5 py-0.5 text-[10px] font-medium text-primary">
                  {userRole}
                </span>
              </div>
              <div>
                <p className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                  Account ID
                </p>
                <p className="mt-1 font-mono text-xs text-muted-foreground">
                  {session?.user?.id ? session.user.id.slice(0, 12) + "..." : "—"}
                </p>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Storage Tab */}
      {activeTab === "storage" && <StorageConnections />}

      {/* Business Tab */}
      {activeTab === "business" && (
        <div className="rounded-xl border border-border bg-card p-6 shadow-[0_1px_1px_rgba(0,0,0,0.04),0_2px_2px_rgba(0,0,0,0.02)]">
          <h2 className="text-base font-semibold text-foreground">Business Details</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            Your business information for invoices and compliance.
          </p>

          {businessLoading ? (
            <div className="flex items-center justify-center py-16">
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
            </div>
          ) : (
            <form onSubmit={handleBusinessSave} className="mt-6">
              <div className="space-y-4">
                {/* Business Name */}
                <div>
                  <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                    Business Name
                  </label>
                  <input
                    type="text"
                    value={businessForm.businessName}
                    onChange={(e) =>
                      setBusinessForm({ ...businessForm, businessName: e.target.value })
                    }
                    className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                    placeholder="e.g. Acme Traders Pvt. Ltd."
                  />
                </div>

                {/* GST + PAN */}
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      GST Number
                    </label>
                    <input
                      type="text"
                      value={businessForm.gstNumber}
                      onChange={(e) =>
                        setBusinessForm({ ...businessForm, gstNumber: e.target.value.toUpperCase() })
                      }
                      className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm uppercase outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                      placeholder="22AAAAA0000A1Z5"
                      maxLength={15}
                    />
                  </div>
                  <div>
                    <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      PAN
                    </label>
                    <input
                      type="text"
                      value={businessForm.pan}
                      onChange={(e) =>
                        setBusinessForm({ ...businessForm, pan: e.target.value.toUpperCase() })
                      }
                      className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm uppercase outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                      placeholder="AAAAA0000A"
                      maxLength={10}
                    />
                  </div>
                </div>

                {/* Phone */}
                <div className="max-w-xs">
                  <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                    Phone
                  </label>
                  <input
                    type="tel"
                    value={businessForm.phone}
                    onChange={(e) =>
                      setBusinessForm({ ...businessForm, phone: e.target.value })
                    }
                    className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm tabular-nums outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                    placeholder="+91 98765 43210"
                  />
                </div>

                <div className="h-px bg-border" />

                {/* Address */}
                <div>
                  <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                    Address
                  </label>
                  <input
                    type="text"
                    value={businessForm.address}
                    onChange={(e) =>
                      setBusinessForm({ ...businessForm, address: e.target.value })
                    }
                    className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                    placeholder="Street address, building, floor"
                  />
                </div>

                {/* City + State + Pincode */}
                <div className="grid gap-4 sm:grid-cols-3">
                  <div>
                    <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      City
                    </label>
                    <input
                      type="text"
                      value={businessForm.city}
                      onChange={(e) =>
                        setBusinessForm({ ...businessForm, city: e.target.value })
                      }
                      className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                      placeholder="e.g. Mumbai"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      State
                    </label>
                    <select
                      value={businessForm.state}
                      onChange={(e) =>
                        setBusinessForm({ ...businessForm, state: e.target.value })
                      }
                      className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                    >
                      <option value="">Select state</option>
                      {indianStates.map((s) => (
                        <option key={s} value={s}>
                          {s}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Pincode
                    </label>
                    <input
                      type="text"
                      value={businessForm.pincode}
                      onChange={(e) =>
                        setBusinessForm({ ...businessForm, pincode: e.target.value.replace(/\D/g, "").slice(0, 6) })
                      }
                      className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm tabular-nums outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                      placeholder="400001"
                      maxLength={6}
                    />
                  </div>
                </div>

                {businessError && (
                  <p className="text-xs text-destructive">{businessError}</p>
                )}

                {businessSuccess && (
                  <div className="flex items-center gap-2 text-xs text-emerald-600">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Business details saved successfully.
                  </div>
                )}
              </div>

              <div className="mt-6 flex items-center justify-end">
                <button
                  type="submit"
                  disabled={businessSaving}
                  className="flex h-10 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
                >
                  {businessSaving && <Loader2 className="h-4 w-4 animate-spin" />}
                  Save Changes
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {/* Warehouses Tab */}
      {activeTab === "warehouses" && (
        <div className="space-y-4">
          {/* Add button */}
          <div className="flex items-center justify-end">
            <button
              onClick={openCreateWarehouse}
              className="flex h-10 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
            >
              <Plus className="h-4 w-4" />
              Add Warehouse
            </button>
          </div>

          {/* Warehouse list */}
          {warehousesLoading ? (
            <div className="flex items-center justify-center rounded-xl border border-border bg-card py-16 shadow-[0_1px_1px_rgba(0,0,0,0.04),0_2px_2px_rgba(0,0,0,0.02)]">
              <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
            </div>
          ) : warehouses.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-xl border border-border bg-card py-16 text-center shadow-[0_1px_1px_rgba(0,0,0,0.04),0_2px_2px_rgba(0,0,0,0.02)]">
              <div className="flex h-12 w-12 items-center justify-center rounded-full bg-muted">
                <Warehouse className="h-5 w-5 text-muted-foreground" />
              </div>
              <p className="mt-4 text-sm font-medium text-foreground">No warehouses yet</p>
              <p className="mt-1 text-xs text-muted-foreground">
                Add your first warehouse to manage inventory locations.
              </p>
              <button
                onClick={openCreateWarehouse}
                className="mt-4 flex h-9 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Warehouse
              </button>
            </div>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {warehouses.map((wh) => (
                <div
                  key={wh.id}
                  className="group relative rounded-xl border border-border bg-card p-5 shadow-[0_1px_1px_rgba(0,0,0,0.04),0_2px_2px_rgba(0,0,0,0.02)] transition-colors hover:border-primary/20"
                >
                  {/* Edit button */}
                  <button
                    onClick={() => openEditWarehouse(wh)}
                    className="absolute right-4 top-4 flex h-8 w-8 items-center justify-center rounded-md opacity-0 transition-opacity group-hover:opacity-100 hover:bg-muted"
                  >
                    <Pencil className="h-3.5 w-3.5 text-muted-foreground" />
                  </button>

                  {/* Name + default badge */}
                  <div className="flex items-center gap-2">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-muted">
                      <Warehouse className="h-4 w-4 text-muted-foreground" />
                    </div>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-foreground">
                        {wh.name}
                      </p>
                      {wh.isDefault && (
                        <span className="inline-flex rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-medium text-emerald-700">
                          Default
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Address */}
                  <div className="mt-4 space-y-2">
                    {(wh.address || wh.city || wh.state) && (
                      <div className="flex items-start gap-2">
                        <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                        <p className="text-xs text-muted-foreground leading-relaxed">
                          {[wh.address, wh.city, wh.state].filter(Boolean).join(", ")}
                        </p>
                      </div>
                    )}

                    <div className="flex items-center gap-2">
                      <span className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                        Pincode
                      </span>
                      <span className="font-mono text-xs tabular-nums text-foreground">
                        {wh.pincode}
                      </span>
                    </div>

                    {wh.contactPhone && (
                      <div className="flex items-center gap-2">
                        <Phone className="h-3.5 w-3.5 text-muted-foreground" />
                        <p className="text-xs text-muted-foreground tabular-nums">
                          {wh.contactName ? `${wh.contactName} — ` : ""}
                          {wh.contactPhone}
                        </p>
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Team Tab */}
      {activeTab === "team" && (
        <div className="space-y-6">
          {/* Team Members */}
          <div className="rounded-xl border border-border bg-card p-6 shadow-[0_1px_1px_rgba(0,0,0,0.04),0_2px_2px_rgba(0,0,0,0.02)]">
            <div className="flex items-center gap-2">
              <Shield className="h-4 w-4 text-muted-foreground" />
              <h2 className="text-base font-semibold text-foreground">Team Members</h2>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              Manage who has access to your account and their roles.
            </p>

            {teamError && (
              <p className="mt-4 text-xs text-destructive">{teamError}</p>
            )}

            {teamLoading ? (
              <div className="flex items-center justify-center py-16">
                <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
              </div>
            ) : teamMembers.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-16 text-center">
                <div className="flex h-12 w-12 items-center justify-center rounded-full bg-muted">
                  <Users className="h-5 w-5 text-muted-foreground" />
                </div>
                <p className="mt-4 text-sm font-medium text-foreground">No team members yet</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  Invite your first team member below.
                </p>
              </div>
            ) : (
              <div className="mt-6 overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-border text-left">
                      <th className="pb-3 pr-4 text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">Name</th>
                      <th className="pb-3 pr-4 text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">Email</th>
                      <th className="pb-3 pr-4 text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">Role</th>
                      <th className="pb-3 pr-4 text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">Joined</th>
                      <th className="pb-3 text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {teamMembers.map((member) => (
                      <tr key={member.id} className="border-b border-border last:border-0">
                        <td className="py-3 pr-4 text-sm font-medium text-foreground">{member.name}</td>
                        <td className="py-3 pr-4 text-sm text-muted-foreground">{member.email}</td>
                        <td className="py-3 pr-4">
                          <span className={`inline-flex rounded-full px-2.5 py-0.5 text-[10px] font-medium capitalize ${roleBadgeClasses[member.role] || roleBadgeClasses.staff}`}>
                            {member.role}
                          </span>
                        </td>
                        <td className="py-3 pr-4 text-sm tabular-nums text-muted-foreground">
                          {new Date(member.joinedAt).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}
                        </td>
                        <td className="py-3">
                          {member.role !== "owner" && canManageTeam ? (
                            <div className="flex items-center gap-2">
                              <select
                                value={member.role}
                                onChange={(e) => handleChangeRole(member.id, e.target.value)}
                                className="h-8 rounded-md border border-input bg-background px-2 text-xs outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                              >
                                <option value="admin">Admin</option>
                                <option value="manager">Manager</option>
                                <option value="staff">Staff</option>
                    <option value="packer">Packer</option>
                              </select>
                              <button
                                onClick={() => handleRemoveMember(member.id)}
                                className="flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-red-50 hover:text-red-600"
                                title="Remove member"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          ) : (
                            <span className="text-xs text-muted-foreground">--</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Invite Team Member */}
          {canManageTeam && (
          <div className="rounded-xl border border-border bg-card p-6 shadow-[0_1px_1px_rgba(0,0,0,0.04),0_2px_2px_rgba(0,0,0,0.02)]">
            <div className="flex items-center gap-2">
              <UserPlus className="h-4 w-4 text-muted-foreground" />
              <h2 className="text-base font-semibold text-foreground">Invite Team Member</h2>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              Send an invitation to add a new member to your team.
            </p>

            <form onSubmit={handleInvite} className="mt-6">
              <div className="flex flex-col gap-4 sm:flex-row sm:items-end">
                <div className="flex-1">
                  <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                    Email Address
                  </label>
                  <div className="relative mt-1">
                    <Mail className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                    <input
                      type="email"
                      required
                      value={inviteEmail}
                      onChange={(e) => setInviteEmail(e.target.value)}
                      className="h-10 w-full rounded-md border border-input bg-background pl-10 pr-3 text-sm outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                      placeholder="colleague@example.com"
                    />
                  </div>
                </div>
                <div className="w-full sm:w-40">
                  <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                    Role
                  </label>
                  <select
                    value={inviteRole}
                    onChange={(e) => setInviteRole(e.target.value as "admin" | "manager" | "staff" | "packer")}
                    className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                  >
                    <option value="admin">Admin</option>
                    <option value="manager">Manager</option>
                    <option value="staff">Staff</option>
                    <option value="packer">Packer</option>
                  </select>
                </div>
                <button
                  type="submit"
                  disabled={inviteSending}
                  className="flex h-10 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
                >
                  {inviteSending ? <Loader2 className="h-4 w-4 animate-spin" /> : <UserPlus className="h-4 w-4" />}
                  Send Invite
                </button>
              </div>

              {inviteError && (
                <p className="mt-3 text-xs text-destructive">{inviteError}</p>
              )}

              {inviteSuccess && (
                <div className="mt-3 flex items-center gap-2 text-xs text-emerald-600">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Invitation sent successfully.
                </div>
              )}
            </form>
          </div>
          )}

          {/* Pending Invites */}
          {canManageTeam && (
          <div className="rounded-xl border border-border bg-card p-6 shadow-[0_1px_1px_rgba(0,0,0,0.04),0_2px_2px_rgba(0,0,0,0.02)]">
            <div className="flex items-center gap-2">
              <Mail className="h-4 w-4 text-muted-foreground" />
              <h2 className="text-base font-semibold text-foreground">Pending Invites</h2>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              Invitations that have been sent but not yet accepted.
            </p>

            {invitesLoading ? (
              <div className="flex items-center justify-center py-12">
                <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
              </div>
            ) : pendingInvites.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-12 text-center">
                <p className="text-sm text-muted-foreground">No pending invitations.</p>
              </div>
            ) : (
              <div className="mt-6 space-y-3">
                {pendingInvites.map((invite) => (
                  <div
                    key={invite.id}
                    className="flex items-center justify-between rounded-lg border border-border bg-background px-4 py-3"
                  >
                    <div className="flex items-center gap-4">
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-muted">
                        <Mail className="h-4 w-4 text-muted-foreground" />
                      </div>
                      <div>
                        <p className="text-sm font-medium text-foreground">{invite.email}</p>
                        <div className="mt-0.5 flex items-center gap-2">
                          <span className={`inline-flex rounded-full px-2.5 py-0.5 text-[10px] font-medium capitalize ${roleBadgeClasses[invite.role] || roleBadgeClasses.staff}`}>
                            {invite.role}
                          </span>
                          <span className="text-[10px] tabular-nums text-muted-foreground">
                            Invited {new Date(invite.invitedAt).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}
                          </span>
                        </div>
                      </div>
                    </div>
                    <button
                      onClick={() => handleCancelInvite(invite.id)}
                      className="flex h-8 items-center gap-1.5 rounded-md border border-border px-3 text-xs font-medium text-muted-foreground transition-colors hover:bg-red-50 hover:text-red-600 hover:border-red-200"
                    >
                      <X className="h-3 w-3" />
                      Cancel
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
          )}
        </div>
      )}

      {/* Warehouse Create/Edit Modal */}
      {showWarehouseModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-lg rounded-xl border border-border bg-card shadow-xl">
            <div className="flex items-center justify-between border-b border-border px-6 py-4">
              <h2 className="text-base font-semibold">
                {editingWarehouseId ? "Edit Warehouse" : "Add Warehouse"}
              </h2>
              <button
                onClick={() => setShowWarehouseModal(false)}
                className="flex h-8 w-8 items-center justify-center rounded-md hover:bg-muted"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleWarehouseSave} className="p-6">
              <div className="space-y-4">
                {/* Name */}
                <div>
                  <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                    Warehouse Name
                  </label>
                  <input
                    type="text"
                    required
                    value={warehouseForm.name}
                    onChange={(e) =>
                      setWarehouseForm({ ...warehouseForm, name: e.target.value })
                    }
                    className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                    placeholder="e.g. Main Warehouse"
                  />
                </div>

                {/* Address */}
                <div>
                  <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                    Address
                  </label>
                  <input
                    type="text"
                    value={warehouseForm.address}
                    onChange={(e) =>
                      setWarehouseForm({ ...warehouseForm, address: e.target.value })
                    }
                    className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                    placeholder="Street address"
                  />
                </div>

                {/* City + State */}
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      City
                    </label>
                    <input
                      type="text"
                      value={warehouseForm.city}
                      onChange={(e) =>
                        setWarehouseForm({ ...warehouseForm, city: e.target.value })
                      }
                      className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                      placeholder="e.g. Mumbai"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      State
                    </label>
                    <select
                      value={warehouseForm.state}
                      onChange={(e) =>
                        setWarehouseForm({ ...warehouseForm, state: e.target.value })
                      }
                      className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                    >
                      <option value="">Select state</option>
                      {indianStates.map((s) => (
                        <option key={s} value={s}>
                          {s}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Pincode */}
                <div className="max-w-[200px]">
                  <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                    Pincode
                  </label>
                  <input
                    type="text"
                    required
                    value={warehouseForm.pincode}
                    onChange={(e) =>
                      setWarehouseForm({ ...warehouseForm, pincode: e.target.value.replace(/\D/g, "").slice(0, 6) })
                    }
                    className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm tabular-nums outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                    placeholder="400001"
                    maxLength={6}
                  />
                </div>

                <div className="h-px bg-border" />

                {/* Contact Name + Phone */}
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Contact Name
                    </label>
                    <input
                      type="text"
                      value={warehouseForm.contactName}
                      onChange={(e) =>
                        setWarehouseForm({ ...warehouseForm, contactName: e.target.value })
                      }
                      className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                      placeholder="Warehouse manager"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Contact Phone
                    </label>
                    <input
                      type="tel"
                      value={warehouseForm.contactPhone}
                      onChange={(e) =>
                        setWarehouseForm({ ...warehouseForm, contactPhone: e.target.value })
                      }
                      className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm tabular-nums outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                      placeholder="+91 98765 43210"
                    />
                  </div>
                </div>

                {/* Default checkbox */}
                <label className="flex items-center gap-3 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={warehouseForm.isDefault}
                    onChange={(e) =>
                      setWarehouseForm({ ...warehouseForm, isDefault: e.target.checked })
                    }
                    className="h-4 w-4 rounded border-input accent-primary"
                  />
                  <span className="text-sm text-foreground">
                    Set as default warehouse
                  </span>
                </label>

                {warehouseError && (
                  <p className="text-xs text-destructive">{warehouseError}</p>
                )}
              </div>

              <div className="mt-6 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setShowWarehouseModal(false)}
                  className="h-10 rounded-lg border border-border px-4 text-sm font-medium transition-colors hover:bg-muted"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={warehouseSaving}
                  className="flex h-10 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
                >
                  {warehouseSaving && <Loader2 className="h-4 w-4 animate-spin" />}
                  {editingWarehouseId ? "Save Changes" : "Add Warehouse"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
