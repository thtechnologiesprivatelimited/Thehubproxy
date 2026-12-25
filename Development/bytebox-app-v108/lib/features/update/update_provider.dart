import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:package_info_plus/package_info_plus.dart';

import '../../core/api_client.dart';

/// Result of the boot-time version check.
/// - [force]: build is below the server minimum → hard gate (UpdateRequiredScreen).
/// - [soft]: build is below the latest but still supported → dismissible nudge.
/// - [skippable]: admin allows the force gate to be skipped ("Later").
/// [message] is the force-screen copy; [softMessage] feeds the home nudge.
class UpdateStatus {
  final bool force;
  final bool soft;
  final bool skippable;
  final String storeUrl;
  final String message;
  final String softMessage;
  const UpdateStatus({
    this.force = false,
    this.soft = false,
    this.skippable = false,
    this.storeUrl = '',
    this.message = '',
    this.softMessage = '',
  });
}

/// Checks the server's minimum + latest build against the running build at boot.
/// **Fail-open**: any error (offline, slow, bad payload) resolves to a neutral
/// status so a flaky check can never brick the app or nag falsely.
///
/// Newer fields (force_enabled/skippable/force_message/soft_message) are read
/// when present and degrade gracefully to the legacy `message`/always-on
/// behaviour for older API responses.
final updateGateProvider = FutureProvider<UpdateStatus>((ref) async {
  try {
    final info = await PackageInfo.fromPlatform();
    final current = int.tryParse(info.buildNumber) ?? 0;
    final v = await ref.read(apiClientProvider).getVersion();
    final forceEnabled = (v['force_enabled'] as bool?) ?? true;
    final skippable = (v['skippable'] as bool?) ?? false;
    final minBuild = (v['min_build'] as num?)?.toInt() ?? 0;
    final latestBuild = (v['latest_build'] as num?)?.toInt() ?? 0;
    final legacyMsg = (v['message'] as String?) ?? 'A new version is available.';
    final force = forceEnabled && current > 0 && current < minBuild;
    return UpdateStatus(
      force: force,
      soft: !force && current > 0 && current < latestBuild,
      skippable: skippable,
      storeUrl: (v['store_url'] as String?) ?? '',
      message: (v['force_message'] as String?) ?? legacyMsg,
      softMessage: (v['soft_message'] as String?) ?? legacyMsg,
    );
  } catch (_) {
    return const UpdateStatus(); // fail-open: never block boot on a failed check
  }
});

/// Whether the user dismissed the soft-update nudge this session (in-memory; it
/// re-appears next launch, which is the right cadence for an optional update).
class SoftUpdateDismissed extends Notifier<bool> {
  @override
  bool build() => false;
  void dismiss() => state = true;
}

final softUpdateDismissedProvider = NotifierProvider<SoftUpdateDismissed, bool>(SoftUpdateDismissed.new);

/// Whether the user tapped "Later" on a *skippable* force-update screen this
/// session (in-memory; the gate re-appears next launch). Only honoured when the
/// admin marked the update skippable.
class ForceUpdateSkipped extends Notifier<bool> {
  @override
  bool build() => false;
  void skip() => state = true;
}

final forceUpdateSkippedProvider = NotifierProvider<ForceUpdateSkipped, bool>(ForceUpdateSkipped.new);
