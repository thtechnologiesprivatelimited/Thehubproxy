import { useQuery } from "@tanstack/react-query";
import { useParams } from "react-router-dom";
import { FileText, Folder, Image as ImageIcon, Lock, Music, Play, ShoppingBag, Smartphone, Zap } from "lucide-react";
import { api, ApiError, BASE } from "../lib/api";
import { Footer, Logo } from "../components/Brand";
import { AndroidButton, IosButton } from "../components/DownloadButtons";
import { detectPlatform, openDeep } from "../lib/platform";
import { formatBytes } from "../lib/format";
import type { StoreView } from "../lib/types";

// The marketplace store preview: someone opened an encrypted store link without
// the app. Show the storefront — cover, shop photo, items with ByteCoin
// prices — then funnel into the app, where coins and buying actually live.

const COIN_GOLD = "#d97706";
const COIN_BG = "rgba(245, 158, 11, 0.12)";
const COIN_BORDER = "rgba(245, 158, 11, 0.32)";
const AURORA = "linear-gradient(120deg, #8b5cf6 0%, #6366f1 34%, #22d3ee 72%, #2dd4bf 100%)";

function itemGlyph(kind: string) {
  if (kind === "folder") return <Folder size={30} color="var(--color-accent)" />;
  if (kind === "video") return <Play size={30} color="var(--color-accent)" />;
  if (kind === "image") return <ImageIcon size={30} color="var(--color-accent)" />;
  if (kind === "audio") return <Music size={30} color="var(--color-accent)" />;
  return <FileText size={30} color="var(--color-accent)" />;
}

function CoinPrice({ coins }: { coins: number }) {
  return (
    <span
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 5,
        padding: "4px 10px",
        borderRadius: 999,
        background: COIN_BG,
        border: `1px solid ${COIN_BORDER}`,
        color: COIN_GOLD,
        fontSize: 13,
        fontWeight: 700,
        fontVariantNumeric: "tabular-nums",
      }}
    >
      <span
        style={{
          width: 15,
          height: 15,
          borderRadius: "50%",
          background: "linear-gradient(135deg, #fbbf24, #d97706)",
          display: "grid",
          placeItems: "center",
        }}
      >
        <Zap size={9} color="#fff" fill="#fff" />
      </span>
      {coins}
    </span>
  );
}

export function Store() {
  const { token = "" } = useParams();
  const platform = detectPlatform();
  const { data, isLoading, error } = useQuery<StoreView>({
    queryKey: ["store", token],
    queryFn: () => api.getStore(token),
    retry: false,
  });

  const open = () => openDeep(`store/${token}`);

  return (
    <div style={{ minHeight: "100vh", display: "flex", flexDirection: "column" }}>
      <div style={{ padding: "16px 22px", borderBottom: "1px solid var(--color-border)" }}>
        <div style={{ maxWidth: 1080, margin: "0 auto", display: "flex", alignItems: "center" }}>
          <Logo />
          <div style={{ flex: 1 }} />
          <a
            href="/download"
            style={{ fontSize: 13.5, fontWeight: 500, color: "var(--color-accent)", background: "var(--color-accent-soft)", padding: "8px 15px", borderRadius: 9, textDecoration: "none" }}
          >
            Get the app
          </a>
        </div>
      </div>

      <div style={{ flex: 1, display: "grid", placeItems: "center", padding: 22 }}>
        {isLoading && <div style={{ color: "var(--color-text-muted)" }}>Loading…</div>}

        {error && (
          <div style={{ textAlign: "center" }}>
            <Lock size={34} color="var(--color-text-faint)" />
            <h1 style={{ fontSize: 20, fontWeight: 500, marginTop: 14 }}>Store unavailable</h1>
            <p style={{ color: "var(--color-text-muted)", marginTop: 4 }}>
              {error instanceof ApiError && error.status !== 404
                ? error.message
                : "This link is invalid, or the store was closed."}
            </p>
          </div>
        )}

        {data && (
          <div style={{ width: "100%", maxWidth: 560 }}>
            <div style={{ background: "var(--color-surface)", border: "1px solid var(--color-border)", borderRadius: 16, overflow: "hidden" }}>
              {/* Cover + overlapping shop photo */}
              <div style={{ position: "relative", paddingBottom: 38 }}>
                <div
                  style={{
                    height: 150,
                    background: data.store.has_cover
                      ? `url(${BASE}/v1/market/stores/${token}/cover) center/cover no-repeat`
                      : AURORA,
                  }}
                />
                <div
                  style={{
                    position: "absolute",
                    left: 20,
                    bottom: 0,
                    width: 76,
                    height: 76,
                    borderRadius: "50%",
                    border: "3.5px solid var(--color-surface)",
                    overflow: "hidden",
                    background: "linear-gradient(135deg, #fbbf24, #d97706)",
                    display: "grid",
                    placeItems: "center",
                    boxShadow: "0 6px 18px rgba(26, 43, 92, 0.14)",
                  }}
                >
                  {data.store.has_avatar ? (
                    <img
                      src={`${BASE}/v1/market/stores/${token}/avatar`}
                      alt=""
                      style={{ width: "100%", height: "100%", objectFit: "cover" }}
                    />
                  ) : (
                    <span style={{ fontSize: 28, fontWeight: 800, color: "#fff" }}>
                      {(data.store.name || "?").charAt(0).toUpperCase()}
                    </span>
                  )}
                </div>
              </div>

              <div style={{ padding: "6px 22px 22px" }}>
                <div style={{ fontSize: 22, fontWeight: 700 }}>{data.store.name}</div>
                <div style={{ fontSize: 13.5, color: "var(--color-text-muted)", marginTop: 3 }}>
                  {data.store.owner_name ? `by ${data.store.owner_name} · ` : ""}
                  {data.store.item_count} item{data.store.item_count === 1 ? "" : "s"}
                </div>
                {data.store.description && (
                  <p style={{ fontSize: 14, color: "var(--color-text-muted)", marginTop: 8, lineHeight: 1.5 }}>
                    {data.store.description}
                  </p>
                )}

                {/* Item grid — a real preview of what's inside */}
                {data.items.length > 0 ? (
                  <div
                    style={{
                      marginTop: 18,
                      display: "grid",
                      gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))",
                      gap: 12,
                    }}
                  >
                    {data.items.map((it) => (
                      <button
                        key={it.id}
                        onClick={open}
                        style={{
                          textAlign: "left",
                          background: "var(--color-surface)",
                          border: "1px solid var(--color-border)",
                          borderRadius: 13,
                          padding: 0,
                          overflow: "hidden",
                          cursor: "pointer",
                        }}
                      >
                        <div style={{ height: 92, background: "var(--color-accent-soft)", display: "grid", placeItems: "center" }}>
                          {it.has_poster ? (
                            <img
                              src={`${BASE}/v1/market/stores/${token}/items/${it.id}/poster`}
                              alt=""
                              style={{ width: "100%", height: "100%", objectFit: "cover" }}
                            />
                          ) : (
                            itemGlyph(it.kind)
                          )}
                        </div>
                        <div style={{ padding: "10px 12px 12px" }}>
                          <div style={{ fontSize: 13.5, fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                            {it.title}
                          </div>
                          <div style={{ fontSize: 12, color: "var(--color-text-faint)", margin: "3px 0 8px" }}>
                            {it.kind === "folder" ? "Folder bundle" : formatBytes(it.size_bytes)}
                          </div>
                          <CoinPrice coins={it.price_coins} />
                        </div>
                      </button>
                    ))}
                  </div>
                ) : (
                  <div style={{ marginTop: 18, padding: 22, textAlign: "center", color: "var(--color-text-muted)", background: "var(--color-surface-2)", borderRadius: 12 }}>
                    <ShoppingBag size={26} color="var(--color-text-faint)" />
                    <div style={{ marginTop: 8, fontSize: 13.5 }}>Nothing listed yet — check back soon.</div>
                  </div>
                )}

                <button
                  onClick={open}
                  style={{ marginTop: 20, width: "100%", display: "flex", alignItems: "center", justifyContent: "center", gap: 9, padding: "13px", fontSize: 15, fontWeight: 500, color: "#fff", background: "var(--color-accent)", border: "none", borderRadius: 12, cursor: "pointer" }}
                >
                  <Smartphone size={19} /> Open store in ByteBox
                </button>
                <div style={{ marginTop: 10, fontSize: 12.5, color: "var(--color-text-faint)", textAlign: "center" }}>
                  Buy items with ByteCoins inside the app · ₹1 = 2 coins · items are delivered straight into your ByteBox
                </div>
              </div>
            </div>

            {platform === "desktop" && (
              <div style={{ marginTop: 18, textAlign: "center" }}>
                <div style={{ fontSize: 13.5, color: "var(--color-text-muted)", marginBottom: 12 }}>
                  Open on your phone, or get the app to shop this store
                </div>
                <div style={{ display: "flex", gap: 10, justifyContent: "center", flexWrap: "wrap" }}>
                  <AndroidButton />
                  <IosButton />
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      <Footer />
    </div>
  );
}
