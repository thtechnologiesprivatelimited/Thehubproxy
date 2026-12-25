import 'package:flutter/material.dart';
import 'package:flutter_map/flutter_map.dart';
import 'package:latlong2/latlong.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../core/models.dart';
import 'location_view_screen.dart';
import 'tg_theme.dart';

/// Renders a rich message/post body — location, live location, poll, or
/// contact — from its `meta` payload. Shared by channel posts and DM/group
/// messages so both look identical. Poll voting is delegated to [onVote];
/// live-location messages get a Stop button while [liveActive] (sender only).
class RichCard extends StatelessWidget {
  final String kind; // location | live_location | poll | contact
  final Map<String, dynamic>? meta;
  final PollState? poll;
  final void Function(int option)? onVote;
  final String? messageId; // live location: which message the viewer follows
  final bool liveActive; // I'm currently streaming fixes to this message
  final VoidCallback? onStopLive;
  const RichCard({
    super.key,
    required this.kind,
    required this.meta,
    this.poll,
    this.onVote,
    this.messageId,
    this.liveActive = false,
    this.onStopLive,
  });

  @override
  Widget build(BuildContext context) {
    switch (kind) {
      case 'location':
      case 'live_location':
        return _location(context);
      case 'contact':
        return _contact(context);
      case 'poll':
        return _pollCard(context);
      default:
        return const SizedBox.shrink();
    }
  }

  Widget _location(BuildContext context) {
    final lat = (meta?['lat'] as num?)?.toDouble() ?? 0;
    final lng = (meta?['lng'] as num?)?.toDouble() ?? 0;
    final title = meta?['title'] as String?;
    final address = meta?['address'] as String?;
    final live = kind == 'live_location';
    final until = DateTime.tryParse((meta?['live_until'] as String?) ?? '');
    final running = live && until != null && until.isAfter(DateTime.now());

    String footer;
    if (live) {
      footer = running ? 'Live until ${TimeOfDay.fromDateTime(until.toLocal()).format(context)}' : 'Live location ended';
    } else {
      footer = title ?? 'Location';
    }

    return Padding(
      padding: const EdgeInsets.fromLTRB(6, 6, 6, 0),
      child: InkWell(
        onTap: () => Navigator.of(context).push(MaterialPageRoute(
          builder: (_) => LocationViewScreen(
            lat: lat,
            lng: lng,
            title: title,
            address: address,
            live: live,
            liveUntil: until,
            messageId: messageId,
          ),
        )),
        borderRadius: BorderRadius.circular(10),
        child: ClipRRect(
          borderRadius: BorderRadius.circular(10),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              SizedBox(
                height: 140,
                // Keyed by position: live updates replace the message meta and
                // the thumbnail re-centres on the new fix.
                child: KeyedSubtree(
                  key: ValueKey('$lat,$lng'),
                  child: Stack(children: [
                    IgnorePointer(
                      child: FlutterMap(
                        options: MapOptions(
                          initialCenter: LatLng(lat, lng),
                          initialZoom: 15,
                          interactionOptions: const InteractionOptions(flags: InteractiveFlag.none),
                        ),
                        children: [
                          TileLayer(
                            urlTemplate: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
                            userAgentPackageName: 'app.bytebox.bytebox_app',
                          ),
                          MarkerLayer(markers: [
                            Marker(
                              point: LatLng(lat, lng),
                              width: 36,
                              height: 36,
                              alignment: Alignment.topCenter,
                              child: running
                                  ? Container(
                                      width: 18,
                                      height: 18,
                                      decoration: BoxDecoration(
                                        color: const Color(0xFF34A853),
                                        shape: BoxShape.circle,
                                        border: Border.all(color: Colors.white, width: 2.5),
                                        boxShadow: const [BoxShadow(color: Colors.black26, blurRadius: 4)],
                                      ),
                                    )
                                  : const Icon(Icons.location_pin, size: 36, color: Color(0xFFE53935)),
                            ),
                          ]),
                        ],
                      ),
                    ),
                    if (running)
                      Positioned(
                        top: 6,
                        left: 6,
                        child: Container(
                          padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
                          decoration: BoxDecoration(color: const Color(0xFF34A853), borderRadius: BorderRadius.circular(6)),
                          child: Text('LIVE', style: tgText(10.5, color: Colors.white, weight: FontWeight.w700)),
                        ),
                      ),
                  ]),
                ),
              ),
              Container(
                color: Tg.searchBg,
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Row(children: [
                    Icon(live ? Icons.share_location_rounded : Icons.map_outlined, size: 18, color: live && running ? const Color(0xFF2E9648) : Tg.accent),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(footer,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: tgText(13.5, color: live && running ? const Color(0xFF2E9648) : Tg.accent, weight: FontWeight.w500, letterSpacing: 0)),
                    ),
                    if (liveActive && onStopLive != null)
                      GestureDetector(
                        onTap: onStopLive,
                        child: Text('STOP', style: tgText(13, color: const Color(0xFFE53935), weight: FontWeight.w700)),
                      ),
                  ]),
                  if (address != null && !live)
                    Padding(
                      padding: const EdgeInsets.only(top: 3, left: 26),
                      child: Text(address, maxLines: 1, overflow: TextOverflow.ellipsis, style: tgText(12.5, color: Tg.subtitle, letterSpacing: 0)),
                    ),
                ]),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _contact(BuildContext context) {
    final name = (meta?['name'] as String?) ?? 'Contact';
    final phone = (meta?['phone'] as String?) ?? '';
    return Padding(
      padding: const EdgeInsets.fromLTRB(12, 10, 12, 0),
      child: InkWell(
        onTap: phone.isEmpty ? null : () => _dial(phone),
        child: Row(children: [
          TgAvatar(label: name.isNotEmpty ? name : '?', size: 46),
          const SizedBox(width: 12),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(name, maxLines: 1, overflow: TextOverflow.ellipsis, style: tgText(16, color: Tg.bubbleText, weight: FontWeight.w500, letterSpacing: 0)),
              if (phone.isNotEmpty) Text(phone, style: tgText(13.5, color: Tg.accent, letterSpacing: 0)),
            ]),
          ),
          if (phone.isNotEmpty) const Icon(Icons.call_outlined, color: Tg.accent, size: 20),
        ]),
      ),
    );
  }

  Widget _pollCard(BuildContext context) {
    final q = (meta?['question'] as String?) ?? 'Poll';
    final options = (meta?['options'] as List?)?.map((e) => '$e').toList() ?? const <String>[];
    final total = poll?.total ?? 0;
    final voted = poll?.myVote;
    return Padding(
      padding: const EdgeInsets.fromLTRB(12, 10, 12, 0),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(q, style: tgText(15.5, color: Tg.bubbleText, weight: FontWeight.w600, letterSpacing: 0)),
          const SizedBox(height: 2),
          Text('$total vote${total == 1 ? '' : 's'}', style: tgText(12.5, color: Tg.subtitle, letterSpacing: 0)),
          const SizedBox(height: 8),
          for (var i = 0; i < options.length; i++) _pollOption(i, options[i], voted, total),
        ],
      ),
    );
  }

  Widget _pollOption(int i, String label, int? voted, int total) {
    final votes = poll?.votesFor(i) ?? 0;
    final pct = total > 0 ? votes / total : 0.0;
    final mine = voted == i;
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: InkWell(
        onTap: onVote == null ? null : () => onVote!(i),
        borderRadius: BorderRadius.circular(8),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(children: [
              Icon(mine ? Icons.check_circle : Icons.radio_button_unchecked, size: 18, color: mine ? Tg.accent : Tg.icon),
              const SizedBox(width: 8),
              Expanded(child: Text(label, style: tgText(14.5, color: Tg.bubbleText, letterSpacing: 0))),
              if (total > 0) Text('${(pct * 100).round()}%', style: tgText(13, color: Tg.subtitle, letterSpacing: 0)),
            ]),
            const SizedBox(height: 5),
            ClipRRect(
              borderRadius: BorderRadius.circular(3),
              child: LinearProgressIndicator(
                value: pct,
                minHeight: 5,
                backgroundColor: Tg.searchBg,
                valueColor: AlwaysStoppedAnimation(mine ? Tg.accent : Tg.accent.withValues(alpha: 0.55)),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Future<void> _dial(String phone) async {
    await launchUrl(Uri.parse('tel:$phone'));
  }
}
