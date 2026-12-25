// Funnel configuration. APK + store URLs and the deep-link scheme used to
// redirect share-link visitors into the ByteBox mobile app.
export const appConfig = {
  // Direct Android APK (sideload). Hosted on the box / R2; overridable per env.
  androidApkUrl: import.meta.env.VITE_APK_URL ?? "/downloads/bytebox-latest.apk",
  apkVersion: import.meta.env.VITE_APK_VERSION ?? "1.0.0",
  // iOS App Store + Android Play Store (filled once published).
  iosUrl: import.meta.env.VITE_IOS_URL ?? "",
  playStoreUrl: import.meta.env.VITE_PLAY_URL ?? "",
  // Deep linking into the app.
  androidPackage: import.meta.env.VITE_ANDROID_PACKAGE ?? "app.bytebox.bytebox_app",
  deepLinkScheme: import.meta.env.VITE_DEEPLINK_SCHEME ?? "bytebox",
};
