import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:latlong2/latlong.dart';
import 'package:url_launcher/url_launcher.dart';

import 'realtime.dart';
import 'tg_theme.dart';

/// Fullscreen map for a location / live-location message. Live messages keep
/// following the sender: their pin moves as `message_edited` events arrive for
/// [messageId] (the server re-broadcasts the full message on every fix).
class LocationViewScreen extends ConsumerStatefulWidget {
  final double lat;
  final double lng;
  final String? title;
  final String? address;
  final bool live;
  final DateTime? liveUntil;
  final String? messageId; // live only: which message to follow

  const LocationViewScreen({
    super.key,
    required this.lat,
    required this.lng,
    this.title,
    this.address,
    this.live = false,
    this.liveUntil,
    this.messageId,
  });

  @override
  ConsumerState<LocationViewScreen> createState() => _LocationViewScreenState();
}

class _LocationViewScreenState extends ConsumerState<LocationViewScreen> {
  final _map = MapController();
  late LatLng _point = LatLng(widget.lat, widget.lng);
  late DateTime? _until = widget.liveUntil;
  DateTime? _updatedAt;
  StreamSubscription? _sub;

  @override
  void initState() {
    super.initState();
    if (widget.live && widget.messageId != null) {
      _sub = ref.read(realtimeProvider).events.listen((e) {
        if (e['type'] != 'message_edited') return;
        final m = e['message'];
        if (m is! Map || m['id'] != widget.messageId) return;
        final meta = m['meta'];
        if (meta is! Map) return;
        final lat = (meta['lat'] as num?)?.toDouble();
        final lng = (meta['lng'] as num?)?.toDouble();
        final until = DateTime.tryParse((meta['live_until'] as String?) ?? '');
        if (!mounted) return;
        setState(() {
          if (lat != null && lng != null) {
            _point = LatLng(lat, lng);
            _updatedAt = DateTime.now();
            _map.move(_point, _map.camera.zoom);
          }
          if (until != null) _until = until;
        });
      });
    }
  }

  @override
  void dispose() {
    _sub?.cancel();
    super.dispose();
  }

  bool get _liveActive => widget.live && _until != null && _until!.isAfter(DateTime.now());

  String get _subtitle {
    if (!widget.live) return widget.address ?? '${_point.latitude.toStringAsFixed(5)}, ${_point.longitude.toStringAsFixed(5)}';
    if (!_liveActive) return 'Live location ended';
    final t = TimeOfDay.fromDateTime(_until!.toLocal()).format(context);
    final upd = _updatedAt == null ? '' : ' · updated just now';
    return 'Live until $t$upd';
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: Colors.white,
      appBar: AppBar(
        backgroundColor: Tg.barBg,
        foregroundColor: Colors.black,
        title: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(widget.title ?? (widget.live ? 'Live Location' : 'Location'),
              maxLines: 1, overflow: TextOverflow.ellipsis, style: tgText(16.5, weight: FontWeight.w600)),
          Text(_subtitle, maxLines: 1, overflow: TextOverflow.ellipsis, style: tgText(12.5, color: Tg.subtitle)),
        ]),
        actions: [
          IconButton(
            tooltip: 'Open in Google Maps',
            icon: const Icon(Icons.map_outlined, color: Tg.accent),
            onPressed: () => launchUrl(
              Uri.parse('https://www.google.com/maps/search/?api=1&query=${_point.latitude},${_point.longitude}'),
              mode: LaunchMode.externalApplication,
            ),
          ),
        ],
      ),
      body: Stack(children: [
        FlutterMap(
          mapController: _map,
          options: MapOptions(
            initialCenter: _point,
            initialZoom: 16,
            interactionOptions: const InteractionOptions(flags: InteractiveFlag.all & ~InteractiveFlag.rotate),
          ),
          children: [
            TileLayer(
              urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
              userAgentPackageName: 'app.bytebox.bytebox_app',
            ),
            MarkerLayer(markers: [
              Marker(
                point: _point,
                width: 44,
                height: 44,
                alignment: Alignment.topCenter,
                child: _liveActive
                    ? Container(
                        width: 22,
                        height: 22,
                        decoration: BoxDecoration(
                          color: const Color(0xFF34A853),
                          shape: BoxShape.circle,
                          border: Border.all(color: Colors.white, width: 3),
                          boxShadow: const [BoxShadow(color: Colors.black26, blurRadius: 5)],
                        ),
                      )
                    : const Icon(Icons.location_pin, size: 44, color: Color(0xFFE53935)),
              ),
            ]),
          ],
        ),
        Positioned(
          right: 14,
          bottom: 20,
          child: FloatingActionButton.small(
            heroTag: 'loc_view_center',
            backgroundColor: Colors.white,
            tooltip: 'Center on pin',
            onPressed: () => _map.move(_point, 16),
            child: const Icon(Icons.center_focus_strong_rounded, color: Tg.accent),
          ),
        ),
      ]),
    );
  }
}
