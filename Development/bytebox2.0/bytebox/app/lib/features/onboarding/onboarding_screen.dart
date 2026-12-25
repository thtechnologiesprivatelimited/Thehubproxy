import 'package:flutter/material.dart';
import 'package:flutter_animate/flutter_animate.dart';

import 'package:bytebox_app/theme/tokens.dart';
import 'package:bytebox_app/theme/typography.dart';
import 'package:bytebox_app/widgets/buttons.dart';

/// First-run onboarding: a clean 3-page story on the light canvas. Each page
/// shows a big rounded blue medallion, a bold dark headline, a gray subline,
/// page dots and a primary CTA, with a Skip shortcut up top.
class OnboardingScreen extends StatefulWidget {
  final VoidCallback onDone;
  const OnboardingScreen({super.key, required this.onDone});

  @override
  State<OnboardingScreen> createState() => _OnboardingScreenState();
}

class _OnboardingScreenState extends State<OnboardingScreen> {
  final _controller = PageController();
  int _page = 0;

  static const _panels = <_PanelData>[
    _PanelData(
      icon: Icons.cloud_done_rounded,
      headline: 'A terabyte, free',
      // Never promise "no ads" here — the free tier HAS ads, and a false claim
      // on the first screen is store-policy bait (the iOS metadata rejection
      // was for exactly this claim family).
      subline: 'Back up every photo and video. 1 TB of space, on us.',
    ),
    _PanelData(
      icon: Icons.play_circle_fill_rounded,
      headline: 'Plays the moment it lands',
      subline: 'Stream any video instantly, in beautiful quality, straight from the cloud.',
    ),
    _PanelData(
      icon: Icons.ios_share_rounded,
      headline: 'Share with a tap',
      subline: 'Send a link. They watch right away, then save it to their own ByteBox.',
    ),
  ];

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  void _next() {
    if (_page >= _panels.length - 1) {
      widget.onDone();
    } else {
      _controller.nextPage(duration: AppDur.standard, curve: Curves.easeOutCubic);
    }
  }

  @override
  Widget build(BuildContext context) {
    final isLast = _page == _panels.length - 1;

    return Scaffold(
      backgroundColor: AppColors.canvas,
      body: DecoratedBox(
        decoration: BoxDecoration(gradient: AppGradients.canvasRadial),
        child: SafeArea(
          child: Column(
            children: [
              // Top bar: brand wordmark + Skip shortcut.
              Padding(
                padding: const EdgeInsets.fromLTRB(20, 10, 12, 0),
                child: Row(
                  children: [
                    Container(
                      width: 26,
                      height: 26,
                      decoration: BoxDecoration(
                        borderRadius: BorderRadius.circular(8),
                        gradient: AppGradients.button,
                      ),
                      child: const Icon(Icons.cloud_rounded, size: 16, color: AppColors.textOnAccent),
                    ),
                    const SizedBox(width: 8),
                    Text('ByteBox', style: AppText.title()),
                    const Spacer(),
                    if (!isLast)
                      TextButton(
                        onPressed: widget.onDone,
                        child: Text('Skip', style: AppText.body(color: AppColors.textSecondary)),
                      ),
                  ],
                ),
              ),
              Expanded(
                child: PageView.builder(
                  controller: _controller,
                  onPageChanged: (i) => setState(() => _page = i),
                  itemCount: _panels.length,
                  itemBuilder: (_, i) => _Panel(index: i, data: _panels[i]),
                ),
              ),
              Padding(
                padding: const EdgeInsets.fromLTRB(24, 8, 24, 16),
                child: Column(
                  children: [
                    Row(
                      mainAxisAlignment: MainAxisAlignment.center,
                      children: [
                        for (var i = 0; i < _panels.length; i++) _Dot(active: i == _page),
                      ],
                    ),
                    const SizedBox(height: 24),
                    GradientButton(
                      label: isLast ? 'Get started' : 'Next',
                      icon: isLast ? Icons.arrow_forward_rounded : null,
                      onPressed: _next,
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _PanelData {
  final IconData icon;
  final String headline;
  final String subline;
  const _PanelData({required this.icon, required this.headline, required this.subline});
}

class _Panel extends StatelessWidget {
  final int index;
  final _PanelData data;
  const _Panel({required this.index, required this.data});

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 32),
      child: Column(
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          _Medallion(icon: data.icon)
              .animate(key: ValueKey('motif-$index'))
              .fadeIn(duration: AppDur.entrance)
              .slideY(begin: 0.06, curve: Curves.easeOutCubic),
          const SizedBox(height: 48),
          Text(data.headline, style: AppText.display(), textAlign: TextAlign.center)
              .animate(key: ValueKey('head-$index'))
              .fadeIn(duration: AppDur.entrance, delay: const Duration(milliseconds: 60)),
          const SizedBox(height: 14),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 8),
            child: Text(
              data.subline,
              style: AppText.body(color: AppColors.textSecondary),
              textAlign: TextAlign.center,
            ),
          )
              .animate(key: ValueKey('sub-$index'))
              .fadeIn(duration: AppDur.entrance, delay: const Duration(milliseconds: 120)),
        ],
      ),
    );
  }
}

/// A big rounded blue-tinted medallion holding a single accent glyph: a soft
/// light-blue halo, a white inner disc with the brand-gradient icon on top.
class _Medallion extends StatelessWidget {
  final IconData icon;
  const _Medallion({required this.icon});

  @override
  Widget build(BuildContext context) {
    return Container(
      width: 188,
      height: 188,
      decoration: BoxDecoration(
        shape: BoxShape.circle,
        color: AppColors.bannerTint,
        boxShadow: [auroraGlow(AppColors.primary, opacity: 0.12, blur: 32, offset: const Offset(0, 12))],
      ),
      child: Center(
        child: Container(
          width: 132,
          height: 132,
          decoration: BoxDecoration(
            shape: BoxShape.circle,
            color: AppColors.surface,
            border: Border.all(color: AppColors.borderGlass, width: 1),
            boxShadow: [cardShadow],
          ),
          child: ShaderMask(
            shaderCallback: (rect) => AppGradients.aurora.createShader(rect),
            blendMode: BlendMode.srcIn,
            child: Icon(icon, size: 64, color: AppColors.primary),
          ),
        ),
      ),
    );
  }
}

/// A page indicator — inactive 6px gray dot, active a 20×6 blue-gradient pill.
class _Dot extends StatelessWidget {
  final bool active;
  const _Dot({required this.active});

  @override
  Widget build(BuildContext context) {
    return AnimatedContainer(
      duration: AppDur.standard,
      curve: Curves.easeOutCubic,
      margin: const EdgeInsets.symmetric(horizontal: 4),
      width: active ? 20 : 6,
      height: 6,
      decoration: BoxDecoration(
        gradient: active ? AppGradients.button : null,
        color: active ? null : AppColors.borderGlass,
        borderRadius: BorderRadius.circular(3),
      ),
    );
  }
}
