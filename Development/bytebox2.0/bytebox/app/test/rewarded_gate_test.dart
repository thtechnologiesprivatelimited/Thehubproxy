import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:bytebox_app/ads/rewarded_gate.dart';

void main() {
  testWidgets('declining the ad does not perform the gated action', (tester) async {
    // The ad is the price of the download, so "Not now" has to mean no
    // download. This is pinned because the opposite was tried and reverted:
    // proceeding on decline makes the ad optional, and nobody watches an
    // optional ad.
    var proceeded = false;
    await tester.pumpWidget(MaterialApp(
      home: Builder(
        builder: (context) => ElevatedButton(
          onPressed: () => showRewardedOptIn(
            context,
            title: 'Watch an ad to download',
            message: 'msg',
            cta: 'Watch ad',
            placement: 'test',
            proceed: () => proceeded = true,
          ),
          child: const Text('go'),
        ),
      ),
    ));
    await tester.tap(find.text('go'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Not now'));
    await tester.pumpAndSettle();
    expect(proceeded, isFalse);
  });
}
