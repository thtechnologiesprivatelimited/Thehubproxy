import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api_client.dart';
import '../../core/models.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import 'chat_thread_screen.dart';

/// Opens a chat thread from a conversation id alone.
///
/// Chat and reaction pushes deep-link to `/chat/<conversationId>`, but
/// [ChatThreadScreen] needs a full [Conversation] and the API has no
/// single-conversation endpoint — so resolve it from the conversation list,
/// then swap this screen out for the real thread.
///
/// Uses `pushReplacement` so Back returns to wherever the user was rather than
/// to a dead spinner.
class ChatThreadLoader extends ConsumerStatefulWidget {
  final String conversationId;
  const ChatThreadLoader({super.key, required this.conversationId});

  @override
  ConsumerState<ChatThreadLoader> createState() => _ChatThreadLoaderState();
}

class _ChatThreadLoaderState extends ConsumerState<ChatThreadLoader> {
  String? _error;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) => _resolve());
  }

  Future<void> _resolve() async {
    try {
      final convs = await ref.read(apiClientProvider).listConversations();
      Conversation? match;
      for (final c in convs) {
        if (c.id == widget.conversationId) {
          match = c;
          break;
        }
      }
      if (!mounted) return;
      if (match == null) {
        // Left the group, chat deleted, or signed in as someone else.
        setState(() => _error = 'This conversation is no longer available.');
        return;
      }
      Navigator.of(context).pushReplacement(
        MaterialPageRoute(builder: (_) => ChatThreadScreen(conversation: match!)),
      );
    } catch (_) {
      if (!mounted) return;
      setState(() => _error = "Couldn't open this chat. Check your connection.");
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: AppColors.canvas,
      appBar: AppBar(
        backgroundColor: AppColors.surface,
        elevation: 0,
        iconTheme: IconThemeData(color: AppColors.textPrimary),
      ),
      body: Center(
        child: _error == null
            ? const CircularProgressIndicator()
            : Padding(
                padding: const EdgeInsets.symmetric(horizontal: 32),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(Icons.chat_bubble_outline_rounded,
                        size: 44, color: AppColors.textSecondary),
                    const SizedBox(height: 12),
                    Text(_error!,
                        textAlign: TextAlign.center, style: AppText.body()),
                    const SizedBox(height: 16),
                    TextButton(
                      onPressed: () {
                        setState(() => _error = null);
                        _resolve();
                      },
                      child: const Text('Try again'),
                    ),
                  ],
                ),
              ),
      ),
    );
  }
}
