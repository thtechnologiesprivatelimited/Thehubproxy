---
name: reference-cocoapods-locale-fix
description: pod install on this Mac crashes (ASCII-8BIT unicode error) unless run with a UTF-8 locale
metadata: 
  node_type: memory
  type: reference
  originSessionId: 6f51674e-ae91-4a49-aa1d-b16f9288beca
---

On this Mac, `pod install` (CocoaPods 1.16.2 + Ruby 4.0.3 via Homebrew) crashes with
`Unicode Normalization not appropriate for ASCII-8BIT (Encoding::CompatibilityError)` at
`Pod::Config#installation_root` because the shell's default locale isn't UTF-8.

**Fix:** run it with a UTF-8 locale:
```
cd ios && LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8 pod install
```

Applies to every Flutter/iOS project on this machine (stepzsync, zyno, unfyltered, hotel apps, etc.).

**Gotcha:** piping `pod install` through `tee` reports `tee`'s exit code (0), masking pod's real
failure — check pod's own exit code, e.g. `pod install > log 2>&1; echo "POD_EXIT=$?"`.
