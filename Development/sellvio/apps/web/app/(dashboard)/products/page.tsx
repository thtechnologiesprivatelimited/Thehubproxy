"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { apiCall } from "@/lib/api";
import {
  Package,
  Plus,
  Search,
  MoreHorizontal,
  Pencil,
  Trash2,
  Copy,
  X,
  Loader2,
  ChevronLeft,
  ChevronRight,
  Download,
  Upload,
  Barcode,
  DollarSign,
  Camera,
  ChevronDown,
} from "lucide-react";
import { formatCurrency } from "@/lib/utils";
import { usePermissions } from "@/lib/permissions";
import { showToast } from "@/lib/toast";
import { useAbortSignal } from "@/lib/use-abort-signal";

type Product = {
  id: string;
  name: string;
  sku: string;
  barcode: string | null;
  price: string;
  mrp: string | null;
  costPrice: string | null;
  gstRate: string;
  hsnCode: string | null;
  category: string | null;
  subcategory: string | null;
  brand: string | null;
  description: string | null;
  shortDescription: string | null;
  tags: string[];
  isActive: boolean;
  images: string[];
  weight: string | null;
  length: string | null;
  width: string | null;
  height: string | null;
  createdAt: string;
};

type ProductForm = {
  name: string;
  sku: string;
  description: string;
  shortDescription: string;
  category: string;
  subcategory: string;
  brand: string;
  tags: string;
  price: string;
  mrp: string;
  costPrice: string;
  gstRate: string;
  hsnCode: string;
  weight: string;
  length: string;
  width: string;
  height: string;
};

const defaultForm: ProductForm = {
  name: "",
  sku: "",
  description: "",
  shortDescription: "",
  category: "",
  subcategory: "",
  brand: "",
  tags: "",
  price: "",
  mrp: "",
  costPrice: "",
  gstRate: "18",
  hsnCode: "",
  weight: "",
  length: "",
  width: "",
  height: "",
};

type SortOption = "newest" | "name_asc" | "price_asc" | "price_desc";

const sortOptions: { value: SortOption; label: string }[] = [
  { value: "newest", label: "Newest" },
  { value: "name_asc", label: "Name A-Z" },
  { value: "price_asc", label: "Price ↑" },
  { value: "price_desc", label: "Price ↓" },
];

export default function ProductsPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const getSignal = useAbortSignal();
  const { hasPermission } = usePermissions();
  const canCreate = hasPermission("products.create");
  const canDelete = hasPermission("products.delete");
  const canEdit = hasPermission("products.update");

  const [products, setProducts] = useState<Product[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);

  // Filters
  const [categoryFilter, setCategoryFilter] = useState("");
  const [brandFilter, setBrandFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState<"" | "active" | "inactive">("");
  const [sortBy, setSortBy] = useState<SortOption>("newest");
  const [categories, setCategories] = useState<string[]>([]);
  const [brands, setBrands] = useState<string[]>([]);

  // Dropdowns
  const [showCategoryDropdown, setShowCategoryDropdown] = useState(false);
  const [showBrandDropdown, setShowBrandDropdown] = useState(false);
  const [showSortDropdown, setShowSortDropdown] = useState(false);
  const [showToolbarMenu, setShowToolbarMenu] = useState(false);

  // Modal
  const [showModal, setShowModal] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<ProductForm>(defaultForm);
  const [modalTab, setModalTab] = useState<"details" | "pricing" | "shipping" | "media">("details");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  // Media in modal
  const [modalImages, setModalImages] = useState<string[]>([]);
  const [uploadingModalImage, setUploadingModalImage] = useState(false);
  const modalFileRef = useRef<HTMLInputElement>(null);

  // Delete
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [openMenu, setOpenMenu] = useState<string | null>(null);

  // Bulk
  const [importing, setImporting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkGenerating, setBulkGenerating] = useState(false);

  // Bulk price edit
  const [showBulkPrices, setShowBulkPrices] = useState(false);
  const [bulkPriceEdits, setBulkPriceEdits] = useState<
    Array<{
      productId: string;
      name: string;
      sku: string;
      price: string;
      mrp: string;
      costPrice: string;
    }>
  >([]);
  const [bulkPriceSaving, setBulkPriceSaving] = useState(false);

  // Build sort params from sortBy
  const getSortParams = useCallback(() => {
    switch (sortBy) {
      case "name_asc":
        return { sortBy: "name", sortOrder: "asc" };
      case "price_asc":
        return { sortBy: "price", sortOrder: "asc" };
      case "price_desc":
        return { sortBy: "price", sortOrder: "desc" };
      default:
        return { sortBy: "createdAt", sortOrder: "desc" };
    }
  }, [sortBy]);

  const fetchProducts = useCallback(async () => {
    setLoading(true);
    const signal = getSignal();
    try {
      const sort = getSortParams();
      const params = new URLSearchParams();
      params.set(
        "input",
        JSON.stringify({
          json: {
            page,
            pageSize: 20,
            search: search || undefined,
            category: categoryFilter || undefined,
            brand: brandFilter || undefined,
            isActive: statusFilter === "active" ? true : statusFilter === "inactive" ? false : undefined,
            sortBy: sort.sortBy,
            sortOrder: sort.sortOrder,
          },
        })
      );
      const data = await apiCall(`products.list?${params}`, { signal });
      if (signal.aborted) return;
      if (data?.json) {
        setProducts(data.json.data);
        setTotal(data.json.total);
        setTotalPages(data.json.totalPages);
      }
    } catch {
      if (signal.aborted) return;
      showToast("Failed to load products", "error");
      setProducts([]);
    }
    if (!signal.aborted) setLoading(false);
  }, [page, search, categoryFilter, brandFilter, statusFilter, getSortParams]);

  const fetchFilters = useCallback(async (signal?: AbortSignal) => {
    try {
      const p1 = new URLSearchParams();
      p1.set("input", JSON.stringify({}));
      const catData = await apiCall(`products.categories?${p1}`, { signal });
      if (signal?.aborted) return;
      if (catData?.json) setCategories(catData.json);
    } catch {
      if (signal?.aborted) return;
      showToast("Failed to load categories", "error");
    }
    try {
      const p2 = new URLSearchParams();
      p2.set("input", JSON.stringify({}));
      const brandData = await apiCall(`products.brands?${p2}`, { signal });
      if (signal?.aborted) return;
      if (brandData?.json) setBrands(brandData.json);
    } catch {
      if (signal?.aborted) return;
      showToast("Failed to load brands", "error");
    }
  }, []);

  useEffect(() => {
    fetchProducts();
  }, [fetchProducts]);

  useEffect(() => {
    const controller = new AbortController();
    fetchFilters(controller.signal);
    return () => controller.abort();
  }, [fetchFilters]);

  useEffect(() => {
    setPage(1);
  }, [search, categoryFilter, brandFilter, statusFilter, sortBy]);

  // Check if URL has ?edit=ID
  useEffect(() => {
    const editId = searchParams.get("edit");
    if (editId && products.length > 0) {
      const product = products.find((p) => p.id === editId);
      if (product) {
        openEdit(product);
        // Clear URL param
        router.replace("/products", { scroll: false });
      }
    }
  }, [searchParams, products]);

  // Close dropdowns on outside click
  useEffect(() => {
    // App Router mounts React at document level, so a dropdown's
    // stopPropagation cannot stop this same-node listener — check the target
    // instead, or every menu closes in the same tick it opens.
    const handleClick = (e: MouseEvent) => {
      if ((e.target as HTMLElement)?.closest?.("[data-dropdown]")) return;
      setOpenMenu(null);
      setShowCategoryDropdown(false);
      setShowBrandDropdown(false);
      setShowSortDropdown(false);
      setShowToolbarMenu(false);
    };
    document.addEventListener("click", handleClick);
    return () => document.removeEventListener("click", handleClick);
  }, []);

  const openCreate = () => {
    setForm(defaultForm);
    setEditingId(null);
    setModalImages([]);
    setModalTab("details");
    setError("");
    setShowModal(true);
  };

  const openEdit = (product: Product) => {
    setForm({
      name: product.name,
      sku: product.sku,
      description: product.description || "",
      shortDescription: product.shortDescription || "",
      category: product.category || "",
      subcategory: product.subcategory || "",
      brand: product.brand || "",
      tags: product.tags?.join(", ") || "",
      price: product.price,
      mrp: product.mrp || "",
      costPrice: product.costPrice || "",
      gstRate: product.gstRate,
      hsnCode: product.hsnCode || "",
      weight: product.weight || "",
      length: product.length || "",
      width: product.width || "",
      height: product.height || "",
    });
    setEditingId(product.id);
    setModalImages(product.images || []);
    setModalTab("details");
    setError("");
    setShowModal(true);
    setOpenMenu(null);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError("");

    try {
      const tagsArray = form.tags
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);

      const payload = {
        name: form.name,
        sku: form.sku,
        description: form.description || undefined,
        shortDescription: form.shortDescription || undefined,
        category: form.category || undefined,
        subcategory: form.subcategory || undefined,
        brand: form.brand || undefined,
        tags: tagsArray.length > 0 ? tagsArray : undefined,
        price: form.price,
        mrp: form.mrp || undefined,
        costPrice: form.costPrice || undefined,
        gstRate: form.gstRate,
        hsnCode: form.hsnCode || undefined,
        weight: form.weight || undefined,
        length: form.length || undefined,
        width: form.width || undefined,
        height: form.height || undefined,
        images: modalImages.length > 0 ? modalImages : undefined,
      };

      if (editingId) {
        await apiCall("products.update", {
          method: "POST",
          body: JSON.stringify({ id: editingId, ...payload }),
        });
      } else {
        await apiCall("products.create", {
          method: "POST",
          body: JSON.stringify(payload),
        });
      }

      setShowModal(false);
      fetchProducts();
    } catch {
      showToast("Failed to save product", "error");
      setError("Failed to save product. Please try again.");
    }
    setSaving(false);
  };

  const handleDelete = async () => {
    if (!deleteId) return;
    try {
      await apiCall("products.delete", {
        method: "POST",
        body: JSON.stringify({ id: deleteId }),
      });
      setDeleteId(null);
      fetchProducts();
    } catch {
      showToast("Failed to delete product", "error");
    }
  };

  const handleDuplicate = async (productId: string) => {
    setOpenMenu(null);
    try {
      const data = await apiCall("products.duplicate", {
        method: "POST",
        body: JSON.stringify({ id: productId }),
      });
      if (data?.json?.id) {
        router.push(`/products/${data.json.id}`);
      } else {
        fetchProducts();
      }
    } catch {
      showToast("Failed to duplicate product", "error");
    }
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (selectedIds.size === products.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(products.map((p) => p.id)));
    }
  };

  const handleBulkGenerateBarcodes = async () => {
    const idsWithoutBarcode = Array.from(selectedIds).filter((id) => {
      const product = products.find((p) => p.id === id);
      return product && !product.barcode;
    });
    if (idsWithoutBarcode.length === 0) {
      showToast("Selected products already have barcodes", "error");
      return;
    }
    setBulkGenerating(true);
    try {
      await apiCall("barcodes.bulkGenerate", {
        method: "POST",
        body: JSON.stringify({ productIds: idsWithoutBarcode }),
      });
      fetchProducts();
      setSelectedIds(new Set());
    } catch {
      showToast("Failed to generate barcodes", "error");
    }
    setBulkGenerating(false);
  };

  const handleExportCSV = async () => {
    try {
      const params = new URLSearchParams();
      params.set("input", JSON.stringify({}));
      const data = await apiCall(`csv.exportProducts?${params}`);
      const csvContent = data?.json || data;
      if (!csvContent) return;
      const blob = new Blob([csvContent], { type: "text/csv" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `products-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      showToast("Failed to export products", "error");
    }
  };

  const handleImportCSV = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImporting(true);
    try {
      const text = await file.text();
      await apiCall("csv.importProducts", {
        method: "POST",
        body: JSON.stringify({ csv: text }),
      });
      fetchProducts();
    } catch {
      showToast("Failed to import products", "error");
    }
    setImporting(false);
    e.target.value = "";
  };

  const openBulkPrices = () => {
    const selected = products.filter((p) => selectedIds.has(p.id));
    setBulkPriceEdits(
      selected.map((p) => ({
        productId: p.id,
        name: p.name,
        sku: p.sku,
        price: p.price,
        mrp: p.mrp || "",
        costPrice: p.costPrice || "",
      }))
    );
    setShowBulkPrices(true);
  };

  const handleBulkPrices = async (e: React.FormEvent) => {
    e.preventDefault();
    setBulkPriceSaving(true);
    try {
      const updates = bulkPriceEdits.map((edit) => ({
        productId: edit.productId,
        price: edit.price,
        mrp: edit.mrp || undefined,
        costPrice: edit.costPrice || undefined,
      }));
      await apiCall("products.bulkUpdatePrices", {
        method: "POST",
        body: JSON.stringify({ updates }),
      });
      setShowBulkPrices(false);
      setSelectedIds(new Set());
      fetchProducts();
    } catch {
      showToast("Failed to update prices", "error");
    }
    setBulkPriceSaving(false);
  };

  // Toggle product active status inline
  const handleToggleActive = async (productId: string, currentStatus: boolean) => {
    try {
      await apiCall("products.update", {
        method: "POST",
        body: JSON.stringify({ id: productId, isActive: !currentStatus }),
      });
      fetchProducts();
    } catch {
      showToast("Failed to toggle product status", "error");
    }
  };

  // Modal image upload (base64 preview for new products)
  const handleModalImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files) return;
    const maxUpload = 10 - modalImages.length;
    if (maxUpload <= 0) return;

    setUploadingModalImage(true);
    try {
      const filesToUpload = Array.from(files).slice(0, maxUpload);
      const newImages: string[] = [];
      for (const file of filesToUpload) {
        const reader = new FileReader();
        const base64 = await new Promise<string>((resolve) => {
          reader.onload = () => resolve(reader.result as string);
          reader.readAsDataURL(file);
        });
        newImages.push(base64);
      }
      setModalImages((prev) => [...prev, ...newImages]);
    } catch {
      showToast("Failed to upload image", "error");
    }
    setUploadingModalImage(false);
    if (modalFileRef.current) modalFileRef.current.value = "";
  };

  const removeModalImage = (index: number) => {
    setModalImages((prev) => prev.filter((_, i) => i !== index));
  };

  // Computed: discount and margin for table rows
  const getMarginPct = (p: Product) => {
    const price = Number(p.price);
    const cost = p.costPrice ? Number(p.costPrice) : null;
    if (cost === null || price === 0) return null;
    return Math.round(((price - cost) / price) * 100);
  };

  // Computed form values for pricing tab
  const formPrice = Number(form.price) || 0;
  const formMrp = Number(form.mrp) || 0;
  const formCost = Number(form.costPrice) || 0;
  const formDiscount = formMrp > formPrice && formMrp > 0 ? Math.round(((formMrp - formPrice) / formMrp) * 100) : null;
  const formMargin = formCost > 0 && formPrice > 0 ? Math.round(((formPrice - formCost) / formPrice) * 100) : null;

  return (
    <div>
      {/* Table Wrapper */}
      <div className="rounded-xl border border-border bg-card overflow-hidden shadow-[0_1px_1px_rgba(0,0,0,0.04),0_2px_2px_rgba(0,0,0,0.02)]">
        {/* Filter Bar */}
        <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2.5">
          {/* Search */}
          <div className="relative">
            <Search className="absolute left-2.5 top-1/2 h-3 w-3 -translate-y-1/2 text-text4" />
            <input
              type="text"
              placeholder="Search products..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="h-7 w-[180px] rounded-md border border-border2 bg-background pl-7 pr-2 text-xs text-foreground outline-none placeholder:text-text4 focus:border-primary"
            />
          </div>

          {/* Category dropdown */}
          <div className="relative" data-dropdown>
            <button
              onClick={(e) => {
                e.stopPropagation();
                setShowCategoryDropdown(!showCategoryDropdown);
                setShowBrandDropdown(false);
                setShowSortDropdown(false);
              }}
              className={`flex h-7 items-center gap-1 rounded-md border px-2 text-[10px] font-semibold transition-colors ${
                categoryFilter
                  ? "border-primary/30 bg-accent-bg text-primary"
                  : "border-border2 bg-card text-text2 hover:bg-background"
              }`}
            >
              {categoryFilter || "All Categories"}
              <ChevronDown className="h-3 w-3" />
            </button>
            {showCategoryDropdown && (
              <div
                className="absolute left-0 top-8 z-20 min-w-[160px] rounded-lg border border-border bg-card py-1 shadow-lg"
                onClick={(e) => e.stopPropagation()}
              >
                <button
                  onClick={() => {
                    setCategoryFilter("");
                    setShowCategoryDropdown(false);
                  }}
                  className={`flex w-full px-3 py-1.5 text-left text-[11px] hover:bg-background ${!categoryFilter ? "font-semibold text-primary" : "text-foreground"}`}
                >
                  All Categories
                </button>
                {categories.map((cat) => (
                  <button
                    key={cat}
                    onClick={() => {
                      setCategoryFilter(cat);
                      setShowCategoryDropdown(false);
                    }}
                    className={`flex w-full px-3 py-1.5 text-left text-[11px] hover:bg-background ${categoryFilter === cat ? "font-semibold text-primary" : "text-foreground"}`}
                  >
                    {cat}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Brand dropdown */}
          <div className="relative" data-dropdown>
            <button
              onClick={(e) => {
                e.stopPropagation();
                setShowBrandDropdown(!showBrandDropdown);
                setShowCategoryDropdown(false);
                setShowSortDropdown(false);
              }}
              className={`flex h-7 items-center gap-1 rounded-md border px-2 text-[10px] font-semibold transition-colors ${
                brandFilter
                  ? "border-primary/30 bg-accent-bg text-primary"
                  : "border-border2 bg-card text-text2 hover:bg-background"
              }`}
            >
              {brandFilter || "All Brands"}
              <ChevronDown className="h-3 w-3" />
            </button>
            {showBrandDropdown && (
              <div
                className="absolute left-0 top-8 z-20 min-w-[160px] rounded-lg border border-border bg-card py-1 shadow-lg"
                onClick={(e) => e.stopPropagation()}
              >
                <button
                  onClick={() => {
                    setBrandFilter("");
                    setShowBrandDropdown(false);
                  }}
                  className={`flex w-full px-3 py-1.5 text-left text-[11px] hover:bg-background ${!brandFilter ? "font-semibold text-primary" : "text-foreground"}`}
                >
                  All Brands
                </button>
                {brands.map((b) => (
                  <button
                    key={b}
                    onClick={() => {
                      setBrandFilter(b);
                      setShowBrandDropdown(false);
                    }}
                    className={`flex w-full px-3 py-1.5 text-left text-[11px] hover:bg-background ${brandFilter === b ? "font-semibold text-primary" : "text-foreground"}`}
                  >
                    {b}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Status buttons */}
          <div className="flex items-center rounded-md border border-border2">
            {(["", "active", "inactive"] as const).map((val) => (
              <button
                key={val}
                onClick={() => setStatusFilter(val)}
                className={`h-7 px-2 text-[10px] font-semibold transition-colors first:rounded-l-md last:rounded-r-md ${
                  statusFilter === val
                    ? "bg-accent-bg text-primary"
                    : "text-text4 hover:text-foreground"
                }`}
              >
                {val === "" ? "All" : val === "active" ? "Active" : "Inactive"}
              </button>
            ))}
          </div>

          {/* Sort dropdown */}
          <div className="relative" data-dropdown>
            <button
              onClick={(e) => {
                e.stopPropagation();
                setShowSortDropdown(!showSortDropdown);
                setShowCategoryDropdown(false);
                setShowBrandDropdown(false);
              }}
              className="flex h-7 items-center gap-1 rounded-md border border-border2 bg-card px-2 text-[10px] font-semibold text-text2 hover:bg-background"
            >
              {sortOptions.find((s) => s.value === sortBy)?.label || "Sort"}
              <ChevronDown className="h-3 w-3" />
            </button>
            {showSortDropdown && (
              <div
                className="absolute right-0 top-8 z-20 min-w-[120px] rounded-lg border border-border bg-card py-1 shadow-lg"
                onClick={(e) => e.stopPropagation()}
              >
                {sortOptions.map((opt) => (
                  <button
                    key={opt.value}
                    onClick={() => {
                      setSortBy(opt.value);
                      setShowSortDropdown(false);
                    }}
                    className={`flex w-full px-3 py-1.5 text-left text-[11px] hover:bg-background ${sortBy === opt.value ? "font-semibold text-primary" : "text-foreground"}`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            )}
          </div>

          <span className="flex-1" />

          {/* CSV actions live in the overflow — used at onboarding, not daily */}
          <div className="relative" data-dropdown>
            <button
              onClick={(e) => {
                e.stopPropagation();
                setShowToolbarMenu(!showToolbarMenu);
              }}
              title="More actions"
              className="flex h-7 w-7 items-center justify-center rounded border border-border2 bg-card text-text3 hover:bg-background hover:text-foreground"
            >
              <MoreHorizontal className="h-3.5 w-3.5" />
            </button>
            {showToolbarMenu && (
              <div
                onClick={(e) => e.stopPropagation()}
                className="absolute right-0 top-8 z-20 w-44 overflow-hidden rounded-lg border border-border bg-card py-1 shadow-[0_4px_16px_rgba(0,0,0,0.1)]"
              >
                <button
                  onClick={() => {
                    setShowToolbarMenu(false);
                    handleExportCSV();
                  }}
                  className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-foreground hover:bg-background"
                >
                  <Download className="h-3.5 w-3.5 text-text3" />
                  Export CSV
                </button>
                <label className="flex w-full cursor-pointer items-center gap-2 px-3 py-2 text-left text-xs text-foreground hover:bg-background">
                  {importing ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Upload className="h-3.5 w-3.5 text-text3" />
                  )}
                  Import CSV
                  <input
                    type="file"
                    accept=".csv"
                    onChange={(e) => {
                      setShowToolbarMenu(false);
                      handleImportCSV(e);
                    }}
                    className="hidden"
                    disabled={importing}
                  />
                </label>
              </div>
            )}
          </div>
          {canCreate && (
            <button
              onClick={openCreate}
              className="flex h-7 items-center gap-1 rounded-md bg-primary px-2.5 text-[10px] font-semibold text-primary-foreground hover:opacity-90"
            >
              <Plus className="h-3 w-3" />
              Add Product
            </button>
          )}
        </div>

        {/* Bulk actions appear only once rows are picked */}
        {selectedIds.size > 0 && (
          <div className="flex items-center gap-2 border-b border-border bg-accent-bg px-4 py-2">
            <span className="text-[11px] font-semibold text-primary">
              {selectedIds.size} selected
            </span>
            <span className="flex-1" />
            <button
              onClick={openBulkPrices}
              className="flex h-7 items-center gap-1 rounded border border-border2 bg-card px-2 text-[10px] font-semibold text-text2 hover:bg-background"
            >
              <DollarSign className="h-3 w-3" />
              Update Prices
            </button>
            <button
              onClick={handleBulkGenerateBarcodes}
              disabled={bulkGenerating}
              className="flex h-7 items-center gap-1 rounded border border-border2 bg-card px-2 text-[10px] font-semibold text-text2 hover:bg-background disabled:opacity-40"
            >
              {bulkGenerating ? <Loader2 className="h-3 w-3 animate-spin" /> : <Barcode className="h-3 w-3" />}
              Generate Barcodes
            </button>
            <button
              onClick={() => setSelectedIds(new Set())}
              title="Clear selection"
              className="flex h-7 w-7 items-center justify-center rounded text-text3 hover:bg-card hover:text-foreground"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        )}

        {/* Table */}
        {loading ? (
          <div className="flex items-center justify-center py-16">
            <Loader2 className="h-5 w-5 animate-spin text-text4" />
          </div>
        ) : products.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-16 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-background">
              <Package className="h-5 w-5 text-text4" />
            </div>
            <p className="mt-4 text-[13px] font-semibold text-foreground">
              {search || categoryFilter || brandFilter || statusFilter ? "No products found" : "No products yet"}
            </p>
            <p className="mt-1 text-[10px] text-text4">
              {search || categoryFilter || brandFilter || statusFilter
                ? "Try different filters."
                : "Add your first product to get started."}
            </p>
            {!search && !categoryFilter && !brandFilter && !statusFilter && canCreate && (
              <button
                onClick={openCreate}
                className="mt-4 flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-medium text-primary-foreground hover:bg-primary/90"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Product
              </button>
            )}
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse">
                <thead>
                  <tr>
                    <th className="w-7 border-b border-border bg-background px-4 py-2 text-left">
                      <input
                        type="checkbox"
                        checked={selectedIds.size === products.length && products.length > 0}
                        onChange={toggleSelectAll}
                        className="h-4 w-4 cursor-pointer accent-primary"
                      />
                    </th>
                    <th className="border-b border-border bg-background px-4 py-2 text-left text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                      Product
                    </th>
                    <th className="border-b border-border bg-background px-4 py-2 text-left text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                      SKU
                    </th>
                    <th className="border-b border-border bg-background px-4 py-2 text-right text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                      Price
                    </th>
                    <th className="border-b border-border bg-background px-4 py-2 text-center text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                      Stock
                    </th>
                    <th className="border-b border-border bg-background px-4 py-2 text-left text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                      Category
                    </th>
                    <th className="border-b border-border bg-background px-4 py-2 text-center text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                      Status
                    </th>
                    <th className="w-10 border-b border-border bg-background px-4 py-2" />
                  </tr>
                </thead>
                <tbody>
                  {products.map((product) => {
                    const margin = getMarginPct(product);
                    const mrpNum = product.mrp ? Number(product.mrp) : null;
                    const priceNum = Number(product.price);
                    const hasDiscount = mrpNum !== null && mrpNum > priceNum;

                    return (
                      <tr
                        key={product.id}
                        onClick={() => router.push(`/products/${product.id}`)}
                        className="group cursor-pointer transition-colors duration-100 hover:bg-[#fafaff]"
                      >
                        {/* Checkbox */}
                        <td
                          className="border-b border-[#f7f7f7] px-4 py-2 align-middle"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <input
                            type="checkbox"
                            checked={selectedIds.has(product.id)}
                            onChange={() => toggleSelect(product.id)}
                            className="h-4 w-4 cursor-pointer accent-primary"
                          />
                        </td>

                        {/* Product: Thumbnail + Name + Brand */}
                        <td className="border-b border-[#f7f7f7] px-4 py-2 align-middle">
                          <div className="flex items-center gap-2.5">
                            <div
                              className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border bg-[#f5f5f5]"
                            >
                              {product.images && product.images.length > 0 ? (
                                <img
                                  src={product.images[0]}
                                  alt={product.name}
                                  className="h-full w-full object-cover"
                                />
                              ) : (
                                <Package className="h-4 w-4 text-text4" />
                              )}
                            </div>
                            <div>
                              <p className="text-[13px] font-semibold text-foreground">
                                {product.name}
                              </p>
                              {product.brand && (
                                <p className="text-[10px] text-text4">{product.brand}</p>
                              )}
                            </div>
                          </div>
                        </td>

                        {/* SKU */}
                        <td className="border-b border-[#f7f7f7] px-4 py-2 align-middle font-mono text-xs text-text4">
                          {product.sku}
                        </td>

                        {/* Price + MRP + Margin */}
                        <td className="border-b border-[#f7f7f7] px-4 py-2 align-middle text-right">
                          <div>
                            <p className="text-[13px] font-bold tabular-nums text-foreground">
                              {formatCurrency(priceNum)}
                            </p>
                            {hasDiscount && (
                              <p className="text-[10px] tabular-nums text-text4 line-through">
                                {formatCurrency(mrpNum)}
                              </p>
                            )}
                            {margin !== null && (
                              <p className={`text-[10px] font-semibold tabular-nums ${margin >= 0 ? "text-green" : "text-red"}`}>
                                {margin >= 0 ? "+" : ""}{margin}% margin
                              </p>
                            )}
                          </div>
                        </td>

                        {/* Stock Status */}
                        <td className="border-b border-[#f7f7f7] px-4 py-2 align-middle text-center">
                          {product.isActive ? (
                            <span className="inline-flex rounded-full bg-[#d1fae5] px-2 py-0.5 text-[10px] font-medium text-[#065f46]">
                              In Stock
                            </span>
                          ) : (
                            <span className="text-[10px] text-text4">&mdash;</span>
                          )}
                        </td>

                        {/* Category */}
                        <td className="border-b border-[#f7f7f7] px-4 py-2 align-middle">
                          {product.category ? (
                            <span className="inline-flex rounded bg-background px-2 py-0.5 text-[10px] font-medium text-text3">
                              {product.category}
                            </span>
                          ) : (
                            <span className="text-[10px] text-text4">&mdash;</span>
                          )}
                        </td>

                        {/* Status toggle */}
                        <td
                          className="border-b border-[#f7f7f7] px-4 py-2 align-middle text-center"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {canEdit ? (
                            <button
                              onClick={() => handleToggleActive(product.id, product.isActive)}
                              className="inline-flex items-center gap-1.5"
                            >
                              <div
                                className={`relative h-4 w-7 rounded-full transition-colors duration-150 ${
                                  product.isActive ? "bg-green" : "bg-text4/30"
                                }`}
                              >
                                <div
                                  className={`absolute top-0.5 h-3 w-3 rounded-full bg-white shadow-sm transition-transform duration-150 ${
                                    product.isActive ? "translate-x-3.5" : "translate-x-0.5"
                                  }`}
                                />
                              </div>
                            </button>
                          ) : (
                            <span
                              className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-medium ${
                                product.isActive
                                  ? "bg-[#d1fae5] text-[#065f46]"
                                  : "bg-[#fef2f2] text-[#991b1b]"
                              }`}
                            >
                              {product.isActive ? "Active" : "Inactive"}
                            </span>
                          )}
                        </td>

                        {/* Actions dropdown */}
                        <td
                          className="border-b border-[#f7f7f7] px-4 py-2 align-middle"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="relative" data-dropdown>
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                setOpenMenu(openMenu === product.id ? null : product.id);
                              }}
                              className="flex h-7 w-7 items-center justify-center rounded-md opacity-0 transition-opacity group-hover:opacity-100 hover:bg-background"
                            >
                              <MoreHorizontal className="h-4 w-4 text-text4" />
                            </button>
                            {openMenu === product.id && (
                              <div
                                className="absolute right-0 top-8 z-20 w-36 rounded-lg border border-border bg-card py-1 shadow-lg"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <button
                                  onClick={() => openEdit(product)}
                                  className="flex w-full items-center gap-2 px-3 py-1.5 text-[11px] text-foreground hover:bg-background"
                                >
                                  <Pencil className="h-3 w-3" />
                                  Edit
                                </button>
                                <button
                                  onClick={() => handleDuplicate(product.id)}
                                  className="flex w-full items-center gap-2 px-3 py-1.5 text-[11px] text-foreground hover:bg-background"
                                >
                                  <Copy className="h-3 w-3" />
                                  Duplicate
                                </button>
                                {canDelete && (
                                  <button
                                    onClick={() => {
                                      setDeleteId(product.id);
                                      setOpenMenu(null);
                                    }}
                                    className="flex w-full items-center gap-2 px-3 py-1.5 text-[11px] text-red hover:bg-background"
                                  >
                                    <Trash2 className="h-3 w-3" />
                                    Delete
                                  </button>
                                )}
                              </div>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Pagination */}
            {totalPages > 1 && (
              <div className="flex items-center justify-between border-t border-border px-4 py-3">
                <p className="text-[10px] text-text4">
                  Page {page} of {totalPages} ({total} products)
                </p>
                <div className="flex items-center gap-1">
                  <button
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    disabled={page === 1}
                    className="flex h-7 w-7 items-center justify-center rounded border border-border2 hover:bg-background disabled:opacity-40"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                  </button>
                  <button
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    disabled={page === totalPages}
                    className="flex h-7 w-7 items-center justify-center rounded border border-border2 hover:bg-background disabled:opacity-40"
                  >
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* Create/Edit Modal — Multi-tab */}
      {showModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="flex w-full max-w-2xl flex-col rounded-xl border border-border bg-card shadow-xl" style={{ maxHeight: "85vh" }}>
            {/* Modal Header */}
            <div className="flex items-center justify-between border-b border-border px-6 py-4">
              <h2 className="text-[13px] font-semibold">
                {editingId ? "Edit Product" : "Add Product"}
              </h2>
              <button
                onClick={() => setShowModal(false)}
                className="flex h-7 w-7 items-center justify-center rounded-md hover:bg-background"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Tabs */}
            <div className="flex border-b border-border px-6">
              {(["details", "pricing", "shipping", "media"] as const).map((tab) => (
                <button
                  key={tab}
                  onClick={() => setModalTab(tab)}
                  className={`px-3 py-2 text-[11px] font-semibold capitalize transition-colors ${
                    modalTab === tab
                      ? "border-b-2 border-primary text-primary"
                      : "text-text4 hover:text-foreground"
                  }`}
                >
                  {tab}
                </button>
              ))}
            </div>

            {/* Tab Content */}
            <form onSubmit={handleSave} className="flex flex-1 flex-col overflow-hidden">
              <div className="flex-1 overflow-y-auto p-6">
                {/* Tab 1: Details */}
                {modalTab === "details" && (
                  <div className="space-y-4">
                    <div className="grid gap-4 sm:grid-cols-2">
                      <div>
                        <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                          Product Name
                        </label>
                        <input
                          type="text"
                          required
                          value={form.name}
                          onChange={(e) => setForm({ ...form, name: e.target.value })}
                          className="mt-1 h-9 w-full rounded-md border border-border bg-background px-3 text-[13px] outline-none focus:ring-2 focus:ring-ring"
                          placeholder="e.g. Blue T-Shirt"
                        />
                      </div>
                      <div>
                        <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                          SKU
                        </label>
                        <input
                          type="text"
                          required
                          value={form.sku}
                          onChange={(e) => setForm({ ...form, sku: e.target.value })}
                          className="mt-1 h-9 w-full rounded-md border border-border bg-background px-3 text-[13px] outline-none focus:ring-2 focus:ring-ring"
                          placeholder="e.g. BTS-001"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                        Description
                      </label>
                      <textarea
                        value={form.description}
                        onChange={(e) => setForm({ ...form, description: e.target.value })}
                        rows={3}
                        className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-[13px] leading-[1.5] outline-none focus:ring-2 focus:ring-ring"
                        placeholder="Full product description..."
                      />
                    </div>
                    <div>
                      <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                        Short Description
                      </label>
                      <input
                        type="text"
                        value={form.shortDescription}
                        onChange={(e) => setForm({ ...form, shortDescription: e.target.value })}
                        className="mt-1 h-9 w-full rounded-md border border-border bg-background px-3 text-[13px] outline-none focus:ring-2 focus:ring-ring"
                        placeholder="Brief one-liner..."
                      />
                    </div>
                    <div className="grid gap-4 sm:grid-cols-3">
                      <div>
                        <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                          Category
                        </label>
                        <input
                          type="text"
                          value={form.category}
                          onChange={(e) => setForm({ ...form, category: e.target.value })}
                          className="mt-1 h-9 w-full rounded-md border border-border bg-background px-3 text-[13px] outline-none focus:ring-2 focus:ring-ring"
                          placeholder="e.g. Clothing"
                        />
                      </div>
                      <div>
                        <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                          Subcategory
                        </label>
                        <input
                          type="text"
                          value={form.subcategory}
                          onChange={(e) => setForm({ ...form, subcategory: e.target.value })}
                          className="mt-1 h-9 w-full rounded-md border border-border bg-background px-3 text-[13px] outline-none focus:ring-2 focus:ring-ring"
                          placeholder="e.g. T-Shirts"
                        />
                      </div>
                      <div>
                        <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                          Brand
                        </label>
                        <input
                          type="text"
                          value={form.brand}
                          onChange={(e) => setForm({ ...form, brand: e.target.value })}
                          className="mt-1 h-9 w-full rounded-md border border-border bg-background px-3 text-[13px] outline-none focus:ring-2 focus:ring-ring"
                          placeholder="e.g. Sellvio"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                        Tags
                      </label>
                      <input
                        type="text"
                        value={form.tags}
                        onChange={(e) => setForm({ ...form, tags: e.target.value })}
                        className="mt-1 h-9 w-full rounded-md border border-border bg-background px-3 text-[13px] outline-none focus:ring-2 focus:ring-ring"
                        placeholder="summer, cotton, bestseller"
                      />
                      <p className="mt-1 text-[10px] text-text4">Comma-separated</p>
                    </div>
                  </div>
                )}

                {/* Tab 2: Pricing */}
                {modalTab === "pricing" && (
                  <div className="space-y-4">
                    <div className="grid gap-4 sm:grid-cols-3">
                      <div>
                        <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                          Selling Price
                        </label>
                        <input
                          type="number"
                          required
                          step="0.01"
                          value={form.price}
                          onChange={(e) => setForm({ ...form, price: e.target.value })}
                          className="mt-1 h-9 w-full rounded-md border border-border bg-background px-3 text-[13px] tabular-nums outline-none focus:ring-2 focus:ring-ring"
                          placeholder="499"
                        />
                      </div>
                      <div>
                        <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                          MRP
                        </label>
                        <input
                          type="number"
                          step="0.01"
                          value={form.mrp}
                          onChange={(e) => setForm({ ...form, mrp: e.target.value })}
                          className="mt-1 h-9 w-full rounded-md border border-border bg-background px-3 text-[13px] tabular-nums outline-none focus:ring-2 focus:ring-ring"
                          placeholder="699"
                        />
                      </div>
                      <div>
                        <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                          Cost Price
                        </label>
                        <input
                          type="number"
                          step="0.01"
                          value={form.costPrice}
                          onChange={(e) => setForm({ ...form, costPrice: e.target.value })}
                          className="mt-1 h-9 w-full rounded-md border border-border bg-background px-3 text-[13px] tabular-nums outline-none focus:ring-2 focus:ring-ring"
                          placeholder="250"
                        />
                      </div>
                    </div>

                    {/* Calculated indicators */}
                    {(formDiscount !== null || formMargin !== null) && (
                      <div className="flex items-center gap-4 rounded-lg bg-background px-4 py-3">
                        {formDiscount !== null && (
                          <div>
                            <p className="text-[10px] text-text4">Discount</p>
                            <p className="text-[13px] font-bold tabular-nums text-primary">{formDiscount}%</p>
                          </div>
                        )}
                        {formMargin !== null && (
                          <div>
                            <p className="text-[10px] text-text4">Margin</p>
                            <p className={`text-[13px] font-bold tabular-nums ${formMargin >= 0 ? "text-green" : "text-red"}`}>
                              {formMargin}%
                            </p>
                          </div>
                        )}
                      </div>
                    )}

                    <div className="grid gap-4 sm:grid-cols-2">
                      <div>
                        <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                          GST Rate
                        </label>
                        <select
                          value={form.gstRate}
                          onChange={(e) => setForm({ ...form, gstRate: e.target.value })}
                          className="mt-1 h-9 w-full rounded-md border border-border bg-background px-3 text-[13px] outline-none focus:ring-2 focus:ring-ring"
                        >
                          <option value="0">0%</option>
                          <option value="5">5%</option>
                          <option value="12">12%</option>
                          <option value="18">18%</option>
                          <option value="28">28%</option>
                        </select>
                      </div>
                      <div>
                        <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                          HSN Code
                        </label>
                        <input
                          type="text"
                          value={form.hsnCode}
                          onChange={(e) => setForm({ ...form, hsnCode: e.target.value })}
                          className="mt-1 h-9 w-full rounded-md border border-border bg-background px-3 text-[13px] outline-none focus:ring-2 focus:ring-ring"
                          placeholder="61091000"
                        />
                      </div>
                    </div>
                  </div>
                )}

                {/* Tab 3: Shipping */}
                {modalTab === "shipping" && (
                  <div className="space-y-4">
                    <div className="max-w-[200px]">
                      <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                        Weight (kg)
                      </label>
                      <input
                        type="number"
                        step="0.01"
                        value={form.weight}
                        onChange={(e) => setForm({ ...form, weight: e.target.value })}
                        className="mt-1 h-9 w-full rounded-md border border-border bg-background px-3 text-[13px] tabular-nums outline-none focus:ring-2 focus:ring-ring"
                        placeholder="0.5"
                      />
                    </div>
                    <div className="grid gap-4 sm:grid-cols-3">
                      <div>
                        <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                          Length (cm)
                        </label>
                        <input
                          type="number"
                          step="0.1"
                          value={form.length}
                          onChange={(e) => setForm({ ...form, length: e.target.value })}
                          className="mt-1 h-9 w-full rounded-md border border-border bg-background px-3 text-[13px] tabular-nums outline-none focus:ring-2 focus:ring-ring"
                          placeholder="30"
                        />
                      </div>
                      <div>
                        <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                          Width (cm)
                        </label>
                        <input
                          type="number"
                          step="0.1"
                          value={form.width}
                          onChange={(e) => setForm({ ...form, width: e.target.value })}
                          className="mt-1 h-9 w-full rounded-md border border-border bg-background px-3 text-[13px] tabular-nums outline-none focus:ring-2 focus:ring-ring"
                          placeholder="20"
                        />
                      </div>
                      <div>
                        <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                          Height (cm)
                        </label>
                        <input
                          type="number"
                          step="0.1"
                          value={form.height}
                          onChange={(e) => setForm({ ...form, height: e.target.value })}
                          className="mt-1 h-9 w-full rounded-md border border-border bg-background px-3 text-[13px] tabular-nums outline-none focus:ring-2 focus:ring-ring"
                          placeholder="5"
                        />
                      </div>
                    </div>
                  </div>
                )}

                {/* Tab 4: Media */}
                {modalTab === "media" && (
                  <div className="space-y-4">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                        Product Images
                      </span>
                      <span className="text-[10px] text-text4">{modalImages.length}/10</span>
                    </div>

                    {modalImages.length > 0 && (
                      <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                        {modalImages.map((img, idx) => (
                          <div
                            key={idx}
                            className="group relative aspect-square overflow-hidden rounded-lg border border-border bg-background"
                          >
                            <img src={img} alt={`Upload ${idx + 1}`} className="h-full w-full object-cover" />
                            <button
                              type="button"
                              onClick={() => removeModalImage(idx)}
                              className="absolute right-1 top-1 flex h-5 w-5 items-center justify-center rounded-full bg-red/90 text-white opacity-0 transition-opacity group-hover:opacity-100"
                            >
                              <X className="h-3 w-3" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}

                    {modalImages.length < 10 && (
                      <button
                        type="button"
                        onClick={() => modalFileRef.current?.click()}
                        disabled={uploadingModalImage}
                        className="flex h-24 w-full items-center justify-center gap-2 rounded-lg border-2 border-dashed border-border text-xs font-medium text-text3 transition-colors hover:border-primary hover:bg-accent-bg hover:text-primary disabled:opacity-50"
                      >
                        {uploadingModalImage ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <Camera className="h-4 w-4" />
                        )}
                        {uploadingModalImage ? "Uploading..." : "Click to upload or drag & drop"}
                      </button>
                    )}
                    <p className="text-[10px] text-text4">Max 10 images. PNG, JPG up to 5MB each.</p>
                    <input
                      ref={modalFileRef}
                      type="file"
                      accept="image/*"
                      multiple
                      onChange={handleModalImageUpload}
                      className="hidden"
                    />
                  </div>
                )}

                {error && <p className="mt-4 text-xs text-red">{error}</p>}
              </div>

              {/* Modal Footer */}
              <div className="flex items-center justify-end gap-3 border-t border-border px-6 py-4">
                <button
                  type="button"
                  onClick={() => setShowModal(false)}
                  className="h-9 rounded-lg border border-border px-4 text-xs font-medium transition-colors hover:bg-background"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="flex h-9 items-center gap-2 rounded-lg bg-primary px-4 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
                >
                  {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  {editingId ? "Save Changes" : "Add Product"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete confirmation */}
      {deleteId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-sm rounded-xl border border-border bg-card p-6 shadow-xl">
            <h3 className="text-[13px] font-semibold">Delete product?</h3>
            <p className="mt-2 text-xs text-text3">
              This action cannot be undone. The product will be permanently removed from your catalog.
            </p>
            <div className="mt-6 flex items-center justify-end gap-3">
              <button
                onClick={() => setDeleteId(null)}
                className="h-9 rounded-lg border border-border px-4 text-xs font-medium transition-colors hover:bg-background"
              >
                Cancel
              </button>
              <button
                onClick={handleDelete}
                className="h-9 rounded-lg bg-red px-4 text-xs font-medium text-white transition-colors hover:bg-red/90"
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Bulk edit prices modal */}
      {showBulkPrices && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-2xl rounded-xl border border-border bg-card shadow-xl">
            <div className="flex items-center justify-between border-b border-border px-6 py-4">
              <div>
                <h2 className="text-[13px] font-semibold">Bulk Edit Prices</h2>
                <p className="mt-0.5 text-[10px] text-text4">
                  {bulkPriceEdits.length} product{bulkPriceEdits.length !== 1 ? "s" : ""} selected
                </p>
              </div>
              <button
                onClick={() => setShowBulkPrices(false)}
                className="flex h-7 w-7 items-center justify-center rounded-md hover:bg-background"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleBulkPrices}>
              <div className="max-h-[400px] overflow-y-auto">
                <table className="w-full text-sm">
                  <thead className="sticky top-0 bg-card">
                    <tr className="border-b border-border">
                      <th className="px-6 py-2.5 text-left text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                        Product
                      </th>
                      <th className="px-4 py-2.5 text-right text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                        Price
                      </th>
                      <th className="px-4 py-2.5 text-right text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                        MRP
                      </th>
                      <th className="px-4 py-2.5 text-right text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                        Cost Price
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {bulkPriceEdits.map((edit, idx) => (
                      <tr key={edit.productId} className="border-b border-border last:border-0">
                        <td className="px-6 py-2.5">
                          <p className="text-xs font-medium text-foreground">{edit.name}</p>
                          <p className="font-mono text-[10px] text-text4">{edit.sku}</p>
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            required
                            value={edit.price}
                            onChange={(e) => {
                              const updated = [...bulkPriceEdits];
                              updated[idx] = { ...edit, price: e.target.value };
                              setBulkPriceEdits(updated);
                            }}
                            className="h-8 w-24 rounded-md border border-border bg-background px-2 text-right text-xs tabular-nums outline-none focus:ring-2 focus:ring-ring"
                          />
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            value={edit.mrp}
                            onChange={(e) => {
                              const updated = [...bulkPriceEdits];
                              updated[idx] = { ...edit, mrp: e.target.value };
                              setBulkPriceEdits(updated);
                            }}
                            placeholder="-"
                            className="h-8 w-24 rounded-md border border-border bg-background px-2 text-right text-xs tabular-nums outline-none focus:ring-2 focus:ring-ring"
                          />
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            value={edit.costPrice}
                            onChange={(e) => {
                              const updated = [...bulkPriceEdits];
                              updated[idx] = { ...edit, costPrice: e.target.value };
                              setBulkPriceEdits(updated);
                            }}
                            placeholder="-"
                            className="h-8 w-24 rounded-md border border-border bg-background px-2 text-right text-xs tabular-nums outline-none focus:ring-2 focus:ring-ring"
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="flex items-center justify-end gap-3 border-t border-border px-6 py-4">
                <button
                  type="button"
                  onClick={() => setShowBulkPrices(false)}
                  className="h-9 rounded-lg border border-border px-4 text-xs font-medium transition-colors hover:bg-background"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={bulkPriceSaving}
                  className="flex h-9 items-center gap-2 rounded-lg bg-primary px-4 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
                >
                  {bulkPriceSaving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  Save All Prices
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
