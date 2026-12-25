import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/analytics.dart';
import '../../core/models.dart';
import '../../core/session.dart';
import '../../theme/tokens.dart';
import '../../theme/typography.dart';
import '../../widgets/glass.dart';
import '../../widgets/file_tiles.dart';
import '../backup/backup_screen.dart';
import '../billing/pricing_screen.dart';
import '../files/file_actions.dart';
import '../files/files_providers.dart';
import '../files/files_screen.dart';
import 'byte_ai_engine.dart';

class _Msg {
  final bool isUser;
  final String? text; // user text
  final ByteAiReply? reply; // assistant reply
  const _Msg.user(this.text) : isUser = true, reply = null;
  const _Msg.bot(this.reply) : isUser = false, text = null;
}

class ByteAiScreen extends ConsumerStatefulWidget {
  const ByteAiScreen({super.key});

  @override
  ConsumerState<ByteAiScreen> createState() => _ByteAiScreenState();
}

class _ByteAiScreenState extends ConsumerState<ByteAiScreen> {
  final _input = TextEditingController();
  final _scroll = ScrollController();
  final _messages = <_Msg>[];

  @override
  void initState() {
    super.initState();
    ref.read(analyticsProvider).screenOpened('byteai');
  }

  static const _suggestions = [
    ('Find my videos', Icons.play_circle_fill_rounded),
    ("What's using my space?", Icons.donut_large_rounded),
    ('Free up space', Icons.cleaning_services_rounded),
    ('How many photos do I have?', Icons.image_rounded),
  ];

  void _send(String raw) {
    final q = raw.trim();
    if (q.isEmpty) return;
    final files = ref.read(rootListingProvider).asData?.value.files ?? const <FileItem>[];
    final user = ref.read(sessionProvider).user;
    final reply = ByteAiEngine(files: files, user: user).respond(q);
    setState(() {
      _messages.add(_Msg.user(q));
      _messages.add(_Msg.bot(reply));
      _input.clear();
    });
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (_scroll.hasClients) _scroll.animateTo(_scroll.position.maxScrollExtent + 240, duration: AppDur.standard, curve: Curves.easeOut);
    });
  }

  @override
  void dispose() {
    _input.dispose();
    _scroll.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(20, 14, 20, 6),
          child: Row(children: [
            Container(
              width: 30, height: 30,
              decoration: BoxDecoration(gradient: AppGradients.fab, borderRadius: BorderRadius.circular(9)),
              child: const Icon(Icons.auto_awesome_rounded, color: Colors.white, size: 18),
            ),
            const SizedBox(width: 10),
            Text('Byte AI', style: AppText.h1().copyWith(fontSize: 24)),
            const Spacer(),
            if (_messages.isNotEmpty)
              TextButton(onPressed: () => setState(_messages.clear), child: Text('Clear', style: AppText.caption(color: AppColors.primary))),
          ]),
        ),
        Expanded(child: _messages.isEmpty ? _intro() : _chat()),
        _inputBar(),
      ],
    );
  }

  Widget _intro() {
    return SingleChildScrollView(
      padding: const EdgeInsets.fromLTRB(20, 12, 20, 12),
      child: Column(
        children: [
          const SizedBox(height: 18),
          Container(
            width: 86, height: 86,
            decoration: BoxDecoration(
              shape: BoxShape.circle,
              gradient: AppGradients.fab,
              boxShadow: [BoxShadow(color: AppColors.primary.withValues(alpha: 0.4), blurRadius: 30, spreadRadius: 2)],
            ),
            child: const Icon(Icons.auto_awesome_rounded, color: Colors.white, size: 40),
          ),
          const SizedBox(height: 16),
          Text('Byte AI', style: AppText.h1()),
          const SizedBox(height: 8),
          Text("Your cloud assistant. Find files, break down your storage, and free up space — no typing required.",
              textAlign: TextAlign.center, style: AppText.body(color: AppColors.textSecondary)),
          const SizedBox(height: 22),
          Align(alignment: Alignment.centerLeft, child: const SectionEyebrow('Try asking', padding: EdgeInsets.zero)),
          const SizedBox(height: 10),
          GridView.count(
            crossAxisCount: 2, shrinkWrap: true, physics: const NeverScrollableScrollPhysics(),
            mainAxisSpacing: 10, crossAxisSpacing: 10, childAspectRatio: 1.55,
            children: [
              for (final s in _suggestions)
                GlassCard(
                  padding: const EdgeInsets.all(14),
                  onTap: () => _send(s.$1),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Container(
                        width: 38, height: 38,
                        decoration: BoxDecoration(color: AppColors.primary.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(11)),
                        child: Icon(s.$2, color: AppColors.primary, size: 20),
                      ),
                      Text(s.$1, style: AppText.body(color: AppColors.textPrimary).copyWith(fontWeight: FontWeight.w600, height: 1.2)),
                    ],
                  ),
                ),
            ],
          ),
        ],
      ),
    );
  }

  Widget _chat() {
    return ListView.builder(
      controller: _scroll,
      padding: const EdgeInsets.fromLTRB(16, 8, 16, 8),
      itemCount: _messages.length,
      itemBuilder: (_, i) => _messages[i].isUser ? _userBubble(_messages[i].text!) : _botBubble(_messages[i].reply!),
    );
  }

  Widget _userBubble(String text) {
    return Align(
      alignment: Alignment.centerRight,
      child: Container(
        margin: const EdgeInsets.only(bottom: 10, left: 48),
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
        decoration: const BoxDecoration(
          gradient: AppGradients.button,
          borderRadius: BorderRadius.only(topLeft: Radius.circular(16), topRight: Radius.circular(16), bottomLeft: Radius.circular(16), bottomRight: Radius.circular(4)),
        ),
        child: Text(text, style: AppText.body(color: Colors.white)),
      ),
    );
  }

  Widget _botBubble(ByteAiReply r) {
    return Align(
      alignment: Alignment.centerLeft,
      child: Container(
        margin: const EdgeInsets.only(bottom: 12, right: 36),
        child: GlassCard(
          padding: const EdgeInsets.all(13),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Icon(r.icon, color: AppColors.primary, size: 18),
                const SizedBox(width: 8),
                Expanded(child: Text(r.text, style: AppText.body(color: AppColors.textPrimary).copyWith(height: 1.3))),
              ]),
              if (r.stats.isNotEmpty) ...[
                const SizedBox(height: 12),
                for (final s in r.stats) _statBar(s),
              ],
              if (r.files.isNotEmpty) ...[
                const SizedBox(height: 10),
                for (final f in r.files) _resultRow(f),
              ],
              if (r.actionLabel != null) ...[
                const SizedBox(height: 10),
                GestureDetector(
                  onTap: () => _runAction(r.actionRoute),
                  child: Container(
                    padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
                    decoration: BoxDecoration(gradient: AppGradients.button, borderRadius: BorderRadius.circular(AppRadii.chip)),
                    child: Text(r.actionLabel!, style: AppText.caption(color: Colors.white).copyWith(fontWeight: FontWeight.w700)),
                  ),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }

  Widget _statBar(StatBar s) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(children: [
            Text(s.label, style: AppText.caption(color: AppColors.textPrimary).copyWith(fontWeight: FontWeight.w600)),
            const Spacer(),
            Text(s.value, style: AppText.tabular(AppText.caption(color: AppColors.textSecondary))),
          ]),
          const SizedBox(height: 4),
          ClipRRect(
            borderRadius: BorderRadius.circular(4),
            child: LinearProgressIndicator(value: s.fraction.clamp(0.04, 1.0), minHeight: 6, backgroundColor: AppColors.canvas, color: s.color),
          ),
        ],
      ),
    );
  }

  Widget _resultRow(FileItem f) {
    return Padding(
      padding: const EdgeInsets.only(top: 8),
      child: GestureDetector(
        onTap: () => openFile(context, ref, f),
        behavior: HitTestBehavior.opaque,
        child: Row(children: [
          AuroraIconTile(icon: iconForKind(f.kind), size: 36, iconSize: 18),
          const SizedBox(width: 10),
          Expanded(child: Text(f.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: AppText.body(color: AppColors.textPrimary).copyWith(fontWeight: FontWeight.w600))),
          const SizedBox(width: 8),
          Text(formatBytes(f.sizeBytes), style: AppText.tabular(AppText.caption())),
        ]),
      ),
    );
  }

  void _runAction(String? route) {
    final w = switch (route) {
      'files' => const FilesScreen(),
      'backup' => const BackupScreen(),
      'premium' => const PricingScreen(source: 'byteai'),
      _ => null,
    };
    if (w != null) Navigator.of(context).push(MaterialPageRoute(builder: (_) => w));
  }

  Widget _inputBar() {
    return Container(
      padding: EdgeInsets.fromLTRB(14, 8, 14, 12 + 66 + MediaQuery.of(context).viewPadding.bottom),
      decoration: const BoxDecoration(
        color: AppColors.surface,
        border: Border(top: BorderSide(color: AppColors.borderSubtle, width: 1)),
      ),
      child: Row(children: [
        Expanded(
          child: Container(
            decoration: BoxDecoration(color: AppColors.canvas, borderRadius: BorderRadius.circular(24), border: Border.all(color: AppColors.borderSubtle)),
            padding: const EdgeInsets.symmetric(horizontal: 16),
            child: TextField(
              controller: _input,
              textInputAction: TextInputAction.send,
              onSubmitted: _send,
              style: AppText.body(color: AppColors.textPrimary),
              decoration: InputDecoration(
                hintText: 'Ask Byte AI…',
                hintStyle: AppText.body(color: AppColors.textTertiary),
                border: InputBorder.none,
                isDense: true,
                contentPadding: const EdgeInsets.symmetric(vertical: 12),
              ),
            ),
          ),
        ),
        const SizedBox(width: 10),
        GestureDetector(
          onTap: () => _send(_input.text),
          child: Container(
            width: 44, height: 44,
            decoration: const BoxDecoration(shape: BoxShape.circle, gradient: AppGradients.fab),
            child: const Icon(Icons.arrow_upward_rounded, color: Colors.white, size: 22),
          ),
        ),
      ]),
    );
  }
}
