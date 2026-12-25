import { appConfig } from "../config";

export type Platform = "android" | "ios" | "desktop";

export function detectPlatform(): Platform {
  const ua = navigator.userAgent || "";
  if (/android/i.test(ua)) return "android";
  if (/iphone|ipad|ipod/i.test(ua) || (/Macintosh/.test(ua) && "ontouchend" in document)) return "ios";
  return "desktop";
}

/// Redirect the visitor into the ByteBox app for a given deep-link path — e.g.
/// `share/<token>`, `c/<token>` (channel invite), or `g/<token>` (group invite) —
/// with a platform-appropriate fallback to the store / APK.
export function openInApp(deepPath: string) {
  const platform = detectPlatform();

  if (platform === "android") {
    // Android intent URL: opens the app if installed, else follows the APK fallback.
    const fallback = encodeURIComponent(absoluteApkUrl());
    window.location.href =
      `intent://${deepPath}#Intent;scheme=${appConfig.deepLinkScheme};` +
      `package=${appConfig.androidPackage};S.browser_fallback_url=${fallback};end`;
    return;
  }

  if (platform === "ios") {
    window.location.href = `${appConfig.deepLinkScheme}://${deepPath}`;
    if (appConfig.iosUrl) {
      window.setTimeout(() => {
        window.location.href = appConfig.iosUrl;
      }, 1500);
    }
    return;
  }

  // Desktop: nudge to the download page.
  window.location.href = "/download";
}

export function absoluteApkUrl(): string {
  const url = appConfig.androidApkUrl;
  if (url.startsWith("http")) return url;
  return window.location.origin + url;
}
