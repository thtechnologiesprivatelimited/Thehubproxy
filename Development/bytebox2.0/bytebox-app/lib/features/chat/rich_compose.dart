import 'package:flutter/material.dart';

import 'tg_theme.dart';

/// Bottom-sheet poll composer: a question + 2–10 options. Returns
/// `{question, options}` via Navigator.pop. Shared by channels and DMs/groups.
class PollComposer extends StatefulWidget {
  const PollComposer({super.key});
  @override
  State<PollComposer> createState() => _PollComposerState();
}

class _PollComposerState extends State<PollComposer> {
  final _question = TextEditingController();
  final List<TextEditingController> _options = [TextEditingController(), TextEditingController()];

  @override
  void dispose() {
    _question.dispose();
    for (final c in _options) {
      c.dispose();
    }
    super.dispose();
  }

  void _submit() {
    final q = _question.text.trim();
    final opts = _options.map((c) => c.text.trim()).where((s) => s.isNotEmpty).toList();
    if (q.isEmpty || opts.length < 2) return;
    Navigator.pop(context, {'question': q, 'options': opts});
  }

  InputDecoration _dec(String hint) => InputDecoration(
        isDense: true,
        hintText: hint,
        hintStyle: tgText(15, color: Tg.placeholder, letterSpacing: 0),
        filled: true,
        fillColor: Tg.searchBg,
        contentPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 11),
        border: OutlineInputBorder(borderRadius: BorderRadius.circular(10), borderSide: BorderSide.none),
      );

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.of(context).viewInsets.bottom),
      child: SafeArea(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 14, 16, 16),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(children: [
                Text('New poll', style: tgText(17, color: Tg.title, weight: FontWeight.w600, letterSpacing: 0)),
                const Spacer(),
                TextButton(onPressed: _submit, child: Text('Create', style: tgText(16, color: Tg.accent, weight: FontWeight.w600, letterSpacing: 0))),
              ]),
              const SizedBox(height: 6),
              TextField(controller: _question, style: tgText(15.5, color: Tg.title, letterSpacing: 0), decoration: _dec('Ask a question')),
              const SizedBox(height: 12),
              for (var i = 0; i < _options.length; i++)
                Padding(
                  padding: const EdgeInsets.only(bottom: 8),
                  child: TextField(controller: _options[i], style: tgText(15.5, color: Tg.title, letterSpacing: 0), decoration: _dec('Option ${i + 1}')),
                ),
              if (_options.length < 10)
                TextButton.icon(
                  onPressed: () => setState(() => _options.add(TextEditingController())),
                  icon: const Icon(Icons.add_rounded, color: Tg.accent, size: 20),
                  label: Text('Add option', style: tgText(15, color: Tg.accent, letterSpacing: 0)),
                ),
            ],
          ),
        ),
      ),
    );
  }
}

/// Simple contact composer dialog: name + phone. Returns `{name, phone}`.
class ContactDialog extends StatefulWidget {
  const ContactDialog({super.key});
  @override
  State<ContactDialog> createState() => _ContactDialogState();
}

class _ContactDialogState extends State<ContactDialog> {
  final _name = TextEditingController();
  final _phone = TextEditingController();

  @override
  void dispose() {
    _name.dispose();
    _phone.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      backgroundColor: Colors.white,
      title: Text('Share a contact', style: tgText(17, color: Tg.title, weight: FontWeight.w600, letterSpacing: 0)),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          TextField(controller: _name, style: tgText(15.5, color: Tg.title, letterSpacing: 0), decoration: InputDecoration(hintText: 'Name', hintStyle: tgText(15, color: Tg.placeholder, letterSpacing: 0))),
          const SizedBox(height: 8),
          TextField(controller: _phone, keyboardType: TextInputType.phone, style: tgText(15.5, color: Tg.title, letterSpacing: 0), decoration: InputDecoration(hintText: 'Phone', hintStyle: tgText(15, color: Tg.placeholder, letterSpacing: 0))),
        ],
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: Text('Cancel', style: tgText(15, color: Tg.subtitle, letterSpacing: 0))),
        TextButton(
          onPressed: () {
            final n = _name.text.trim();
            final p = _phone.text.trim();
            if (n.isEmpty && p.isEmpty) return;
            Navigator.pop(context, {'name': n, 'phone': p});
          },
          child: Text('Share', style: tgText(15, color: Tg.accent, weight: FontWeight.w700, letterSpacing: 0)),
        ),
      ],
    );
  }
}
