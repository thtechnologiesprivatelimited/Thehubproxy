"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import { useRouter } from "next/navigation";
import {
  Search,
  Package,
  ShoppingCart,
  PlugZap,
  BarChart3,
  Settings,
  CreditCard,
  Truck,
  RotateCcw,
  Warehouse,
  X,
  Zap,
  Shield,
} from "lucide-react";
import { getApiUrl } from "@/lib/api";

const API_URL = getApiUrl();

const ICON_MAP: Record<string, typeof Search> = {
  BarChart3,
  ShoppingCart,
  Package,
  Warehouse,
  PlugZap,
  Truck,
  RotateCcw,
  CreditCard,
  Settings,
  Zap,
  Shield,
};

type SearchResult = {
  id: string;
  name: string;
  href: string;
  icon: string;
  category: "Pages" | "Orders" | "Products";
  subtitle?: string;
};

const PAGES: SearchResult[] = [
  { id: "page-dashboard", name: "Dashboard", href: "/dashboard", icon: "BarChart3", category: "Pages" },
  { id: "page-orders", name: "Orders", href: "/orders", icon: "ShoppingCart", category: "Pages" },
  { id: "page-products", name: "Products", href: "/products", icon: "Package", category: "Pages" },
  { id: "page-inventory", name: "Inventory", href: "/inventory", icon: "Warehouse", category: "Pages" },
  { id: "page-channels", name: "Channels", href: "/channels", icon: "PlugZap", category: "Pages" },
  { id: "page-shipping", name: "Shipping", href: "/shipping", icon: "Truck", category: "Pages" },
  { id: "page-returns", name: "Returns", href: "/returns", icon: "RotateCcw", category: "Pages" },
  { id: "page-payments", name: "Payments", href: "/payments", icon: "CreditCard", category: "Pages" },
  { id: "page-analytics", name: "Analytics", href: "/analytics", icon: "BarChart3", category: "Pages" },
  { id: "page-settings", name: "Settings", href: "/settings", icon: "Settings", category: "Pages" },
  { id: "page-billing", name: "Billing", href: "/billing", icon: "CreditCard", category: "Pages" },
  { id: "page-focus", name: "Focus Mode", href: "/focus", icon: "Zap", category: "Pages" },
  { id: "page-admin", name: "Admin Panel", href: "/admin", icon: "Shield", category: "Pages" },
];

export function CommandPalette({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [apiResults, setApiResults] = useState<SearchResult[]>([]);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Filter pages client-side
  const filteredPages: SearchResult[] = query
    ? PAGES.filter((p) =>
        p.name.toLowerCase().includes(query.toLowerCase())
      )
    : PAGES;

  const allResults: SearchResult[] = [...filteredPages, ...apiResults];

  // Group results by category
  const grouped = allResults.reduce<Record<string, SearchResult[]>>(
    (acc, item) => {
      if (!acc[item.category]) acc[item.category] = [];
      acc[item.category]!.push(item);
      return acc;
    },
    {}
  );

  const categoryOrder: Array<"Pages" | "Orders" | "Products"> = [
    "Pages",
    "Orders",
    "Products",
  ];

  // Debounced API search
  useEffect(() => {
    if (query.length < 2) {
      setApiResults([]);
      return;
    }

    if (debounceRef.current) clearTimeout(debounceRef.current);

    debounceRef.current = setTimeout(async () => {
      const results: SearchResult[] = [];

      try {
        const orderParams = new URLSearchParams();
        orderParams.set(
          "input",
          JSON.stringify({
            json: { search: query, page: 1, pageSize: 5 },
          })
        );
        const orderRes = await fetch(
          `${API_URL}/api/trpc/orders.list?${orderParams}`,
          { credentials: "include" }
        );
        const orderData = await orderRes.json();
        if (orderData.result?.data?.json?.data) {
          for (const order of orderData.result.data.json.data) {
            results.push({
              id: order.id,
              name: `Order #${order.orderNumber || order.id.slice(0, 8)}`,
              href: `/orders/${order.id}`,
              icon: "ShoppingCart",
              category: "Orders",
              subtitle: order.status,
            });
          }
        }
      } catch {
        // ignore
      }

      try {
        const productParams = new URLSearchParams();
        productParams.set(
          "input",
          JSON.stringify({
            json: { search: query, page: 1, pageSize: 5 },
          })
        );
        const productRes = await fetch(
          `${API_URL}/api/trpc/products.list?${productParams}`,
          { credentials: "include" }
        );
        const productData = await productRes.json();
        if (productData.result?.data?.json?.data) {
          for (const product of productData.result.data.json.data) {
            results.push({
              id: product.id,
              name: product.name,
              href: `/products/${product.id}`,
              icon: "Package",
              category: "Products",
              subtitle: product.sku,
            });
          }
        }
      } catch {
        // ignore
      }

      setApiResults(results);
    }, 300);

    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [query]);

  // Reset state when opening
  useEffect(() => {
    if (open) {
      setQuery("");
      setSelectedIndex(0);
      setApiResults([]);
      setTimeout(() => inputRef.current?.focus(), 50);
    }
  }, [open]);

  // Reset selected index when results change
  useEffect(() => {
    setSelectedIndex(0);
  }, [allResults.length]);

  const handleSelect = useCallback(
    (result: SearchResult) => {
      onClose();
      router.push(result.href);
    },
    [onClose, router]
  );

  // Keyboard navigation
  useEffect(() => {
    if (!open) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }

      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSelectedIndex((prev) =>
          prev < allResults.length - 1 ? prev + 1 : 0
        );
        return;
      }

      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelectedIndex((prev) =>
          prev > 0 ? prev - 1 : allResults.length - 1
        );
        return;
      }

      if (e.key === "Enter") {
        e.preventDefault();
        const selected = allResults[selectedIndex];
        if (selected) handleSelect(selected);
        return;
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, allResults, selectedIndex, handleSelect, onClose]);

  // Scroll selected item into view
  useEffect(() => {
    if (!listRef.current) return;
    const selectedEl = listRef.current.querySelector(
      `[data-index="${selectedIndex}"]`
    );
    if (selectedEl) {
      selectedEl.scrollIntoView({ block: "nearest" });
    }
  }, [selectedIndex]);

  if (!open) return null;

  let flatIndex = -1;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[20vh] bg-black/50 backdrop-blur-sm"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-lg rounded-xl border border-border bg-card shadow-2xl">
        {/* Search input */}
        <div className="flex items-center gap-3 px-4">
          <Search className="h-4 w-4 shrink-0 text-muted-foreground" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search pages, orders, products..."
            className="h-12 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
          />
          {query && (
            <button
              onClick={() => setQuery("")}
              className="flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <div className="h-px bg-border" />

        {/* Results */}
        <div ref={listRef} className="max-h-72 overflow-y-auto p-2">
          {allResults.length === 0 ? (
            <div className="flex items-center justify-center py-8 text-sm text-muted-foreground">
              No results found
            </div>
          ) : (
            categoryOrder.map((category) => {
              const items = grouped[category];
              if (!items || items.length === 0) return null;

              return (
                <div key={category} className="mb-2 last:mb-0">
                  <div className="px-2 py-1.5 text-[10px] font-medium uppercase tracking-[0.05em] text-muted-foreground">
                    {category}
                  </div>
                  {items.map((item) => {
                    flatIndex++;
                    const idx = flatIndex;
                    const Icon = ICON_MAP[item.icon] || Package;
                    const isSelected = idx === selectedIndex;

                    return (
                      <button
                        key={`${item.category}-${item.id || item.href}`}
                        data-index={idx}
                        onClick={() => handleSelect(item)}
                        onMouseEnter={() => setSelectedIndex(idx)}
                        className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm transition-colors ${
                          isSelected
                            ? "bg-accent-bg text-primary"
                            : "text-foreground hover:bg-muted/50"
                        }`}
                      >
                        <Icon className="h-4 w-4 shrink-0" />
                        <span className="flex-1 truncate font-medium">
                          {item.name}
                        </span>
                        {item.subtitle && (
                          <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                            {item.subtitle}
                          </span>
                        )}
                        <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                          {item.category}
                        </span>
                      </button>
                    );
                  })}
                </div>
              );
            })
          )}
        </div>

        {/* Footer hints */}
        <div className="flex items-center gap-3 border-t border-border px-4 py-2">
          <span className="text-[10px] text-muted-foreground">
            <kbd className="rounded border border-border bg-muted px-1 py-0.5 font-mono text-[10px]">
              ↑↓
            </kbd>{" "}
            navigate
          </span>
          <span className="text-[10px] text-muted-foreground">
            <kbd className="rounded border border-border bg-muted px-1 py-0.5 font-mono text-[10px]">
              ↵
            </kbd>{" "}
            select
          </span>
          <span className="text-[10px] text-muted-foreground">
            <kbd className="rounded border border-border bg-muted px-1 py-0.5 font-mono text-[10px]">
              esc
            </kbd>{" "}
            close
          </span>
        </div>
      </div>
    </div>
  );
}
