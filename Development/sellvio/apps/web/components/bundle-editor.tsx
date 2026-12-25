"use client";

import { useCallback, useEffect, useState } from "react";
import { Boxes, Loader2, Plus, Search, Trash2 } from "lucide-react";
import { apiCall } from "@/lib/api";
import { showToast } from "@/lib/toast";

type Component = {
  id: string;
  componentProductId: string;
  quantity: number;
  name: string;
  sku: string;
};

type Draft = { componentProductId: string; quantity: number; name: string; sku: string };

type Candidate = { id: string; name: string; sku: string };

/**
 * What is inside a combo pack.
 *
 * Until this existed a "pack of 3" was just another product with its own stock
 * number: selling one deducted one pack and nothing of the shirts in it, so
 * stock read high until the shelf was empty. Now the pack holds no stock of
 * its own — what it can sell is worked out from its contents.
 */
export function BundleEditor({ productId }: { productId: string }) {
  const [rows, setRows] = useState<Draft[]>([]);
  const [sellable, setSellable] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Candidate[]>([]);
  const [searching, setSearching] = useState(false);

  const load = useCallback(async () => {
    try {
      const p = new URLSearchParams();
      p.set("input", JSON.stringify({ productId }));
      const data = await apiCall(`products.components?${p}`);
      const list: Component[] = data?.components ?? [];
      setRows(
        list.map((c) => ({
          componentProductId: c.componentProductId,
          quantity: c.quantity,
          name: c.name,
          sku: c.sku,
        }))
      );
      setSellable(data?.sellable ?? null);
    } catch {
      setRows([]);
    }
    setLoading(false);
  }, [productId]);

  useEffect(() => {
    load();
  }, [load]);

  const search = async () => {
    if (query.trim().length < 2) return;
    setSearching(true);
    try {
      const p = new URLSearchParams();
      p.set(
        "input",
        JSON.stringify({ page: 1, pageSize: 8, search: query.trim() })
      );
      const data = await apiCall(`products.list?${p}`);
      const items: Candidate[] = data?.data ?? data?.products ?? [];
      setResults(items.filter((i) => i.id !== productId));
    } catch {
      setResults([]);
    }
    setSearching(false);
  };

  const add = (c: Candidate) => {
    if (rows.some((r) => r.componentProductId === c.id)) {
      showToast("Already in this bundle — change its quantity instead", "error");
      return;
    }
    setRows((r) => [
      ...r,
      { componentProductId: c.id, quantity: 1, name: c.name, sku: c.sku },
    ]);
    setDirty(true);
    setResults([]);
    setQuery("");
  };

  const save = async () => {
    setSaving(true);
    try {
      const res = await apiCall("products.setComponents", {
        method: "POST",
        body: JSON.stringify({
          productId,
          components: rows.map((r) => ({
            componentProductId: r.componentProductId,
            quantity: r.quantity,
          })),
        }),
      });
      setSellable(res?.sellable ?? null);
      setDirty(false);
      showToast(
        rows.length
          ? "Bundle saved — stock now comes from its contents"
          : "Bundle contents cleared",
        "success"
      );
    } catch (e) {
      showToast(e instanceof Error ? e.message : "Could not save", "error");
    }
    setSaving(false);
  };

  if (loading) return null;

  return (
    <div className="mt-4 rounded-lg border border-border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 text-[13px] font-semibold">
          <Boxes className="h-4 w-4" />
          Bundle contents
        </h2>
        {rows.length > 0 && sellable !== null && (
          <span className="text-[11px] text-muted-foreground">
            Can sell{" "}
            <span className="font-semibold tabular-nums text-foreground">
              {sellable}
            </span>{" "}
            right now, from stock on hand
          </span>
        )}
      </div>

      {rows.length === 0 ? (
        <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
          This is a normal product with its own stock. Add contents below to
          turn it into a combo pack — its stock will then be worked out from
          what is inside it.
        </p>
      ) : (
        <ul className="mt-3 divide-y divide-border">
          {rows.map((r, i) => (
            <li key={r.componentProductId} className="flex items-center gap-3 py-2">
              <div className="min-w-0 flex-1">
                <p className="truncate text-[13px]">{r.name}</p>
                <p className="font-mono text-[10px] text-muted-foreground">
                  {r.sku}
                </p>
              </div>
              <div className="flex items-center gap-1.5">
                <label className="text-[10px] text-muted-foreground">Qty</label>
                <input
                  type="number"
                  min={1}
                  max={999}
                  value={r.quantity}
                  onChange={(e) => {
                    const v = Math.max(1, Number(e.target.value) || 1);
                    setRows((prev) =>
                      prev.map((x, xi) => (xi === i ? { ...x, quantity: v } : x))
                    );
                    setDirty(true);
                  }}
                  className="h-8 w-16 rounded-md border border-input bg-background px-2 text-sm tabular-nums outline-none focus:ring-2 focus:ring-ring"
                />
              </div>
              <button
                type="button"
                onClick={() => {
                  setRows((prev) => prev.filter((_, xi) => xi !== i));
                  setDirty(true);
                }}
                className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-red-600"
                aria-label={`Remove ${r.name}`}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="mt-3 flex gap-2">
        <div className="relative flex-1">
          <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                search();
              }
            }}
            placeholder="Find a product to add"
            className="h-9 w-full rounded-md border border-input bg-background pl-8 pr-3 text-sm outline-none focus:ring-2 focus:ring-ring"
          />
        </div>
        <button
          type="button"
          onClick={search}
          disabled={searching || query.trim().length < 2}
          className="inline-flex h-9 items-center gap-1.5 rounded-md border border-border px-3 text-[13px] font-medium transition-colors hover:bg-muted disabled:opacity-50"
        >
          {searching ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Search className="h-3.5 w-3.5" />
          )}
          Search
        </button>
      </div>

      {results.length > 0 && (
        <ul className="mt-2 divide-y divide-border rounded-md border border-border">
          {results.map((c) => (
            <li key={c.id} className="flex items-center gap-3 px-3 py-2">
              <div className="min-w-0 flex-1">
                <p className="truncate text-[13px]">{c.name}</p>
                <p className="font-mono text-[10px] text-muted-foreground">
                  {c.sku}
                </p>
              </div>
              <button
                type="button"
                onClick={() => add(c)}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-border px-2 text-[11px] font-semibold transition-colors hover:bg-muted"
              >
                <Plus className="h-3 w-3" />
                Add
              </button>
            </li>
          ))}
        </ul>
      )}

      {dirty && (
        <div className="mt-3 flex items-center justify-end gap-3">
          <button
            type="button"
            onClick={() => {
              load();
              setDirty(false);
            }}
            className="h-8 rounded-md border border-border px-3 text-[12px] font-medium transition-colors hover:bg-muted"
          >
            Discard
          </button>
          <button
            type="button"
            onClick={save}
            disabled={saving}
            className="inline-flex h-8 items-center gap-1.5 rounded-md bg-primary px-3 text-[12px] font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            {saving && <Loader2 className="h-3 w-3 animate-spin" />}
            Save bundle
          </button>
        </div>
      )}

      {rows.length > 0 && (
        <p className="mt-3 border-t border-border pt-2 text-[10px] leading-relaxed text-muted-foreground">
          Selling this pack moves its contents, not the pack. Bundles cannot
          contain other bundles.
        </p>
      )}
    </div>
  );
}
