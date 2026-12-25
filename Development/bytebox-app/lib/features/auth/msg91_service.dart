import 'package:flutter/foundation.dart';
import 'package:sendotp_flutter_sdk/sendotp_flutter_sdk.dart';

import '../../core/env.dart';

/// Thrown by the MSG91 OTP widget with a user-friendly message.
class Msg91Exception implements Exception {
  final String message;
  Msg91Exception(this.message);
  @override
  String toString() => message;
}

/// Wraps the MSG91 hosted OTP widget (sendotp_flutter_sdk). The widget sends and
/// verifies the SMS OTP through MSG91's DLT-approved config and returns an access
/// token, which the backend (`POST /v1/auth/msg91/verify`) re-verifies to issue a
/// session.
class Msg91Service {
  static void init() {
    if (Env.msg91WidgetId.isEmpty || Env.msg91TokenAuth.isEmpty) return;
    OTPWidget.initializeWidget(Env.msg91WidgetId, Env.msg91TokenAuth);
  }

  /// Sends an OTP to [phoneDigits] (country code + number, no '+'); returns the
  /// reqId carried to verify.
  static Future<String> sendOtp(String phoneDigits) =>
      _message('sendOTP', () => OTPWidget.sendOTP({'identifier': phoneDigits}));

  /// Verifies [otp] against [reqId]; returns MSG91's access token (JWT).
  static Future<String> verifyOtp({required String reqId, required String otp}) =>
      _message('verifyOTP', () => OTPWidget.verifyOTP({'reqId': reqId, 'otp': otp}));

  /// Resends the OTP for an existing [reqId].
  static Future<String> retryOtp(String reqId) =>
      _message('retryOTP', () => OTPWidget.retryOTP({'reqId': reqId}));

  static Future<String> _message(String op, Future<Map<String, dynamic>?> Function() call) async {
    Map<String, dynamic>? res;
    try {
      res = await call();
    } catch (e) {
      debugPrint('[msg91] $op threw: $e');
      throw Msg91Exception('Phone verification is unavailable right now.');
    }
    if (res == null) {
      throw Msg91Exception('Phone verification is unavailable right now.');
    }
    final type = res['type']?.toString();
    final message = res['message']?.toString() ?? '';
    debugPrint('[msg91] $op -> type=$type${type == 'success' ? '' : ' "$message"'}');
    if (type == 'success' && message.isNotEmpty) return message;
    throw Msg91Exception(_friendly(message));
  }

  static String _friendly(String m) {
    final s = m.toLowerCase();
    if (s.contains('invalid') && s.contains('otp')) return 'That code is incorrect. Try again.';
    if (s.contains('expire')) return 'That code expired. Request a new one.';
    if (s.contains('limit') || s.contains('exceed') || s.contains('max')) return 'Too many attempts. Please wait a bit.';
    return m.isNotEmpty ? m : 'Could not verify. Please try again.';
  }
}
