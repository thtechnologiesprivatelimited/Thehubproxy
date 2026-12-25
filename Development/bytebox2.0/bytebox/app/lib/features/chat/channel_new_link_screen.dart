import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import 'channel_create.dart' show TgGroup;
import 'tg_theme.dart';

/// "New Link" — the Telegram-style invite composer: two preset sliders (expiry
/// and member limit), each with a custom entry, plus join approval and an
/// optional name.
///
/// Sliders rather than a list of options because the two limits are ordered
/// scales, and an admin picks by feel ("about a day", "about ten people")
/// rather than by exact value. The custom entries exist for when they do mean
/// an exact value.
///
/// There is deliberately NO paid-subscription option: charging for a link needs
/// billing integration and subscription-state checks on join, and it was ruled
/// out of scope. A toggle that cannot be honoured is worse than its absence.
class ChannelNewLinkScreen extends ConsumerStatefulWidget {
  final Channel channel;
  const ChannelNewLinkScreen({super.key, required this.channel});

  @override
  ConsumerState<ChannelNewLinkScreen> createState() => _ChannelNewLinkScreenState();
}

class _ChannelNewLinkScreenState extends ConsumerState<ChannelNewLinkScreen> {
  // Slider stops. The last stop is "No limit" (0), matching the reference.
  static const _hourStops = [1, 24, 168, 0];
  static const _hourLabels = ['1 hour', '1 day', '1 week', 'No limit'];
  static const _useStops = [1, 10, 100, 0];
  static const _useLabels = ['1', '10', '100', 'No limit'];

  // Default to the rightmost stop — a link with no limits, which is what an
  // admin who just wants "a link" expects.
  double _hourIdx = 3;
  double _useIdx = 3;
  int? _customHours;
  int? _customUses;
  bool _approve = false;
  final _name = TextEditingController();
  bool _busy = false;

  @override
  void dispose() {
    _name.dispose();
    super.dispose();
  }

  int get _hours => _customHours ?? _hourStops[_hourIdx.round()];
  int get _uses => _customUses ?? _useStops[_useIdx.round()];

  Future<void> _create() async {
    setState(() => _busy = true);
    final nav = Navigator.of(context);
    final messenger = ScaffoldMessenger.of(context);
    try {
      await ref.read(apiClientProvider).createChannelInvite(
            widget.channel.id,
            maxUses: _uses,
            expiresInHours: _hours,
            name: _name.text.trim(),
            approveNewMembers: _approve,
          );
      nav.pop(true);
      messenger.showSnackBar(const SnackBar(content: Text('Invite link created')));
    } catch (e) {
      if (mounted) {
        setState(() => _busy = false);
        messenger.showSnackBar(SnackBar(content: Text(apiErrorMessage(e, fallback: 'Could not create invite link'))));
      }
    }
  }

  Future<void> _askCustom({
    required String title,
    required String hint,
    required String suffix,
    required void Function(int) onSet,
  }) async {
    final ctrl = TextEditingController();
    final value = await showDialog<int>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: Colors.white,
        title: Text(title, style: tgText(17, color: Tg.title, weight: FontWeight.w600)),
        content: TextField(
          controller: ctrl,
          autofocus: true,
          keyboardType: TextInputType.number,
          inputFormatters: [FilteringTextInputFormatter.digitsOnly],
          decoration: InputDecoration(hintText: hint, suffixText: suffix),
        ),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: Text('Cancel', style: tgText(15, color: Tg.subtitle))),
          TextButton(
            onPressed: () => Navigator.pop(ctx, int.tryParse(ctrl.text)),
            child: Text('Set', style: tgText(15, color: Tg.accent, weight: FontWeight.w700)),
          ),
        ],
      ),
    );
    // 0 would silently mean "no limit", which is not what someone typing a
    // custom value intends — treat it, and anything unparseable, as no change.
    if (value != null && value > 0) onSet(value);
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: Tg.groupedBg,
      appBar: AppBar(
        backgroundColor: Tg.barBg,
        title: Text('New Link', style: tgText(17, color: Tg.title, weight: FontWeight.w600)),
        actions: [
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
            child: FilledButton(
              onPressed: _busy ? null : _create,
              style: FilledButton.styleFrom(
                backgroundColor: Tg.accent,
                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(20)),
                padding: const EdgeInsets.symmetric(horizontal: 18),
              ),
              child: _busy
                  ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                  : Text('Create', style: tgText(15, color: Colors.white, weight: FontWeight.w600)),
            ),
          ),
        ],
      ),
      body: ListView(padding: const EdgeInsets.symmetric(vertical: 14), children: [
        _section(
          title: 'Limit by time period',
          labels: _hourLabels,
          index: _hourIdx,
          onChanged: (v) => setState(() {
            _hourIdx = v;
            _customHours = null;
          }),
          customLabel: _customHours == null ? 'Set custom duration' : '$_customHours hours',
          onCustom: () => _askCustom(
            title: 'Custom duration',
            hint: 'Hours',
            suffix: 'hours',
            onSet: (v) => setState(() => _customHours = v),
          ),
        ),
        _footnote('You can make the link expire after a certain time.'),
        const SizedBox(height: 16),
        _section(
          title: 'Limit by number of users',
          labels: _useLabels,
          index: _useIdx,
          onChanged: (v) => setState(() {
            _useIdx = v;
            _customUses = null;
          }),
          customLabel: _customUses == null ? 'Enter custom limit' : '$_customUses people',
          onCustom: () => _askCustom(
            title: 'Custom limit',
            hint: 'People',
            suffix: 'people',
            onSet: (v) => setState(() => _customUses = v),
          ),
        ),
        _footnote('You can make the link work only for a certain number of users.'),
        const SizedBox(height: 16),
        TgGroup(children: [
          SwitchListTile(
            value: _approve,
            onChanged: (v) => setState(() => _approve = v),
            activeThumbColor: Colors.white,
            activeTrackColor: Tg.accent,
            title: Text('Approve New Members', style: tgText(16, color: Tg.title)),
          ),
        ]),
        _footnote('Require admin approval for people joining through this link.'),
        const SizedBox(height: 16),
        TgGroup(children: [
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 4),
            child: TextField(
              controller: _name,
              maxLength: 64,
              decoration: InputDecoration(
                border: InputBorder.none,
                counterText: '',
                hintText: 'Link Name (Optional)',
                hintStyle: tgText(16, color: Tg.subtitle),
              ),
              style: tgText(16, color: Tg.title),
            ),
          ),
        ]),
        _footnote('A name is only shown to you and other admins.'),
      ]),
    );
  }

  Widget _section({
    required String title,
    required List<String> labels,
    required double index,
    required ValueChanged<double> onChanged,
    required String customLabel,
    required VoidCallback onCustom,
  }) {
    // The active stop is highlighted rather than shown as a value readout — the
    // reference labels every stop, which is what makes the scale readable.
    return TgGroup(children: [
      Padding(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
        child: Text(title, style: tgText(15, color: Tg.accent, weight: FontWeight.w600)),
      ),
      Padding(
        padding: const EdgeInsets.fromLTRB(16, 10, 16, 0),
        child: Row(
          mainAxisAlignment: MainAxisAlignment.spaceBetween,
          children: [
            for (var i = 0; i < labels.length; i++)
              Text(
                labels[i],
                style: tgText(14.5,
                    color: i == index.round() ? Tg.accent : Tg.title,
                    weight: i == index.round() ? FontWeight.w600 : FontWeight.w400),
              ),
          ],
        ),
      ),
      SliderTheme(
        data: SliderTheme.of(context).copyWith(
          activeTrackColor: Tg.accent,
          inactiveTrackColor: Tg.accent,
          thumbColor: Tg.accent,
          activeTickMarkColor: Tg.accent,
          inactiveTickMarkColor: Tg.accent,
          trackHeight: 2,
        ),
        child: Slider(
          value: index,
          min: 0,
          max: (labels.length - 1).toDouble(),
          divisions: labels.length - 1,
          onChanged: onChanged,
        ),
      ),
      ListTile(
        title: Text(customLabel, style: tgText(16, color: Tg.subtitle)),
        onTap: onCustom,
      ),
    ]);
  }

  Widget _footnote(String text) => Padding(
        padding: const EdgeInsets.fromLTRB(28, 8, 28, 0),
        child: Text(text, style: tgText(13, color: Tg.subtitle)),
      );
}
