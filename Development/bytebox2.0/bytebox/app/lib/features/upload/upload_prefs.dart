import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import '../../core/api_client.dart' show secureStorageProvider;

/// Uploads above this size trigger a "large upload on mobile data" warning in
/// the network-choice dialog. 50 MB is a sensible "this will cost data" line.
const int kLargeUploadBytes = 50 * 1024 * 1024;

/// Which networks the user permits uploads on.
enum UploadNetwork { wifiOnly, mobileOnly, auto }

extension UploadNetworkX on UploadNetwork {
  String get storageValue => switch (this) {
        UploadNetwork.wifiOnly => 'wifi',
        UploadNetwork.mobileOnly => 'mobile',
        UploadNetwork.auto => 'auto',
      };

  String get label => switch (this) {
        UploadNetwork.wifiOnly => 'Wi-Fi only',
        UploadNetwork.mobileOnly => 'Mobile data only',
        UploadNetwork.auto => 'Wi-Fi or mobile data',
      };

  String get description => switch (this) {
        UploadNetwork.wifiOnly => 'Upload only while connected to Wi-Fi.',
        UploadNetwork.mobileOnly => 'Upload only over mobile data.',
        UploadNetwork.auto => 'Upload on whichever network is available.',
      };

  IconData get icon => switch (this) {
        UploadNetwork.wifiOnly => Icons.wifi_rounded,
        UploadNetwork.mobileOnly => Icons.signal_cellular_alt_rounded,
        UploadNetwork.auto => Icons.autorenew_rounded,
      };
}

UploadNetwork _networkFromStorage(String? v) => switch (v) {
      'wifi' => UploadNetwork.wifiOnly,
      'mobile' => UploadNetwork.mobileOnly,
      _ => UploadNetwork.auto,
    };

/// The persisted upload-network choice. [remember] true means "don't ask again,
/// just use [network]"; false means show the chooser before each upload.
class UploadPrefs {
  final UploadNetwork network;
  final bool remember;
  const UploadPrefs({this.network = UploadNetwork.auto, this.remember = false});

  UploadPrefs copyWith({UploadNetwork? network, bool? remember}) =>
      UploadPrefs(network: network ?? this.network, remember: remember ?? this.remember);
}

const _kNetwork = 'upload.network';
const _kRemember = 'upload.remember';

final uploadPrefsProvider =
    NotifierProvider<UploadPrefsNotifier, UploadPrefs>(UploadPrefsNotifier.new);

class UploadPrefsNotifier extends Notifier<UploadPrefs> {
  Future<void>? _loading;

  @override
  UploadPrefs build() {
    _loading = _load();
    return const UploadPrefs();
  }

  FlutterSecureStorage get _store => ref.read(secureStorageProvider);

  Future<void> _load() async {
    try {
      final net = await _store.read(key: _kNetwork);
      final remember = (await _store.read(key: _kRemember)) == 'true';
      state = UploadPrefs(network: _networkFromStorage(net), remember: remember);
    } catch (_) {
      // Keep defaults — a storage hiccup must never block uploads.
    }
  }

  /// The current prefs, guaranteed to reflect what's on disk. Use this from the
  /// upload gate so a first-launch read race can't skip the chooser.
  Future<UploadPrefs> current() async {
    await _loading;
    return state;
  }

  Future<void> save({required UploadNetwork network, required bool remember}) async {
    state = state.copyWith(network: network, remember: remember);
    try {
      await _store.write(key: _kNetwork, value: network.storageValue);
      await _store.write(key: _kRemember, value: remember ? 'true' : 'false');
    } catch (_) {
      // Best effort — the in-memory state is already updated.
    }
  }

  Future<void> setNetwork(UploadNetwork network) =>
      save(network: network, remember: state.remember);

  Future<void> setRemember(bool remember) =>
      save(network: state.network, remember: remember);
}

/// The network class the device is currently on. [unknown] = detection failed;
/// callers treat it permissively so a flaky check never blocks an upload.
enum NetClass { wifi, mobile, none, unknown }

/// Best-effort current network. Wi-Fi/ethernet → wifi, cellular → mobile,
/// otherwise none; any error → unknown.
Future<NetClass> currentNetwork() async {
  try {
    final r = await Connectivity().checkConnectivity();
    if (r.contains(ConnectivityResult.wifi) || r.contains(ConnectivityResult.ethernet)) {
      return NetClass.wifi;
    }
    if (r.contains(ConnectivityResult.mobile)) return NetClass.mobile;
    return NetClass.none;
  } catch (_) {
    return NetClass.unknown;
  }
}

/// Whether [pref] permits uploading on [net]. Unknown is allowed so a failed
/// detection never strands an upload.
bool networkAllows(UploadNetwork pref, NetClass net) {
  if (net == NetClass.unknown) return true;
  switch (pref) {
    case UploadNetwork.wifiOnly:
      return net == NetClass.wifi;
    case UploadNetwork.mobileOnly:
      return net == NetClass.mobile;
    case UploadNetwork.auto:
      return net != NetClass.none;
  }
}

/// The "upload paused" message shown when [pref] doesn't permit [net]. We never
/// auto-switch networks — the user is told and decides.
String networkBlockedMessage(UploadNetwork pref, NetClass net) {
  if (net == NetClass.none) {
    return 'No connection. Upload paused — reconnect to continue.';
  }
  switch (pref) {
    case UploadNetwork.wifiOnly:
      return 'Upload paused. You\'re on mobile data, but uploads are set to Wi-Fi only.';
    case UploadNetwork.mobileOnly:
      return 'Upload paused. You\'re on Wi-Fi, but uploads are set to mobile data only.';
    case UploadNetwork.auto:
      return 'Upload paused — no network available.';
  }
}
