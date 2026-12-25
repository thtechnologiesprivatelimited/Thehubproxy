/// The single source of truth for light vs dark.
///
/// Every design token ([AppColors], [Tg]) resolves its value against this flag
/// at read time, which is what lets ~1,700 existing `AppColors.x` / `Tg.x` call
/// sites become theme-aware without editing any of them. The app sets it from
/// the persisted user preference before building, and rebuilds the whole widget
/// tree when it flips (see `themeControllerProvider`).
///
/// Deliberately a plain static rather than an InheritedWidget: the tokens are
/// referenced from painters, helpers and const-free constructors that have no
/// BuildContext, so a context-based lookup would have meant touching every one.
class AppBrightness {
  static bool dark = false;
}
