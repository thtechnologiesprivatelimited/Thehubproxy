import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:geolocator/geolocator.dart';
import 'package:latlong2/latlong.dart';

import 'tg_theme.dart';

/// What the user picked in the location sheet.
class LocationPickResult {
  final String kind; // 'selected' | 'venue' | 'live'
  final double lat;
  final double lng;
  final String? address;
  final String? title; // venue name
  final int liveMinutes; // for kind 'live'
  const LocationPickResult(this.kind, this.lat, this.lng, {this.address, this.title, this.liveMinutes = 0});
}

/// Telegram-style location sheet: a draggable map with a fixed centre pin over
/// the user's blue dot, "Send selected location" with the reverse-geocoded
/// address, "Share My Live Location for…" (15 min / 1 h / 8 h), and nearby
/// venue suggestions. Uses OpenStreetMap (tiles/Nominatim/Overpass — no API
/// key). Returns null if dismissed.
Future<LocationPickResult?> showLocationPicker(BuildContext context, {bool allowLive = true}) async {
  // Permission first — the sheet is useless without a fix.
  var perm = await Geolocator.checkPermission();
  if (perm == LocationPermission.denied) perm = await Geolocator.requestPermission();
  if (perm == LocationPermission.denied || perm == LocationPermission.deniedForever) {
    if (context.mounted) {
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Location permission denied')));
    }
    return null;
  }
  if (!await Geolocator.isLocationServiceEnabled()) {
    if (context.mounted) {
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Turn on location to share it')));
    }
    return null;
  }
  if (!context.mounted) return null;
  return showModalBottomSheet<LocationPickResult>(
    context: context,
    isScrollControlled: true,
    backgroundColor: Colors.white,
    shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(16))),
    builder: (_) => FractionallySizedBox(heightFactor: 0.92, child: _LocationSheet(allowLive: allowLive)),
  );
}

class _Venue {
  final String name;
  final String detail;
  final double lat;
  final double lng;
  const _Venue(this.name, this.detail, this.lat, this.lng);
}

class _LocationSheet extends StatefulWidget {
  final bool allowLive;
  const _LocationSheet({required this.allowLive});

  @override
  State<_LocationSheet> createState() => _LocationSheetState();
}

class _LocationSheetState extends State<_LocationSheet> {
  final _map = MapController();
  final _dio = Dio(BaseOptions(
    connectTimeout: const Duration(seconds: 8),
    receiveTimeout: const Duration(seconds: 8),
    headers: {'User-Agent': 'ByteBox/1.0 (https://byteboxapp.com)'},
  ));

  LatLng? _me; // device position (blue dot)
  LatLng _center = const LatLng(23.1815, 79.9864); // updated to the fix as soon as we have one
  bool _haveFix = false;
  String? _address; // reverse-geocoded centre
  List<_Venue>? _venues; // null = loading
  Timer? _settle;

  @override
  void initState() {
    super.initState();
    _locate();
  }

  @override
  void dispose() {
    _settle?.cancel();
    _dio.close();
    super.dispose();
  }

  Future<void> _locate() async {
    try {
      final last = await Geolocator.getLastKnownPosition();
      if (last != null && mounted && !_haveFix) _setFix(LatLng(last.latitude, last.longitude));
      final pos = await Geolocator.getCurrentPosition();
      if (mounted) _setFix(LatLng(pos.latitude, pos.longitude));
    } catch (_) {/* keep whatever fix we have */}
  }

  void _setFix(LatLng p) {
    setState(() {
      _me = p;
      if (!_haveFix) {
        _haveFix = true;
        _center = p;
        _map.move(p, 16);
      }
    });
    _onSettled();
  }

  void _onMapMoved(MapCamera camera, bool hasGesture) {
    _center = camera.center;
    _settle?.cancel();
    _settle = Timer(const Duration(milliseconds: 600), _onSettled);
  }

  void _onSettled() {
    _reverseGeocode();
    _loadVenues();
  }

  Future<void> _reverseGeocode() async {
    final c = _center;
    setState(() => _address = null);
    try {
      final res = await _dio.get('https://nominatim.openstreetmap.org/reverse',
          queryParameters: {'format': 'jsonv2', 'lat': c.latitude, 'lon': c.longitude});
      if (!mounted || _center != c) return;
      setState(() => _address = (res.data as Map)['display_name'] as String?);
    } catch (_) {/* leave "Locating…" */}
  }

  Future<void> _loadVenues() async {
    final c = _center;
    setState(() => _venues = null);
    try {
      final q = '[out:json][timeout:8];('
          'node(around:400,${c.latitude},${c.longitude})[amenity][name];'
          'node(around:400,${c.latitude},${c.longitude})[shop][name];'
          ');out 12;';
      final res = await _dio.post('https://overpass-api.de/api/interpreter', data: {'data': q},
          options: Options(contentType: Headers.formUrlEncodedContentType));
      if (!mounted || _center != c) return;
      final els = ((res.data as Map)['elements'] as List? ?? const [])
          .whereType<Map>()
          .map((e) {
            final tags = (e['tags'] as Map?) ?? const {};
            final name = tags['name'] as String?;
            if (name == null || e['lat'] == null || e['lon'] == null) return null;
            final type = (tags['amenity'] ?? tags['shop'] ?? '') as String;
            final street = tags['addr:street'] as String?;
            final detail = [if (type.isNotEmpty) type.replaceAll('_', ' '), if (street != null) street].join(' · ');
            return _Venue(name, detail.isEmpty ? 'Nearby' : detail, (e['lat'] as num).toDouble(), (e['lon'] as num).toDouble());
          })
          .whereType<_Venue>()
          .take(12)
          .toList();
      setState(() => _venues = els);
    } catch (_) {
      if (mounted && _center == c) setState(() => _venues = const []);
    }
  }

  Future<void> _pickLiveDuration() async {
    final minutes = await showModalBottomSheet<int>(
      context: context,
      backgroundColor: Colors.white,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(16))),
      builder: (ctx) => SafeArea(
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          const SizedBox(height: 10),
          Text('Share your live location for…', style: tgText(15, weight: FontWeight.w600)),
          for (final (label, m) in [('15 minutes', 15), ('1 hour', 60), ('8 hours', 480)])
            ListTile(
              leading: const Icon(Icons.timer_outlined, color: Tg.accent),
              title: Text(label, style: tgText(15)),
              onTap: () => Navigator.pop(ctx, m),
            ),
          const SizedBox(height: 6),
        ]),
      ),
    );
    if (minutes == null || !mounted) return;
    final me = _me;
    if (me == null) {
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Waiting for your location — try again')));
      return;
    }
    Navigator.pop(context, LocationPickResult('live', me.latitude, me.longitude, liveMinutes: minutes));
  }

  @override
  Widget build(BuildContext context) {
    return Column(children: [
      const SizedBox(height: 8),
      Container(width: 36, height: 4, decoration: BoxDecoration(color: Colors.black26, borderRadius: BorderRadius.circular(2))),
      const SizedBox(height: 8),
      SizedBox(
        height: 300,
        child: Stack(children: [
          FlutterMap(
            mapController: _map,
            options: MapOptions(
              initialCenter: _center,
              initialZoom: 16,
              onPositionChanged: _onMapMoved,
              interactionOptions: const InteractionOptions(flags: InteractiveFlag.all & ~InteractiveFlag.rotate),
            ),
            children: [
              TileLayer(
                urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
                userAgentPackageName: 'app.bytebox.bytebox_app',
              ),
              if (_me != null)
                CircleLayer(circles: [
                  CircleMarker(point: _me!, radius: 28, color: Tg.accent.withValues(alpha: 0.15), borderColor: Tg.accent.withValues(alpha: 0.3), borderStrokeWidth: 1),
                ]),
              if (_me != null)
                MarkerLayer(markers: [
                  Marker(
                    point: _me!,
                    width: 18,
                    height: 18,
                    child: Container(
                      decoration: BoxDecoration(
                        color: Tg.accent,
                        shape: BoxShape.circle,
                        border: Border.all(color: Colors.white, width: 2.5),
                        boxShadow: const [BoxShadow(color: Colors.black26, blurRadius: 4)],
                      ),
                    ),
                  ),
                ]),
            ],
          ),
          // Fixed centre pin — the map moves underneath it (Telegram-style).
          const IgnorePointer(
            child: Center(
              child: Padding(
                padding: EdgeInsets.only(bottom: 36),
                child: Icon(Icons.location_pin, size: 44, color: Color(0xFFE53935)),
              ),
            ),
          ),
          Positioned(
            right: 12,
            bottom: 12,
            child: FloatingActionButton.small(
              heroTag: 'loc_recenter',
              backgroundColor: Colors.white,
              tooltip: 'My location',
              onPressed: () {
                final me = _me;
                if (me != null) _map.move(me, 16);
              },
              child: const Icon(Icons.my_location_rounded, color: Tg.accent),
            ),
          ),
        ]),
      ),
      Expanded(
        child: ListView(padding: EdgeInsets.zero, children: [
          ListTile(
            leading: _roundIcon(Tg.accent, Icons.place_rounded),
            title: Text('Send selected location', style: tgText(15.5, color: Tg.accent, weight: FontWeight.w600)),
            subtitle: Text(_address ?? 'Locating…', maxLines: 1, overflow: TextOverflow.ellipsis, style: tgText(13, color: Tg.subtitle)),
            onTap: () => Navigator.pop(
                context, LocationPickResult('selected', _center.latitude, _center.longitude, address: _address)),
          ),
          if (widget.allowLive)
            ListTile(
              leading: _roundIcon(const Color(0xFF34A853), Icons.share_location_rounded),
              title: Text('Share My Live Location for…', style: tgText(15.5, color: const Color(0xFF2E9648), weight: FontWeight.w600)),
              subtitle: Text('Updated in real time as you move', style: tgText(13, color: Tg.subtitle)),
              onTap: _pickLiveDuration,
            ),
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 14, 16, 4),
            child: Text('Or choose a venue', style: tgText(14, color: Tg.subtitle, weight: FontWeight.w600)),
          ),
          if (_venues == null)
            Padding(
              padding: const EdgeInsets.all(20),
              child: Center(child: Text('Finding venues nearby…', style: tgText(13.5, color: Tg.subtitle))),
            )
          else if (_venues!.isEmpty)
            Padding(
              padding: const EdgeInsets.all(20),
              child: Center(child: Text('No venues found nearby', style: tgText(13.5, color: Tg.subtitle))),
            )
          else
            for (final v in _venues!)
              ListTile(
                leading: _roundIcon(const Color(0xFFF59E0B), Icons.storefront_rounded),
                title: Text(v.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: tgText(15, weight: FontWeight.w500)),
                subtitle: Text(v.detail, maxLines: 1, overflow: TextOverflow.ellipsis, style: tgText(13, color: Tg.subtitle)),
                onTap: () => Navigator.pop(context, LocationPickResult('venue', v.lat, v.lng, title: v.name, address: v.detail)),
              ),
          const SizedBox(height: 12),
        ]),
      ),
    ]);
  }

  Widget _roundIcon(Color color, IconData icon) {
    return Container(
      width: 42,
      height: 42,
      decoration: BoxDecoration(color: color, shape: BoxShape.circle),
      child: Icon(icon, color: Colors.white, size: 22),
    );
  }
}
