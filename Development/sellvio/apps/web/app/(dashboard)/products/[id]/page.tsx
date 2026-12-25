"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { useParams, useRouter } from "next/navigation";
import { apiCall } from "@/lib/api";
import {
  ArrowLeft,
  Camera,
  ChevronDown,
  ChevronUp,
  Copy,
  Loader2,
  Package,
  Pencil,
  Plus,
  Trash2,
  X,
  Warehouse,
  Truck,
  Tag,
  Globe,
} from "lucide-react";
import { formatCurrency } from "@/lib/utils";
import { usePermissions } from "@/lib/permissions";
import { showToast } from "@/lib/toast";
import { BundleEditor } from "@/components/bundle-editor";

type Product = {
  id: string;
  name: string;
  sku: string;
  barcode: string | null;
  description: string | null;
  shortDescription: string | null;
  price: string;
  mrp: string | null;
  costPrice: string | null;
  gstRate: string;
  hsnCode: string | null;
  category: string | null;
  subcategory: string | null;
  brand: string | null;
  tags: string[];
  isActive: boolean;
  images: string[];
  weight: string | null;
  length: string | null;
  width: string | null;
  height: string | null;
  shopifyProductId: string | null;
  amazonAsin: string | null;
  flipkartListingId: string | null;
  meeshoProductId: string | null;
  ondcProductId: string | null;
  variants: Variant[];
  createdAt: string;
  updatedAt: string;
};

type Variant = {
  id: string;
  name: string;
  sku: string;
  price: string;
  weight: string | null;
  isActive: boolean;
  attributes: Record<string, string>;
};

type InventoryEntry = {
  warehouseId: string;
  warehouseName: string;
  quantity: number;
  reserved: number;
  buffer: number;
};

type VariantForm = {
  name: string;
  sku: string;
  price: string;
  weight: string;
  attributes: string;
};

const defaultVariantForm: VariantForm = {
  name: "",
  sku: "",
  price: "",
  weight: "",
  attributes: "",
};

export default function ProductDetailPage() {
  const params = useParams();
  const router = useRouter();
  const { hasPermission } = usePermissions();
  const canEdit = hasPermission("products.update");
  const canDelete = hasPermission("products.delete");

  const productId = params.id as string;

  const [product, setProduct] = useState<Product | null>(null);
  const [inventory, setInventory] = useState<InventoryEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  // Image management
  const [uploadingImage, setUploadingImage] = useState(false);
  const [previewImage, setPreviewImage] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Variant management
  const [showVariantForm, setShowVariantForm] = useState(false);
  const [variantForm, setVariantForm] = useState<VariantForm>(defaultVariantForm);
  const [editingVariantId, setEditingVariantId] = useState<string | null>(null);
  const [savingVariant, setSavingVariant] = useState(false);

  // Delete confirmation
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [duplicating, setDuplicating] = useState(false);

  const fetchProduct = useCallback(async () => {
    setLoading(true);
    try {
      const p = new URLSearchParams();
      p.set("input", JSON.stringify({ id: productId }));
      const data = await apiCall(`products.getById?${p}`);
      if (data?.json) {
        setProduct(data.json);
      } else {
        setError("Product not found");
      }
    } catch {
      showToast("Failed to load product", "error");
      setError("Failed to load product");
    }
    setLoading(false);
  }, [productId]);

  const fetchInventory = useCallback(async () => {
    try {
      const p = new URLSearchParams();
      p.set("input", JSON.stringify({ productId }));
      // API name is byWarehouse: stock rows per warehouse for one product
      const data = await apiCall(`inventory.byWarehouse?${p}`);
      if (data?.json) {
        setInventory(data.json);
      }
    } catch {
      showToast("Failed to load inventory", "error");
    }
  }, [productId]);

  useEffect(() => {
    fetchProduct();
    fetchInventory();
  }, [fetchProduct, fetchInventory]);

  // Image upload
  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || !product) return;

    const currentCount = product.images?.length || 0;
    const maxUpload = 10 - currentCount;
    if (maxUpload <= 0) return;

    setUploadingImage(true);
    try {
      const filesToUpload = Array.from(files).slice(0, maxUpload);
      for (const file of filesToUpload) {
        const reader = new FileReader();
        const base64 = await new Promise<string>((resolve) => {
          reader.onload = () => resolve(reader.result as string);
          reader.readAsDataURL(file);
        });

        await apiCall("products.uploadImage", {
          method: "POST",
          body: JSON.stringify({ id: productId, image: base64 }),
        });
      }
      await fetchProduct();
    } catch {
      showToast("Failed to upload image", "error");
    }
    setUploadingImage(false);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const handleRemoveImage = async (imageUrl: string) => {
    if (!product) return;
    try {
      await apiCall("products.removeImage", {
        method: "POST",
        body: JSON.stringify({ id: productId, imageUrl }),
      });
      await fetchProduct();
    } catch {
      showToast("Failed to remove image", "error");
    }
  };

  const handleReorderImage = async (index: number, direction: "up" | "down") => {
    if (!product) return;
    const images = [...product.images];
    const newIndex = direction === "up" ? index - 1 : index + 1;
    if (newIndex < 0 || newIndex >= images.length) return;
    [images[index]!, images[newIndex]!] = [images[newIndex]!, images[index]!];
    try {
      await apiCall("products.update", {
        method: "POST",
        body: JSON.stringify({ id: productId, images }),
      });
      await fetchProduct();
    } catch {
      showToast("Failed to reorder image", "error");
    }
  };

  // Toggle active
  const handleToggleActive = async () => {
    if (!product) return;
    try {
      await apiCall("products.update", {
        method: "POST",
        body: JSON.stringify({ id: productId, isActive: !product.isActive }),
      });
      await fetchProduct();
    } catch {
      showToast("Failed to toggle product status", "error");
    }
  };

  // Duplicate
  const handleDuplicate = async () => {
    if (!product) return;
    setDuplicating(true);
    try {
      const data = await apiCall("products.duplicate", {
        method: "POST",
        body: JSON.stringify({ id: productId }),
      });
      if (data?.json?.id) {
        router.push(`/products/${data.json.id}`);
      }
    } catch {
      showToast("Failed to duplicate product", "error");
    }
    setDuplicating(false);
  };

  // Delete
  const handleDelete = async () => {
    try {
      await apiCall("products.delete", {
        method: "POST",
        body: JSON.stringify({ id: productId }),
      });
      router.push("/products");
    } catch {
      showToast("Failed to delete product", "error");
    }
  };

  // Variant save
  const handleSaveVariant = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!product) return;
    setSavingVariant(true);
    try {
      // Parse attributes from "Color:Blue, Size:XL" format
      const attrPairs = variantForm.attributes
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const attributes: Record<string, string> = {};
      for (const pair of attrPairs) {
        const [key, val] = pair.split(":").map((s) => s.trim());
        if (key && val) attributes[key] = val;
      }

      const payload = {
        productId,
        name: variantForm.name,
        sku: variantForm.sku,
        price: variantForm.price,
        weight: variantForm.weight || undefined,
        attributes,
      };

      if (editingVariantId) {
        await apiCall("products.updateVariant", {
          method: "POST",
          body: JSON.stringify({ id: editingVariantId, ...payload }),
        });
      } else {
        await apiCall("products.createVariant", {
          method: "POST",
          body: JSON.stringify(payload),
        });
      }
      setShowVariantForm(false);
      setVariantForm(defaultVariantForm);
      setEditingVariantId(null);
      await fetchProduct();
    } catch {
      showToast("Failed to save variant", "error");
    }
    setSavingVariant(false);
  };

  const handleDeleteVariant = async (variantId: string) => {
    try {
      await apiCall("products.deleteVariant", {
        method: "POST",
        body: JSON.stringify({ id: variantId }),
      });
      await fetchProduct();
    } catch {
      showToast("Failed to delete variant", "error");
    }
  };

  const openEditVariant = (variant: Variant) => {
    const attrStr = Object.entries(variant.attributes || {})
      .map(([k, v]) => `${k}:${v}`)
      .join(", ");
    setVariantForm({
      name: variant.name,
      sku: variant.sku,
      price: variant.price,
      weight: variant.weight || "",
      attributes: attrStr,
    });
    setEditingVariantId(variant.id);
    setShowVariantForm(true);
  };

  // Computed values
  const price = product ? Number(product.price) : 0;
  const mrp = product?.mrp ? Number(product.mrp) : null;
  const costPrice = product?.costPrice ? Number(product.costPrice) : null;
  const discountPct = mrp && mrp > price ? Math.round(((mrp - price) / mrp) * 100) : null;
  const marginPct = costPrice !== null && price > 0 ? Math.round(((price - costPrice) / price) * 100) : null;

  // Channel sync indicators
  const channels = product
    ? [
        { name: "Shopify", connected: !!product.shopifyProductId, color: "#96bf48" },
        { name: "Amazon", connected: !!product.amazonAsin, color: "#ff9900" },
        { name: "Flipkart", connected: !!product.flipkartListingId, color: "#2874f0" },
        { name: "Meesho", connected: !!product.meeshoProductId, color: "#e91e63" },
        { name: "ONDC", connected: !!product.ondcProductId, color: "#1a73e8" },
      ]
    : [];

  if (loading) {
    return (
      <div className="flex items-center justify-center py-24">
        <Loader2 className="h-5 w-5 animate-spin text-text4" />
      </div>
    );
  }

  if (error || !product) {
    return (
      <div className="flex flex-col items-center justify-center py-24 text-center">
        <div className="flex h-12 w-12 items-center justify-center rounded-full bg-background">
          <Package className="h-5 w-5 text-text4" />
        </div>
        <p className="mt-4 text-[13px] font-semibold text-foreground">{error || "Product not found"}</p>
        <button
          onClick={() => router.push("/products")}
          className="mt-4 flex items-center gap-1 text-xs font-medium text-primary hover:underline"
        >
          <ArrowLeft className="h-3 w-3" />
          Back to Products
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center gap-3">
        <button
          onClick={() => router.push("/products")}
          className="flex h-8 items-center gap-1 rounded-md border border-border2 px-2 text-xs font-medium text-text3 transition-colors hover:bg-background hover:text-foreground"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Products
        </button>
        <h1 className="flex-1 text-[16px] font-bold leading-[1.2] tracking-[-0.01em] text-foreground">
          {product.name}
        </h1>
        <div className="flex items-center gap-2">
          {canEdit && (
            <button
              onClick={() => router.push(`/products?edit=${product.id}`)}
              className="flex h-8 items-center gap-1.5 rounded-md border border-border2 px-3 text-[11px] font-semibold text-text2 transition-colors hover:bg-background"
            >
              <Pencil className="h-3 w-3" />
              Edit
            </button>
          )}
          <button
            onClick={handleDuplicate}
            disabled={duplicating}
            className="flex h-8 items-center gap-1.5 rounded-md border border-border2 px-3 text-[11px] font-semibold text-text2 transition-colors hover:bg-background disabled:opacity-50"
          >
            {duplicating ? <Loader2 className="h-3 w-3 animate-spin" /> : <Copy className="h-3 w-3" />}
            Duplicate
          </button>
          {canDelete && (
            <button
              onClick={() => setShowDeleteConfirm(true)}
              className="flex h-8 items-center gap-1.5 rounded-md border border-red/30 px-3 text-[11px] font-semibold text-red transition-colors hover:bg-red/5"
            >
              <Trash2 className="h-3 w-3" />
              Delete
            </button>
          )}
        </div>
      </div>

      {/* Two column layout */}
      <div className="grid gap-6 lg:grid-cols-[380px_1fr]">
        {/* Left Column: Image Gallery */}
        <div className="space-y-4">
          <div className="rounded-xl border border-border bg-card p-4">
            <div className="mb-3 flex items-center justify-between">
              <span className="text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                Images
              </span>
              <span className="text-[10px] text-text4">
                {product.images?.length || 0}/10
              </span>
            </div>

            {product.images && product.images.length > 0 ? (
              <div className="grid grid-cols-2 gap-2">
                {product.images.map((img, idx) => (
                  <div
                    key={idx}
                    className="group relative aspect-square cursor-pointer overflow-hidden rounded-lg border border-border bg-background"
                    onClick={() => setPreviewImage(img)}
                  >
                    <img
                      src={img}
                      alt={`${product.name} ${idx + 1}`}
                      className="h-full w-full object-cover"
                    />
                    {/* Hover overlay */}
                    <div className="absolute inset-0 flex items-start justify-end gap-1 bg-black/0 p-1.5 opacity-0 transition-opacity duration-150 group-hover:bg-black/20 group-hover:opacity-100">
                      {idx > 0 && (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            handleReorderImage(idx, "up");
                          }}
                          className="flex h-6 w-6 items-center justify-center rounded bg-white/90 text-foreground shadow-sm transition-colors hover:bg-white"
                        >
                          <ChevronUp className="h-3 w-3" />
                        </button>
                      )}
                      {idx < product.images.length - 1 && (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            handleReorderImage(idx, "down");
                          }}
                          className="flex h-6 w-6 items-center justify-center rounded bg-white/90 text-foreground shadow-sm transition-colors hover:bg-white"
                        >
                          <ChevronDown className="h-3 w-3" />
                        </button>
                      )}
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          handleRemoveImage(img);
                        }}
                        className="flex h-6 w-6 items-center justify-center rounded bg-red/90 text-white shadow-sm transition-colors hover:bg-red"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="flex flex-col items-center justify-center rounded-lg border-2 border-dashed border-border py-10 text-center">
                <Camera className="h-8 w-8 text-text4" />
                <p className="mt-2 text-xs font-medium text-text3">Add product images</p>
                <p className="mt-0.5 text-[10px] text-text4">PNG, JPG up to 5MB each</p>
              </div>
            )}

            {/* Upload button */}
            {(product.images?.length || 0) < 10 && (
              <button
                onClick={() => fileInputRef.current?.click()}
                disabled={uploadingImage}
                className="mt-3 flex h-9 w-full items-center justify-center gap-2 rounded-lg border border-dashed border-border text-xs font-medium text-text3 transition-colors hover:border-primary hover:bg-accent-bg hover:text-primary disabled:opacity-50"
              >
                {uploadingImage ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Plus className="h-3.5 w-3.5" />
                )}
                {uploadingImage ? "Uploading..." : "Upload Image"}
              </button>
            )}
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              multiple
              onChange={handleImageUpload}
              className="hidden"
            />
          </div>
        </div>

        {/* Right Column: Product Details */}
        <div className="space-y-4">
          {/* Section 1: Basic Info */}
          <div className="rounded-xl border border-border bg-card p-4">
            <div className="mb-3 flex items-center justify-between">
              <span className="text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                Basic Info
              </span>
              {canEdit && (
                <button
                  onClick={handleToggleActive}
                  className="flex items-center gap-2"
                >
                  <span className="text-[10px] font-medium text-text4">
                    {product.isActive ? "Active" : "Inactive"}
                  </span>
                  <div
                    className={`relative h-5 w-9 rounded-full transition-colors duration-150 ${
                      product.isActive ? "bg-green" : "bg-text4/30"
                    }`}
                  >
                    <div
                      className={`absolute top-0.5 h-4 w-4 rounded-full bg-white shadow-sm transition-transform duration-150 ${
                        product.isActive ? "translate-x-4" : "translate-x-0.5"
                      }`}
                    />
                  </div>
                </button>
              )}
            </div>

            <div className="space-y-3">
              <div>
                <p className="text-[18px] font-bold leading-[1.2] text-foreground">{product.name}</p>
                <p className="mt-1 font-mono text-xs text-text4">{product.sku}</p>
              </div>

              {(product.brand || product.category) && (
                <div className="flex flex-wrap items-center gap-2 text-[13px] font-medium text-text2">
                  {product.brand && <span>{product.brand}</span>}
                  {product.brand && product.category && <span className="text-text4">/</span>}
                  {product.category && <span>{product.category}</span>}
                  {product.subcategory && (
                    <>
                      <span className="text-text4">/</span>
                      <span>{product.subcategory}</span>
                    </>
                  )}
                </div>
              )}

              {product.description && (
                <p className="text-[13px] leading-[1.5] text-text3">{product.description}</p>
              )}

              {product.tags && product.tags.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {product.tags.map((tag, idx) => (
                    <span
                      key={idx}
                      className="inline-flex items-center gap-1 rounded-full bg-accent-bg px-2.5 py-0.5 text-[10px] font-semibold text-primary"
                    >
                      <Tag className="h-2.5 w-2.5" />
                      {tag}
                    </span>
                  ))}
                </div>
              )}

              {product.barcode && (
                <div className="flex items-center gap-2">
                  <span className="text-[10px] font-medium uppercase tracking-[0.05em] text-text4">Barcode</span>
                  <span className="font-mono text-xs text-text3">{product.barcode}</span>
                </div>
              )}
            </div>
          </div>

          {/* Section 2: Pricing */}
          <div className="rounded-xl border border-border bg-card p-4">
            <span className="text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
              Pricing
            </span>
            <div className="mt-3 grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-3">
              <div>
                <p className="text-[10px] text-text4">Selling Price</p>
                <p className="text-[16px] font-bold tabular-nums text-foreground">
                  {formatCurrency(price)}
                </p>
              </div>
              <div>
                <p className="text-[10px] text-text4">MRP</p>
                <div className="flex items-baseline gap-1.5">
                  <p className={`text-[13px] font-medium tabular-nums ${mrp && mrp > price ? "text-text4 line-through" : "text-foreground"}`}>
                    {mrp ? formatCurrency(mrp) : "--"}
                  </p>
                  {discountPct && (
                    <span className="rounded bg-green/10 px-1.5 py-0.5 text-[10px] font-bold tabular-nums text-green">
                      -{discountPct}%
                    </span>
                  )}
                </div>
              </div>
              <div>
                <p className="text-[10px] text-text4">Cost Price</p>
                <p className="text-[13px] font-medium tabular-nums text-foreground">
                  {costPrice !== null ? formatCurrency(costPrice) : "--"}
                </p>
              </div>
              <div>
                <p className="text-[10px] text-text4">Margin</p>
                <p className={`text-[13px] font-bold tabular-nums ${marginPct !== null ? (marginPct >= 0 ? "text-green" : "text-red") : "text-text4"}`}>
                  {marginPct !== null ? `${marginPct}%` : "--"}
                </p>
              </div>
              <div>
                <p className="text-[10px] text-text4">GST Rate</p>
                <p className="text-[13px] font-medium tabular-nums text-foreground">
                  {product.gstRate}%
                </p>
              </div>
              <div>
                <p className="text-[10px] text-text4">HSN Code</p>
                <p className="font-mono text-[13px] font-medium text-foreground">
                  {product.hsnCode || "--"}
                </p>
              </div>
            </div>
          </div>

          {/* Section 3: Shipping */}
          <div className="rounded-xl border border-border bg-card p-4">
            <div className="mb-3 flex items-center gap-1.5">
              <Truck className="h-3.5 w-3.5 text-text4" />
              <span className="text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                Shipping
              </span>
            </div>
            <div className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4">
              <div>
                <p className="text-[10px] text-text4">Weight</p>
                <p className="text-[13px] font-medium tabular-nums text-foreground">
                  {product.weight ? `${product.weight} kg` : "--"}
                </p>
              </div>
              <div>
                <p className="text-[10px] text-text4">Length</p>
                <p className="text-[13px] font-medium tabular-nums text-foreground">
                  {product.length ? `${product.length} cm` : "--"}
                </p>
              </div>
              <div>
                <p className="text-[10px] text-text4">Width</p>
                <p className="text-[13px] font-medium tabular-nums text-foreground">
                  {product.width ? `${product.width} cm` : "--"}
                </p>
              </div>
              <div>
                <p className="text-[10px] text-text4">Height</p>
                <p className="text-[13px] font-medium tabular-nums text-foreground">
                  {product.height ? `${product.height} cm` : "--"}
                </p>
              </div>
            </div>
          </div>

          {/* Section 4: Variants */}
          {(product.variants?.length > 0 || canEdit) && (
            <div className="rounded-xl border border-border bg-card p-4">
              <div className="mb-3 flex items-center justify-between">
                <span className="text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                  Variants ({product.variants?.length || 0})
                </span>
                {canEdit && (
                  <button
                    onClick={() => {
                      setVariantForm(defaultVariantForm);
                      setEditingVariantId(null);
                      setShowVariantForm(true);
                    }}
                    className="flex h-7 items-center gap-1 rounded-md border border-border2 px-2 text-[10px] font-semibold text-text2 transition-colors hover:bg-background"
                  >
                    <Plus className="h-3 w-3" />
                    Add Variant
                  </button>
                )}
              </div>

              {product.variants && product.variants.length > 0 ? (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-border">
                        <th className="py-2 pr-4 text-left text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                          Name
                        </th>
                        <th className="py-2 pr-4 text-left text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                          SKU
                        </th>
                        <th className="py-2 pr-4 text-right text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                          Price
                        </th>
                        <th className="py-2 pr-4 text-left text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                          Weight
                        </th>
                        <th className="py-2 pr-4 text-left text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                          Attributes
                        </th>
                        <th className="py-2 text-center text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                          Status
                        </th>
                        <th className="w-16 py-2" />
                      </tr>
                    </thead>
                    <tbody>
                      {product.variants.map((variant) => (
                        <tr
                          key={variant.id}
                          className="group border-b border-border last:border-0"
                        >
                          <td className="py-2.5 pr-4 text-[13px] font-semibold text-foreground">
                            {variant.name}
                          </td>
                          <td className="py-2.5 pr-4 font-mono text-xs text-text4">
                            {variant.sku}
                          </td>
                          <td className="py-2.5 pr-4 text-right text-[13px] font-medium tabular-nums text-foreground">
                            {formatCurrency(Number(variant.price))}
                          </td>
                          <td className="py-2.5 pr-4 text-xs tabular-nums text-text3">
                            {variant.weight ? `${variant.weight} kg` : "--"}
                          </td>
                          <td className="py-2.5 pr-4">
                            <div className="flex flex-wrap gap-1">
                              {Object.entries(variant.attributes || {}).map(([key, val]) => (
                                <span
                                  key={key}
                                  className="inline-flex rounded bg-background px-1.5 py-0.5 text-[10px] font-medium text-text3"
                                >
                                  {key}: {val}
                                </span>
                              ))}
                            </div>
                          </td>
                          <td className="py-2.5 text-center">
                            <span
                              className={`inline-flex rounded-full px-2 py-0.5 text-[10px] font-medium ${
                                variant.isActive
                                  ? "bg-[#d1fae5] text-[#065f46]"
                                  : "bg-[#fef2f2] text-[#991b1b]"
                              }`}
                            >
                              {variant.isActive ? "Active" : "Inactive"}
                            </span>
                          </td>
                          <td className="py-2.5">
                            <div className="flex items-center justify-end gap-1 opacity-0 transition-opacity group-hover:opacity-100">
                              {canEdit && (
                                <button
                                  onClick={() => openEditVariant(variant)}
                                  className="flex h-6 w-6 items-center justify-center rounded hover:bg-background"
                                >
                                  <Pencil className="h-3 w-3 text-text4" />
                                </button>
                              )}
                              {canDelete && (
                                <button
                                  onClick={() => handleDeleteVariant(variant.id)}
                                  className="flex h-6 w-6 items-center justify-center rounded hover:bg-red/5"
                                >
                                  <Trash2 className="h-3 w-3 text-red" />
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="py-4 text-center text-xs text-text4">No variants yet</p>
              )}
            </div>
          )}

          {/* Section 5: Channel Sync Status */}
          <div className="rounded-xl border border-border bg-card p-4">
            <div className="mb-3 flex items-center gap-1.5">
              <Globe className="h-3.5 w-3.5 text-text4" />
              <span className="text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                Channel Sync
              </span>
            </div>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
              {channels.map((ch) => (
                <div
                  key={ch.name}
                  className="flex items-center gap-2 rounded-lg border border-border px-3 py-2"
                >
                  <span
                    className={`block h-2 w-2 rounded-full ${ch.connected ? "" : "opacity-30"}`}
                    style={{ backgroundColor: ch.connected ? ch.color : "#9ca3af" }}
                  />
                  <span className={`text-xs font-medium ${ch.connected ? "text-foreground" : "text-text4"}`}>
                    {ch.name}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Section 6: Inventory */}
          <div className="rounded-xl border border-border bg-card p-4">
            <div className="mb-3 flex items-center gap-1.5">
              <Warehouse className="h-3.5 w-3.5 text-text4" />
              <span className="text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                Inventory
              </span>
            </div>
            {inventory.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-border">
                      <th className="py-2 pr-4 text-left text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                        Warehouse
                      </th>
                      <th className="py-2 pr-4 text-right text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                        Quantity
                      </th>
                      <th className="py-2 pr-4 text-right text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                        Reserved
                      </th>
                      <th className="py-2 text-right text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                        Buffer
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {inventory.map((inv) => (
                      <tr
                        key={inv.warehouseId}
                        className="border-b border-border last:border-0"
                      >
                        <td className="py-2.5 pr-4 text-[13px] font-medium text-foreground">
                          {inv.warehouseName}
                        </td>
                        <td className="py-2.5 pr-4 text-right text-[13px] font-medium tabular-nums text-foreground">
                          {inv.quantity}
                        </td>
                        <td className="py-2.5 pr-4 text-right text-[13px] tabular-nums text-text3">
                          {inv.reserved}
                        </td>
                        <td className="py-2.5 text-right text-[13px] tabular-nums text-text3">
                          {inv.buffer}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="py-4 text-center text-xs text-text4">No inventory data available</p>
            )}
          </div>
        </div>
      </div>

      {/* Image preview modal */}
      {previewImage && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
          onClick={() => setPreviewImage(null)}
        >
          <div className="relative max-h-[80vh] max-w-[80vw]">
            <button
              onClick={() => setPreviewImage(null)}
              className="absolute -right-2 -top-2 flex h-8 w-8 items-center justify-center rounded-full bg-card shadow-lg"
            >
              <X className="h-4 w-4" />
            </button>
            <img
              src={previewImage}
              alt="Preview"
              className="max-h-[80vh] max-w-[80vw] rounded-lg object-contain"
              onClick={(e) => e.stopPropagation()}
            />
          </div>
        </div>
      )}

      {/* Variant form modal */}
      {showVariantForm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-md rounded-xl border border-border bg-card shadow-xl">
            <div className="flex items-center justify-between border-b border-border px-6 py-4">
              <h2 className="text-[13px] font-semibold">
                {editingVariantId ? "Edit Variant" : "Add Variant"}
              </h2>
              <button
                onClick={() => {
                  setShowVariantForm(false);
                  setEditingVariantId(null);
                }}
                className="flex h-7 w-7 items-center justify-center rounded-md hover:bg-background"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleSaveVariant} className="space-y-4 p-6">
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                    Variant Name
                  </label>
                  <input
                    type="text"
                    required
                    value={variantForm.name}
                    onChange={(e) => setVariantForm({ ...variantForm, name: e.target.value })}
                    className="mt-1 h-9 w-full rounded-md border border-border bg-background px-3 text-[13px] outline-none focus:ring-2 focus:ring-ring"
                    placeholder="e.g. Blue / XL"
                  />
                </div>
                <div>
                  <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                    SKU
                  </label>
                  <input
                    type="text"
                    required
                    value={variantForm.sku}
                    onChange={(e) => setVariantForm({ ...variantForm, sku: e.target.value })}
                    className="mt-1 h-9 w-full rounded-md border border-border bg-background px-3 text-[13px] outline-none focus:ring-2 focus:ring-ring"
                    placeholder="e.g. BTS-001-BL-XL"
                  />
                </div>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                    Price
                  </label>
                  <input
                    type="number"
                    required
                    step="0.01"
                    value={variantForm.price}
                    onChange={(e) => setVariantForm({ ...variantForm, price: e.target.value })}
                    className="mt-1 h-9 w-full rounded-md border border-border bg-background px-3 text-[13px] tabular-nums outline-none focus:ring-2 focus:ring-ring"
                    placeholder="499"
                  />
                </div>
                <div>
                  <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                    Weight (kg)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    value={variantForm.weight}
                    onChange={(e) => setVariantForm({ ...variantForm, weight: e.target.value })}
                    className="mt-1 h-9 w-full rounded-md border border-border bg-background px-3 text-[13px] tabular-nums outline-none focus:ring-2 focus:ring-ring"
                    placeholder="0.5"
                  />
                </div>
              </div>
              <div>
                <label className="text-[10px] font-medium uppercase tracking-[0.05em] text-text4">
                  Attributes
                </label>
                <input
                  type="text"
                  value={variantForm.attributes}
                  onChange={(e) => setVariantForm({ ...variantForm, attributes: e.target.value })}
                  className="mt-1 h-9 w-full rounded-md border border-border bg-background px-3 text-[13px] outline-none focus:ring-2 focus:ring-ring"
                  placeholder="Color:Blue, Size:XL"
                />
                <p className="mt-1 text-[10px] text-text4">Comma-separated key:value pairs</p>
              </div>
              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setShowVariantForm(false);
                    setEditingVariantId(null);
                  }}
                  className="h-9 rounded-lg border border-border px-4 text-xs font-medium transition-colors hover:bg-background"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingVariant}
                  className="flex h-9 items-center gap-2 rounded-lg bg-primary px-4 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
                >
                  {savingVariant && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  {editingVariantId ? "Save" : "Add Variant"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete confirmation */}
      <BundleEditor productId={productId} />

      {showDeleteConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-sm rounded-xl border border-border bg-card p-6 shadow-xl">
            <h3 className="text-[13px] font-semibold">Delete product?</h3>
            <p className="mt-2 text-xs text-text3">
              This action cannot be undone. &ldquo;{product.name}&rdquo; will be permanently removed
              from your catalog along with its variants.
            </p>
            <div className="mt-6 flex items-center justify-end gap-3">
              <button
                onClick={() => setShowDeleteConfirm(false)}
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
    </div>
  );
}
