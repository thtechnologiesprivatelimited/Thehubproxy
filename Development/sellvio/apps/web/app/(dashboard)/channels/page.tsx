"use client";

import { useState, useEffect, useCallback } from "react";
import { useSearchParams } from "next/navigation";
import { getApiUrl, apiCall } from "@/lib/api";
import {
  Plus,
  ExternalLink,
  Check,
  Loader2,
  X,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { usePermissions } from "@/lib/permissions";
import { useAbortSignal } from "@/lib/use-abort-signal";
import { SyncFailures } from "@/components/sync-failures";
import { ChannelOps } from "@/components/channel-ops";

const API_URL = getApiUrl();
const BACKEND_URL = getApiUrl();

type ChannelDef = {
  id: string;
  name: string;
  color: string;
  bgColor: string;
  letter: string;
  description: string;
  available: boolean;
};

type ConnectedChannel = {
  id: string;
  type: string;
  name: string;
  isActive: boolean;
  status: string;
  lastSyncAt: string | null;
  lastError: string | null;
};

/** Marketplaces where one seller commonly runs several accounts. */
const MULTI_ACCOUNT = new Set(["amazon", "flipkart", "shopify"]);

const channelDefs: ChannelDef[] = [
  {
    id: "shopify",
    name: "Shopify",
    color: "text-[#96bf48]",
    bgColor: "bg-[#96bf48]/10",
    letter: "S",
    description: "Sync products, orders, and inventory with your Shopify store.",
    available: true,
  },
  {
    id: "amazon",
    name: "Amazon",
    color: "text-[#ff9900]",
    bgColor: "bg-[#ff9900]/10",
    letter: "A",
    description: "Connect via SP-API. Covers India, US, UK, UAE, FBA, Flex.",
    available: true,
  },
  {
    id: "flipkart",
    name: "Flipkart",
    color: "text-[#2874f0]",
    bgColor: "bg-[#2874f0]/10",
    letter: "F",
    description: "Flipkart, Flipkart Advantage, Lite, FlipShip, Minutes.",
    available: true,
  },
  {
    id: "meesho",
    name: "Meesho",
    color: "text-[#e4458b]",
    bgColor: "bg-[#e4458b]/10",
    letter: "M",
    description: "Meesho orders, brought in through your Shiprocket account.",
    available: true,
  },
  {
    id: "ondc",
    name: "ONDC",
    color: "text-[#1a73e8]",
    bgColor: "bg-[#1a73e8]/10",
    letter: "O",
    description: "Sell via all ONDC buyer apps — Paytm, Magicpin, Tata Neu.",
    available: true,
  },
  {
    id: "woocommerce",
    name: "WooCommerce",
    color: "text-[#96588a]",
    bgColor: "bg-[#96588a]/10",
    letter: "W",
    description: "Connect your WordPress WooCommerce store.",
    available: true,
  },
  {
    id: "shiprocket",
    name: "Shiprocket",
    color: "text-[#7c3aed]",
    bgColor: "bg-[#7c3aed]/10",
    letter: "S",
    description: "25+ couriers. Book shipments, track, print labels.",
    available: true,
  },
];

/** Tells the seller exactly where to find the keys we are asking for. */
function CredentialHint({
  steps,
  href,
  linkLabel,
}: {
  steps: string;
  href: string;
  linkLabel: string;
}) {
  return (
    <div className="rounded-lg border border-border2 bg-background px-3 py-2.5">
      <p className="text-[11px] leading-relaxed text-muted-foreground">
        <span className="font-semibold text-foreground">Where to find this: </span>
        {steps}
      </p>
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className="mt-1.5 inline-flex items-center gap-1 text-[11px] font-semibold text-primary hover:underline"
      >
        {linkLabel}
        <ExternalLink className="h-3 w-3" />
      </a>
    </div>
  );
}

export default function ChannelsPage() {
  const { hasPermission } = usePermissions();
  const canManage = hasPermission("channels.manage");
  const searchParams = useSearchParams();
  const getSignal = useAbortSignal();
  const [connectedChannels, setConnectedChannels] = useState<ConnectedChannel[]>([]);
  const [, setLoading] = useState(true);
  const [showShopifyModal, setShowShopifyModal] = useState(false);
  const [shopDomain, setShopDomain] = useState("");
  const [connectingShopify, setConnectingShopify] = useState(false);
  const [showCredentialsModal, setShowCredentialsModal] = useState<"flipkart" | "meesho" | "ondc" | null>(null);
  const [credField1, setCredField1] = useState("");
  const [credField2, setCredField2] = useState("");
  const [connectingCred, setConnectingCred] = useState(false);
  const [showWooModal, setShowWooModal] = useState(false);
  const [wooShopUrl, setWooShopUrl] = useState("");
  const [wooConsumerKey, setWooConsumerKey] = useState("");
  const [wooConsumerSecret, setWooConsumerSecret] = useState("");
  const [connectingWoo, setConnectingWoo] = useState(false);
  const [showShiprocketModal, setShowShiprocketModal] = useState(false);
  const [shiprocketEmail, setShiprocketEmail] = useState("");
  const [shiprocketPassword, setShiprocketPassword] = useState("");
  const [connectingShiprocket, setConnectingShiprocket] = useState(false);
  const [toast, setToast] = useState<{ message: string; type: "success" | "error" } | null>(null);

  const fetchChannels = useCallback(async (signal?: AbortSignal) => {
    try {
      const params = new URLSearchParams();
      params.set("input", JSON.stringify({}));
      const data = await apiCall(`channels.list?${params}`, { signal });
      if (signal?.aborted) return;
      if (data?.json) {
        setConnectedChannels(data.json);
      }
    } catch {
      if (signal?.aborted) return;
      setToast({ message: "Failed to load channels", type: "error" });
    }
    if (!signal?.aborted) setLoading(false);
  }, []);

  useEffect(() => {
    const signal = getSignal();
    fetchChannels(signal);
  }, [fetchChannels]);

  // Handle OAuth redirect results
  useEffect(() => {
    const connected = searchParams.get("connected");
    const error = searchParams.get("error");
    if (connected) {
      setToast({ message: `${connected.charAt(0).toUpperCase() + connected.slice(1)} connected successfully!`, type: "success" });
      fetchChannels();
    } else if (error) {
      setToast({ message: "Failed to connect Shopify. Please try again.", type: "error" });
    }
  }, [searchParams, fetchChannels]);

  // Auto-dismiss toast
  useEffect(() => {
    if (toast) {
      const timer = setTimeout(() => setToast(null), 4000);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [toast]);

  const connectedTypes = new Set(connectedChannels.map((c) => c.type));

  /**
   * Start a connection for one channel.
   *
   * Hoisted out of the card so it can be called twice: once for the first
   * account, and again from "Connect another account" on a channel that is
   * already connected. Sellers commonly run several accounts on the same
   * marketplace — separate brands or entities — and each is its own channel.
   */
  const startConnect = (channelId: string) => {
    const channel = { id: channelId };
                        if (channel.id === "shopify") setShowShopifyModal(true);
                        else if (channel.id === "amazon") {
                          window.location.href = `${BACKEND_URL}/api/integrations/amazon/auth`;
                        } else if (channel.id === "woocommerce") {
                          setShowWooModal(true);
                          setWooShopUrl("");
                          setWooConsumerKey("");
                          setWooConsumerSecret("");
                        } else if (channel.id === "ondc") {
                          // ONDC auto-connects using platform's own registration
                          setConnectingCred(true);
                          fetch(`${API_URL}/api/integrations/ondc/connect`, {
                            method: "POST",
                            credentials: "include",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({}),
                          })
                            .then(r => r.json())
                            .then(d => {
                              setToast({ message: d.success ? "ONDC connected!" : (d.error || "Failed"), type: d.success ? "success" : "error" });
                              fetchChannels();
                            })
                            .catch(() => setToast({ message: "Connection failed", type: "error" }))
                            .finally(() => setConnectingCred(false));
                        } else if (channel.id === "shiprocket") {
                          setShowShiprocketModal(true);
                          setShiprocketEmail("");
                          setShiprocketPassword("");
                        } else if (channel.id === "meesho") {
                          // Meesho issues API credentials through its partner
                          // team, not the supplier panel, so a seller has
                          // nothing to paste. Their Meesho orders already move
                          // through Shiprocket — send them there instead of to
                          // a form they cannot fill in.
                          setShowShiprocketModal(true);
                          setShiprocketEmail("");
                          setShiprocketPassword("");
                        } else if (channel.id === "flipkart") {
                          // Sellers authorise Sellvio on Flipkart rather than
                          // pasting credentials: the self-access application ID
                          // and secret are strictly for a seller's own
                          // software, and Flipkart deactivates accounts that
                          // share them with a third party.
                          window.location.href = `${BACKEND_URL}/api/integrations/flipkart/auth`;
                        }
  };

  const handleCredentialsConnect = async () => {
    if (!showCredentialsModal) return;
    setConnectingCred(true);
    try {
      const endpoint = `${API_URL}/api/integrations/${showCredentialsModal}/connect`;
      const body =
        showCredentialsModal === "flipkart"
          ? { applicationId: credField1, applicationSecret: credField2 }
          : showCredentialsModal === "ondc"
            ? { subscriberId: credField1, signingKey: credField2 }
            : { apiToken: credField1 };
      const res = await fetch(endpoint, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (data.success) {
        setToast({
          message: `${showCredentialsModal.charAt(0).toUpperCase() + showCredentialsModal.slice(1)} connected!`,
          type: "success",
        });
        setShowCredentialsModal(null);
        fetchChannels();
      } else {
        setToast({ message: data.error || "Connection failed", type: "error" });
      }
    } catch {
      setToast({ message: "Connection failed. Check credentials.", type: "error" });
    }
    setConnectingCred(false);
  };

  const handleWooConnect = async () => {
    if (!wooShopUrl.trim() || !wooConsumerKey.trim() || !wooConsumerSecret.trim()) return;
    setConnectingWoo(true);
    try {
      const res = await fetch(`${API_URL}/api/integrations/woocommerce/connect`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          shopUrl: wooShopUrl.trim().replace(/\/+$/, ""),
          consumerKey: wooConsumerKey.trim(),
          consumerSecret: wooConsumerSecret.trim(),
        }),
      });
      const data = await res.json();
      if (data.success) {
        setToast({ message: "WooCommerce connected!", type: "success" });
        setShowWooModal(false);
        setWooShopUrl("");
        setWooConsumerKey("");
        setWooConsumerSecret("");
        fetchChannels();
      } else {
        setToast({ message: data.error || "Connection failed", type: "error" });
      }
    } catch {
      setToast({ message: "Connection failed. Check credentials.", type: "error" });
    }
    setConnectingWoo(false);
  };

  const handleShiprocketConnect = async () => {
    if (!shiprocketEmail.trim() || !shiprocketPassword.trim()) return;
    setConnectingShiprocket(true);
    try {
      const res = await fetch(`${API_URL}/api/integrations/shiprocket/connect`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: shiprocketEmail.trim(),
          password: shiprocketPassword,
        }),
      });
      const data = await res.json();
      if (data.success) {
        setToast({ message: "Shiprocket connected!", type: "success" });
        setShowShiprocketModal(false);
        setShiprocketEmail("");
        setShiprocketPassword("");
        fetchChannels();
      } else {
        setToast({ message: data.error || "Connection failed", type: "error" });
      }
    } catch {
      setToast({ message: "Connection failed. Check credentials.", type: "error" });
    }
    setConnectingShiprocket(false);
  };

  const handleShopifyConnect = async () => {
    if (!shopDomain.trim()) return;
    setConnectingShopify(true);

    // Normalize the shop domain
    let domain = shopDomain.trim().toLowerCase();
    if (!domain.includes(".")) {
      domain = `${domain}.myshopify.com`;
    }

    // Get user identity for OAuth state
    try {
      const params = new URLSearchParams();
      params.set("input", JSON.stringify({}));
      const res = await fetch(`${API_URL}/api/trpc/auth.me?${params}`, { credentials: "include" });
      const data = await res.json();
      const user = data.result?.data?.json?.user;
      if (!user?.id || !user?.tenantId) throw new Error("No session");

      window.location.href = `${BACKEND_URL}/api/integrations/shopify/auth?shop=${encodeURIComponent(domain)}&userId=${user.id}&tenantId=${user.tenantId}`;
    } catch {
      setToast({ message: "Please log in again to connect Shopify", type: "error" });
      setConnectingShopify(false);
    }
  };

  const [syncingId, setSyncingId] = useState<string | null>(null);

  const handleSync = async (channelId: string, type: "products" | "orders" | "inventory") => {
    setSyncingId(channelId);
    try {
      const endpoint =
        type === "products"
          ? "channels.syncProducts"
          : type === "orders"
            ? "channels.syncOrders"
            : "channels.pushInventory";

      const data = await apiCall(endpoint, {
        method: "POST",
        body: JSON.stringify({ channelId }),
      });

      const result = data?.json;
      if (type === "products" && result) {
        setToast({
          message: `Synced ${result.created} new, ${result.updated} updated products`,
          type: "success",
        });
      } else if (type === "orders" && result) {
        setToast({
          message: `Imported ${result.created} new orders (${result.skipped} already existed)`,
          type: "success",
        });
      } else if (type === "inventory" && result) {
        setToast({
          message: `Pushed inventory for ${result.pushed} products`,
          type: "success",
        });
      }
      fetchChannels();
    } catch {
      setToast({ message: `Failed to sync ${type}. Please try again.`, type: "error" });
    }
    setSyncingId(null);
  };

  const handleDisconnect = async (channelId: string) => {
    try {
      await apiCall("channels.delete", {
        method: "POST",
        body: JSON.stringify({ id: channelId }),
      });
      fetchChannels();
    } catch {
      setToast({ message: "Failed to disconnect channel", type: "error" });
    }
  };

  return (
    <div className="space-y-6">
      {/* Toast */}
      {toast && (
        <div
          className={`fixed right-4 top-20 z-50 flex items-center gap-2 rounded-lg px-4 py-3 text-sm font-medium shadow-lg ${
            toast.type === "success"
              ? "bg-emerald-50 text-emerald-800 border border-emerald-200"
              : "bg-red-50 text-red-800 border border-red-200"
          }`}
        >
          {toast.type === "success" ? (
            <Check className="h-4 w-4" />
          ) : (
            <X className="h-4 w-4" />
          )}
          {toast.message}
        </div>
      )}

      {/* Header */}
      <div>
        <h1 className="text-xl font-semibold text-foreground">Channels</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Connect your sales channels to sync orders, products, and inventory.
        </p>
      </div>

      {/* Connected channels */}
      {connectedChannels.length > 0 && (
        <div>
          <h2 className="text-sm font-semibold text-foreground">
            Connected ({connectedChannels.length})
          </h2>
          <div className="mt-3 space-y-3">
            {connectedChannels.map((ch) => {
              const def = channelDefs.find((d) => d.id === ch.type);
              return (
                <div
                  key={ch.id}
                  id={`connected-${ch.type}`}
                  className="flex items-center gap-4 rounded-xl border border-border bg-card p-4 shadow-[0_1px_1px_rgba(0,0,0,0.04),0_2px_2px_rgba(0,0,0,0.02)] transition-shadow duration-300"
                >
                  <div
                    className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-lg ${def?.bgColor || "bg-muted"}`}
                  >
                    <span className={`text-sm font-bold ${def?.color || "text-muted-foreground"}`}>
                      {def?.letter || ch.type.charAt(0).toUpperCase()}
                    </span>
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <p className="text-sm font-medium truncate">{ch.name}</p>
                      {ch.status === "error" ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-red-50 px-2 py-0.5 text-[10px] font-medium text-red-700">
                          <X className="h-3 w-3" />
                          Needs attention
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-medium text-emerald-700">
                          <Check className="h-3 w-3" />
                          Connected
                        </span>
                      )}
                    </div>
                    {ch.status === "error" && ch.lastError ? (
                      <p className="mt-0.5 text-xs text-red-600">
                        Sync failing: {ch.lastError.slice(0, 90)}. Reconnect to fix it.
                      </p>
                    ) : ch.lastSyncAt ? (
                      <p className="text-xs text-muted-foreground">
                        Last synced: {new Date(ch.lastSyncAt).toLocaleString("en-IN")}
                      </p>
                    ) : null}
                  </div>
                  <div className="flex items-center gap-1">
                    {ch.status === "syncing" || syncingId === ch.id ? (
                      <div className="flex h-8 items-center gap-1.5 rounded-md bg-primary/10 px-2.5 text-[11px] font-medium text-primary">
                        <Loader2 className="h-3 w-3 animate-spin" />
                        Syncing...
                      </div>
                    ) : (
                      <>
                        <button
                          onClick={() => handleSync(ch.id, "products")}
                          className="flex h-8 items-center gap-1.5 rounded-md bg-muted px-2.5 text-[11px] font-medium text-foreground hover:bg-border"
                          title="Sync products"
                        >
                          <RefreshCw className="h-3 w-3" />
                          Products
                        </button>
                        <button
                          onClick={() => handleSync(ch.id, "orders")}
                          className="flex h-8 items-center gap-1.5 rounded-md bg-muted px-2.5 text-[11px] font-medium text-foreground hover:bg-border"
                          title="Sync orders"
                        >
                          <RefreshCw className="h-3 w-3" />
                          Orders
                        </button>
                      </>
                    )}
                    {canManage && (
                      <button
                        onClick={() => handleDisconnect(ch.id)}
                        className="flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-red-50 hover:text-red-600"
                        title="Disconnect"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Available channels */}
      <div>
        <h2 className="text-sm font-semibold text-foreground">
          {connectedChannels.length > 0 ? "Add More Channels" : "Available Channels"}
        </h2>
        <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {channelDefs.map((channel) => {
            const isConnected = connectedTypes.has(channel.id);
            return (
              <div
                key={channel.id}
                className="rounded-xl border border-border bg-card p-5 shadow-[0_1px_1px_rgba(0,0,0,0.04),0_2px_2px_rgba(0,0,0,0.02)] transition-shadow hover:shadow-md"
              >
                <div className="flex items-center gap-3">
                  <div
                    className={`flex h-10 w-10 items-center justify-center rounded-lg ${channel.bgColor}`}
                  >
                    <span className={`text-sm font-bold ${channel.color}`}>
                      {channel.letter}
                    </span>
                  </div>
                  <div>
                    <p className="text-sm font-medium text-foreground">
                      {channel.name}
                    </p>
                    {isConnected && (
                      <span className="inline-flex items-center gap-1 text-[10px] font-medium text-emerald-600">
                        <Check className="h-3 w-3" />
                        Connected
                      </span>
                    )}
                  </div>
                </div>

                <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
                  {channel.description}
                </p>

                <div className="mt-4">
                  {isConnected ? (
                    <>
                    <button
                      onClick={() => {
                        const row = document.getElementById(`connected-${channel.id}`);
                        if (!row) return;
                        row.scrollIntoView({ behavior: "smooth", block: "center" });
                        row.classList.add("ring-2", "ring-primary/40");
                        setTimeout(() => row.classList.remove("ring-2", "ring-primary/40"), 2000);
                      }}
                      className="flex h-9 w-full items-center justify-center gap-2 rounded-lg border border-border text-sm font-medium transition-colors hover:bg-muted"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      Manage
                    </button>
                    {MULTI_ACCOUNT.has(channel.id) && canManage && (
                      <button
                        onClick={() => startConnect(channel.id)}
                        className="mt-2 flex h-8 w-full items-center justify-center gap-1.5 rounded-lg text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                      >
                        <Plus className="h-3 w-3" />
                        Connect another account
                      </button>
                    )}
                    </>
                  ) : channel.available && canManage ? (
                    <button
                      onClick={() => {
                        startConnect(channel.id);
                      }}
                      className="flex h-9 w-full items-center justify-center gap-2 rounded-lg bg-primary text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Connect
                    </button>
                  ) : !channel.available ? (
                    <div className="flex h-9 w-full items-center justify-center rounded-lg bg-muted text-xs font-medium text-muted-foreground">
                      Coming Soon
                    </div>
                  ) : (
                    <div className="flex h-9 w-full items-center justify-center rounded-lg bg-muted text-xs font-medium text-muted-foreground">
                      No permission
                    </div>
                  )}
                  {!isConnected && channel.available && canManage && channel.id !== "shiprocket" && (
                    <button
                      onClick={async () => {
                        setConnectingCred(true);
                        try {
                          await apiCall("channels.connectDemo", {
                            method: "POST",
                            body: JSON.stringify({ type: channel.id }),
                          });
                          setToast({ message: `${channel.name} demo store connected! Use "Sync Orders" to pull simulated orders.`, type: "success" });
                          fetchChannels();
                        } catch {
                          setToast({ message: "Demo connection failed", type: "error" });
                        }
                        setConnectingCred(false);
                      }}
                      className="mt-2 w-full text-center text-[11px] font-medium text-muted-foreground underline-offset-2 hover:text-primary hover:underline"
                    >
                      Try with a demo store instead
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* More channels coming */}
      <div className="rounded-xl border border-dashed border-border bg-card/50 p-6 text-center">
        <p className="text-sm font-medium text-muted-foreground">
          360+ integrations planned
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          Myntra, AJIO, Nykaa, JioMart, Tata CLiQ, Noon, Lazada, Shopee,
          TikTok Shop, and more coming in Phase 2-4.
        </p>
      </div>

      {/* Shopify connect modal */}
      <ChannelOps />

      <SyncFailures />

      {showShopifyModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-xl border border-border bg-card shadow-xl">
            <div className="flex items-center justify-between border-b border-border px-6 py-4">
              <div className="flex items-center gap-3">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#96bf48]/10">
                  <span className="text-sm font-bold text-[#96bf48]">S</span>
                </div>
                <h2 className="text-base font-semibold">Connect Shopify</h2>
              </div>
              <button
                onClick={() => setShowShopifyModal(false)}
                className="flex h-8 w-8 items-center justify-center rounded-md hover:bg-muted"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              <div>
                <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                  Store URL
                </label>
                <div className="mt-1 flex items-center gap-2">
                  <input
                    type="text"
                    value={shopDomain}
                    onChange={(e) => setShopDomain(e.target.value)}
                    placeholder="your-store"
                    className="h-10 flex-1 rounded-md border border-input bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                    onKeyDown={(e) => {
                      if (e.key === "Enter") handleShopifyConnect();
                    }}
                  />
                  <span className="text-sm text-muted-foreground">.myshopify.com</span>
                </div>
                <p className="mt-1.5 text-[11px] text-muted-foreground">
                  Enter your Shopify store name or full URL
                </p>
              </div>

              <div className="rounded-lg bg-muted p-3">
                <p className="text-xs font-medium text-foreground">
                  We&apos;ll request access to:
                </p>
                <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
                  <li className="flex items-center gap-2">
                    <Check className="h-3 w-3 text-emerald-500" />
                    Read and write products
                  </li>
                  <li className="flex items-center gap-2">
                    <Check className="h-3 w-3 text-emerald-500" />
                    Read and write orders
                  </li>
                  <li className="flex items-center gap-2">
                    <Check className="h-3 w-3 text-emerald-500" />
                    Read and write inventory
                  </li>
                </ul>
              </div>

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  onClick={() => setShowShopifyModal(false)}
                  className="h-10 rounded-lg border border-border px-4 text-sm font-medium hover:bg-muted"
                >
                  Cancel
                </button>
                <button
                  onClick={handleShopifyConnect}
                  disabled={!shopDomain.trim() || connectingShopify}
                  className="flex h-10 items-center gap-2 rounded-lg bg-[#96bf48] px-4 text-sm font-medium text-white hover:bg-[#96bf48]/90 disabled:opacity-50"
                >
                  {connectingShopify && <Loader2 className="h-4 w-4 animate-spin" />}
                  Connect Store
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Flipkart/Meesho credentials modal */}
      {showCredentialsModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-xl border border-border bg-card shadow-xl">
            <div className="flex items-center justify-between border-b border-border px-6 py-4">
              <h2 className="text-base font-semibold">
                Connect {showCredentialsModal === "flipkart" ? "Flipkart" : showCredentialsModal === "meesho" ? "Meesho" : "ONDC"}
              </h2>
              <button
                onClick={() => setShowCredentialsModal(null)}
                className="flex h-8 w-8 items-center justify-center rounded-md hover:bg-muted"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-6 space-y-4">
              {showCredentialsModal === "flipkart" && (
                <CredentialHint
                  steps="Seller Dashboard, then API under Settings. Register an application and copy its ID and secret."
                  href="https://seller.flipkart.com/"
                  linkLabel="Open Flipkart Seller Dashboard"
                />
              )}
              {showCredentialsModal === "meesho" && (
                <CredentialHint
                  steps="Meesho does not hand out API tokens from the Supplier Panel. Access is arranged through their partner team, so most sellers will not have one. If that is you, connect Shiprocket instead — your Meesho orders already flow through it, and they will appear here as Meesho. Settlement reports import either way."
                  href="https://supplier.meesho.com/"
                  linkLabel="Open Meesho Supplier Panel"
                />
              )}
              {showCredentialsModal === "flipkart" ? (
                <>
                  <div>
                    <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Application ID
                    </label>
                    <input
                      type="text"
                      value={credField1}
                      onChange={(e) => setCredField1(e.target.value)}
                      placeholder="Your Flipkart Application ID"
                      className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Application Secret
                    </label>
                    <input
                      type="password"
                      value={credField2}
                      onChange={(e) => setCredField2(e.target.value)}
                      placeholder="Your Flipkart Application Secret"
                      className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                    />
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    Find these in your Flipkart Seller API dashboard under API credentials.
                  </p>
                </>
              ) : showCredentialsModal === "meesho" ? (
                <>
                  <div>
                    <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      API Token
                    </label>
                    <input
                      type="text"
                      value={credField1}
                      onChange={(e) => setCredField1(e.target.value)}
                      placeholder="Your Meesho Supplier API token"
                      className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                    />
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    Find this in your Meesho Supplier Panel under API settings.
                  </p>
                </>
              ) : (
                <>
                  <div>
                    <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Subscriber ID
                    </label>
                    <input
                      type="text"
                      value={credField1}
                      onChange={(e) => setCredField1(e.target.value)}
                      placeholder="Your ONDC Subscriber ID"
                      className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                      Signing Key
                    </label>
                    <input
                      type="password"
                      value={credField2}
                      onChange={(e) => setCredField2(e.target.value)}
                      placeholder="Your ONDC Signing Key"
                      className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                    />
                  </div>
                  <p className="text-[11px] text-muted-foreground">
                    Get these from the ONDC staging/production registry.
                  </p>
                </>
              )}

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  onClick={() => setShowCredentialsModal(null)}
                  className="h-10 rounded-lg border border-border px-4 text-sm font-medium hover:bg-muted"
                >
                  Cancel
                </button>
                <button
                  onClick={handleCredentialsConnect}
                  disabled={!credField1 || ((showCredentialsModal === "flipkart" || showCredentialsModal === "ondc") && !credField2) || connectingCred}
                  className="flex h-10 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
                >
                  {connectingCred && <Loader2 className="h-4 w-4 animate-spin" />}
                  Connect
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      {/* Shiprocket connect modal */}
      {showShiprocketModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-xl border border-border bg-card shadow-xl">
            <div className="flex items-center justify-between border-b border-border px-6 py-4">
              <div className="flex items-center gap-3">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#7c3aed]/10">
                  <span className="text-sm font-bold text-[#7c3aed]">S</span>
                </div>
                <h2 className="text-base font-semibold">Connect Shiprocket</h2>
              </div>
              <button
                onClick={() => setShowShiprocketModal(false)}
                className="flex h-8 w-8 items-center justify-center rounded-md hover:bg-muted"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              <CredentialHint
                steps="Use the same email and password you log into Shiprocket with. We store them encrypted and only use them to book and track your shipments."
                href="https://app.shiprocket.in/"
                linkLabel="Open Shiprocket"
              />
              <div>
                <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                  Email
                </label>
                <input
                  type="email"
                  value={shiprocketEmail}
                  onChange={(e) => setShiprocketEmail(e.target.value)}
                  placeholder="your@email.com"
                  className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                />
              </div>
              <div>
                <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                  Password
                </label>
                <input
                  type="password"
                  value={shiprocketPassword}
                  onChange={(e) => setShiprocketPassword(e.target.value)}
                  placeholder="Your Shiprocket password"
                  className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                  onKeyDown={(e) => {
                    if (e.key === "Enter") handleShiprocketConnect();
                  }}
                />
              </div>
              <p className="text-[11px] text-muted-foreground">
                Use the same email and password you use to log in to shiprocket.in. Your credentials are encrypted and stored securely.
              </p>

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  onClick={() => setShowShiprocketModal(false)}
                  className="h-10 rounded-lg border border-border px-4 text-sm font-medium hover:bg-muted"
                >
                  Cancel
                </button>
                <button
                  onClick={handleShiprocketConnect}
                  disabled={!shiprocketEmail.trim() || !shiprocketPassword.trim() || connectingShiprocket}
                  className="flex h-10 items-center gap-2 rounded-lg bg-[#7c3aed] px-4 text-sm font-medium text-white hover:bg-[#7c3aed]/90 disabled:opacity-50"
                >
                  {connectingShiprocket && <Loader2 className="h-4 w-4 animate-spin" />}
                  Connect
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      {/* WooCommerce connect modal */}
      {showWooModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-xl border border-border bg-card shadow-xl">
            <div className="flex items-center justify-between border-b border-border px-6 py-4">
              <div className="flex items-center gap-3">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#96588a]/10">
                  <span className="text-sm font-bold text-[#96588a]">W</span>
                </div>
                <h2 className="text-base font-semibold">Connect WooCommerce</h2>
              </div>
              <button
                onClick={() => setShowWooModal(false)}
                className="flex h-8 w-8 items-center justify-center rounded-md hover:bg-muted"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              <CredentialHint
                steps="WordPress admin, then WooCommerce, Settings, Advanced, REST API. Add a key with Read/Write permission and copy both halves."
                href="https://woocommerce.com/document/woocommerce-rest-api/"
                linkLabel="WooCommerce REST API guide"
              />
              <div>
                <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                  Store URL
                </label>
                <input
                  type="text"
                  value={wooShopUrl}
                  onChange={(e) => setWooShopUrl(e.target.value)}
                  placeholder="https://yourstore.com"
                  className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                />
              </div>
              <div>
                <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                  Consumer Key
                </label>
                <input
                  type="text"
                  value={wooConsumerKey}
                  onChange={(e) => setWooConsumerKey(e.target.value)}
                  placeholder="ck_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
                  className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                />
              </div>
              <div>
                <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                  Consumer Secret
                </label>
                <input
                  type="password"
                  value={wooConsumerSecret}
                  onChange={(e) => setWooConsumerSecret(e.target.value)}
                  placeholder="cs_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
                  className="mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                />
              </div>
              <p className="text-[11px] text-muted-foreground">
                Generate API keys from WP Admin &gt; WooCommerce &gt; Settings &gt; Advanced &gt; REST API.
              </p>

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  onClick={() => setShowWooModal(false)}
                  className="h-10 rounded-lg border border-border px-4 text-sm font-medium hover:bg-muted"
                >
                  Cancel
                </button>
                <button
                  onClick={handleWooConnect}
                  disabled={!wooShopUrl.trim() || !wooConsumerKey.trim() || !wooConsumerSecret.trim() || connectingWoo}
                  className="flex h-10 items-center gap-2 rounded-lg bg-[#96588a] px-4 text-sm font-medium text-white hover:bg-[#96588a]/90 disabled:opacity-50"
                >
                  {connectingWoo && <Loader2 className="h-4 w-4 animate-spin" />}
                  Connect Store
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
