import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import 'tg_theme.dart';

/// Searches a channel's posts by text.
class ChannelSearchScreen extends ConsumerStatefulWidget {
  final String channelId;
  const ChannelSearchScreen({super.key, required this.channelId});

  @override
  ConsumerState<ChannelSearchScreen> createState() => _ChannelSearchScreenState();
}

class _ChannelSearchScreenState extends ConsumerState<ChannelSearchScreen> {
  final _controller = TextEditingController();
  Timer? _debounce;
  Future<List<ChannelPost>>? _future;
  String _q = '';

  @override
  void dispose() {
    _debounce?.cancel();
    _controller.dispose();
    super.dispose();
  }

  void _onChanged(String v) {
    _q = v.trim();
    _debounce?.cancel();
    _debounce = Timer(const Duration(milliseconds: 350), () {
      setState(() {
        _future = _q.length < 2
            ? null
            : ref.read(apiClientProvider).searchChannelPosts(widget.channelId, _q);
      });
    });
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: Tg.listBg,
      appBar: AppBar(
        backgroundColor: Tg.barBg,
        elevation: 0,
        iconTheme: const IconThemeData(color: Tg.accent),
        titleSpacing: 0,
        title: TextField(
          controller: _controller,
          autofocus: true,
          style: tgText(16, color: Tg.title),
          cursorColor: Tg.accent,
          onChanged: _onChanged,
          decoration: InputDecoration(
            hintText: 'Search posts',
            hintStyle: tgText(16, color: Tg.placeholder),
            border: InputBorder.none,
          ),
        ),
      ),
      body: _future == null
          ? Center(child: Text('Search this channel', style: tgText(15, color: Tg.subtitle)))
          : FutureBuilder<List<ChannelPost>>(
              future: _future,
              builder: (context, snap) {
                if (snap.connectionState == ConnectionState.waiting) {
                  return const Center(child: CircularProgressIndicator(color: Tg.accent));
                }
                final hits = snap.data ?? const <ChannelPost>[];
                if (hits.isEmpty) {
                  return Center(child: Text('No posts found', style: tgText(15, color: Tg.subtitle)));
                }
                return ListView.separated(
                  itemCount: hits.length,
                  separatorBuilder: (_, _) => const Divider(height: 0.6, color: Tg.separator),
                  itemBuilder: (_, i) => ListTile(
                    leading: hits[i].pinned ? const Icon(Icons.push_pin_rounded, size: 18, color: Tg.accent) : null,
                    title: Text(hits[i].body, maxLines: 3, overflow: TextOverflow.ellipsis, style: tgText(16, color: Tg.title)),
                    subtitle: Text('${hits[i].views} views', style: tgText(13, color: Tg.subtitle)),
                  ),
                );
              },
            ),
    );
  }
}
