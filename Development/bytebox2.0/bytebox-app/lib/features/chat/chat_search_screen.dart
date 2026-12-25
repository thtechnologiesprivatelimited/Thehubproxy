import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import 'tg_theme.dart';

/// Searches messages within a single conversation by text.
class ChatSearchScreen extends ConsumerStatefulWidget {
  final String conversationId;
  const ChatSearchScreen({super.key, required this.conversationId});

  @override
  ConsumerState<ChatSearchScreen> createState() => _ChatSearchScreenState();
}

class _ChatSearchScreenState extends ConsumerState<ChatSearchScreen> {
  final _controller = TextEditingController();
  Timer? _debounce;
  Future<List<Message>>? _future;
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
            : ref.read(apiClientProvider).searchConversationMessages(widget.conversationId, _q);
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
            hintText: 'Search messages',
            hintStyle: tgText(16, color: Tg.placeholder),
            border: InputBorder.none,
          ),
        ),
      ),
      body: _future == null
          ? Center(child: Text('Search this chat', style: tgText(15, color: Tg.subtitle)))
          : FutureBuilder<List<Message>>(
              future: _future,
              builder: (context, snap) {
                if (snap.connectionState == ConnectionState.waiting) {
                  return const Center(child: CircularProgressIndicator(color: Tg.accent));
                }
                final hits = snap.data ?? const <Message>[];
                if (hits.isEmpty) {
                  return Center(child: Text('No messages found', style: tgText(15, color: Tg.subtitle)));
                }
                return ListView.separated(
                  itemCount: hits.length,
                  separatorBuilder: (_, _) => const Divider(height: 0.6, color: Tg.separator),
                  itemBuilder: (_, i) {
                    final m = hits[i];
                    return ListTile(
                      title: Text(m.body, maxLines: 2, overflow: TextOverflow.ellipsis, style: tgText(16, color: Tg.title)),
                      subtitle: Text(_when(m.createdAt), style: tgText(13, color: Tg.subtitle)),
                    );
                  },
                );
              },
            ),
    );
  }

  String _when(String? iso) {
    if (iso == null) return '';
    final t = DateTime.tryParse(iso)?.toLocal();
    return t == null ? '' : DateFormat('MMM d, h:mm a').format(t);
  }
}
