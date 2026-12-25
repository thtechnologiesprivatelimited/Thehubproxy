import { appConfig } from "../config";

export type Platform = "android" | "ios" | "desktop";

export function detectPlatform(): Platform {
  const ua = navigator.userAgent || "";
  if (/android/i.test(ua)) return "android";
  if (/iphone|ipad|ipod/i.test(ua) || (/Macintosh/.test(ua) && "ontouchend" in document)) return "ios";
  return "desktop";
}

/// Play Store listing URL, optionally tagged with an install referrer so the
/// app can pick up the deep-link context after a fresh install (deferred deep
/// linking, once the app reads the Play Install Referrer).
export function playUrlFor(deepPath?: string): string {
  if (!deepPath) return appConfig.playStoreUrl;
  const referrer = encodeURIComponent(`utm_source=bytebox_web&utm_medium=deeplink&utm_content=${deepPath}`);
  return `${appConfig.playStoreUrl}&referrer=${referrer}`;
}

/// Open the app at a deep path ("share/<token>", "c/<token>", "g/<token>"),
/// with a platform-appropriate fallback to the Play Store / App Store.
export function openDeep(deepPath: string) {
  const platform = detectPlatform();

  if (platform === "android") {
    // Android intent URL: opens the app if installed, else falls back to the
    // Play Store listing (referrer carries the deep path for post-install).
    //
    // No `package=` on purpose. ByteBox ships under two package names (the Play
    // build com.byteboxapp.com and the older sideload app.bytebox.bytebox_app),
    // and pinning either one sends the other's users to the store instead of
    // into the app they already have. Resolving by scheme alone opens whichever
    // is installed.
    const fallback = encodeURIComponent(playUrlFor(deepPath));
    window.location.href =
      `intent://${deepPath}#Intent;scheme=${appConfig.deepLinkScheme};` +
      `S.browser_fallback_url=${fallback};end`;
    return;
  }

  if (platform === "ios") {
    window.location.href = `${appConfig.deepLinkScheme}://${deepPath}`;
    // Always leave a way forward. Until the iOS app ships, iosUrl is empty —
    // without this fallback an iPhone visitor who does not have the app taps
    // the CTA and simply nothing happens.
    window.setTimeout(() => {
      window.location.href = appConfig.iosUrl || "/download";
    }, 1500);
    return;
  }

  // Desktop: nudge to the download page.
  window.location.href = "/download";
}

/// Redirect the visitor into the ByteBox app for a given share token.
export function openInApp(token: string) {
  openDeep(`share/${token}`);
}
