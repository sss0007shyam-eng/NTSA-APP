import 'dart:async';
import 'package:dio/dio.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:firebase_core/firebase_core.dart';
import 'package:flutter/foundation.dart';
import 'package:image_picker/image_picker.dart';
import '../core/api_client.dart';
import '../core/image_upload.dart';
import '../models/user.dart';
import '../services/push_service.dart';

/// Real customer sign-in goes through Firebase (phone OTP / Google) once the
/// client hands over those credentials -> Backend's POST /auth/firebase.
/// Until then we use the Backend's built-in POST /auth/demo so the rest of
/// the app can be built and tested end-to-end today.
class AuthProvider extends ChangeNotifier {
  AppUser? user;
  /// 'CUSTOMER' | 'VENDOR' for the restored/stored session token.
  String? role;
  bool loading = false;
  String? error;

  /// Stored when Firebase's codeSent callback fires, to build the credential.
  String? _verificationId;

  /// Real Firebase phone-OTP runs on Android (where Firebase is initialised);
  /// the web build has no Firebase config and keeps the demo login.
  bool get _firebaseReady => !kIsWeb && Firebase.apps.isNotEmpty;

  bool get isSignedIn => user != null;

  /// True only for a customer session; see [restore] for vendor sessions.
  Future<bool> restoreSession() async {
    try {
      return (await restore())?['role'] == 'CUSTOMER';
    } catch (_) {
      return false;
    }
  }

  /// Checks the stored token against GET /me and returns that body (with its
  /// `role`), or null when there's no valid session. Only a 401/403 clears the
  /// token; other failures (e.g. offline) rethrow so the session survives.
  Future<Map<String, dynamic>?> restore() async {
    if (!await ApiClient.instance.hasToken) return null;
    try {
      final me = await ApiClient.instance.get('/me', notifyUnauthorized: false) as Map<String, dynamic>;
      role = me['role'] as String? ?? 'CUSTOMER';
      user = role == 'CUSTOMER' ? AppUser.fromJson(me) : null;
      if (user != null) unawaited(PushService.instance.register());
      notifyListeners();
      return me;
    } on ApiException catch (e) {
      if (e.statusCode != 401 && e.statusCode != 403) rethrow;
      await ApiClient.instance.clearToken();
      return null;
    }
  }

  /// Forgets the customer in memory without touching the stored token, e.g.
  /// once a vendor login has replaced it.
  void clearUser() {
    user = null;
    role = null;
    notifyListeners();
  }

  /// Asks the Backend for a demo OTP for [phone] (10 digits). Until real SMS
  /// is wired in, the demo Backend returns the code itself as `demoOtp` so the
  /// OTP screen can show it; returns that response, or null with [error] set.
  Future<Map<String, dynamic>?> requestOtp(String phone) async {
    loading = true;
    error = null;
    notifyListeners();
    try {
      if (!_firebaseReady) {
        // Web / no-Firebase build: the backend hands the OTP back itself.
        return await ApiClient.instance.post('/auth/demo/otp', data: {'phone': phone}) as Map<String, dynamic>;
      }
      // Android: Firebase sends the SMS (or a test number's fixed code).
      final completer = Completer<Map<String, dynamic>?>();
      await FirebaseAuth.instance.verifyPhoneNumber(
        phoneNumber: '+91$phone',
        timeout: const Duration(seconds: 60),
        verificationCompleted: (_) {
          // Android auto-retrieval may fire; the user still types the code on
          // the next screen, so there's nothing to do here.
        },
        verificationFailed: (e) {
          error = _firebaseError(e);
          if (!completer.isCompleted) completer.complete(null);
        },
        codeSent: (verificationId, _) {
          _verificationId = verificationId;
          if (!completer.isCompleted) completer.complete({'resendInSeconds': 60});
        },
        codeAutoRetrievalTimeout: (verificationId) {
          _verificationId = verificationId;
        },
      );
      return await completer.future;
    } catch (e) {
      error = e.toString();
      return null;
    } finally {
      loading = false;
      notifyListeners();
    }
  }

  String _firebaseError(FirebaseAuthException e) {
    switch (e.code) {
      case 'invalid-verification-code':
        return 'That OTP is incorrect. Please try again.';
      case 'invalid-phone-number':
        return 'That phone number looks invalid.';
      case 'too-many-requests':
        return 'Too many attempts. Please try again in a while.';
      case 'session-expired':
        return 'The code expired. Please resend the OTP.';
      default:
        return e.message ?? 'Verification failed. Please try again.';
    }
  }

  /// "Continue with Google": Firebase opens Google's own account picker, then
  /// the Firebase ID token is swapped for our session at POST /auth/firebase,
  /// exactly like a phone sign-in. Returns false (with [error] set) on failure
  /// and also when the customer just closes the picker ([error] stays null).
  Future<bool> continueWithGoogle() async {
    loading = true;
    error = null;
    notifyListeners();
    try {
      if (!_firebaseReady) throw Exception('Google sign-in is not available on this device');
      final provider = GoogleAuthProvider()..setCustomParameters({'prompt': 'select_account'});
      final result = await FirebaseAuth.instance.signInWithProvider(provider);
      final idToken = await result.user?.getIdToken();
      if (idToken == null) throw Exception('Could not get a Firebase token');
      final data = await ApiClient.instance.post('/auth/firebase', data: {'idToken': idToken}) as Map<String, dynamic>;
      await ApiClient.instance.saveToken(data['token'] as String);
      role = 'CUSTOMER';
      user = AppUser.fromJson(data['user'] as Map<String, dynamic>);
      unawaited(PushService.instance.register());
      return true;
    } on FirebaseAuthException catch (e) {
      // Closing Google's window is not an error worth showing.
      if (e.code == 'web-context-canceled' || e.code == 'canceled' || e.code == 'user-cancelled') return false;
      error = _firebaseError(e);
      return false;
    } catch (e) {
      error = e.toString();
      return false;
    } finally {
      loading = false;
      notifyListeners();
    }
  }

  /// [phone] + [otp] sign in that number's own account (the OTP comes from
  /// [requestOtp]). Omit both (e.g. for the Google/Apple buttons, which have no
  /// number to key off) to use the single shared demo account.
  Future<bool> continueWithDemo({String? phone, String? otp}) async {
    loading = true;
    error = null;
    notifyListeners();
    try {
      // Android phone sign-in: verify the code with Firebase, then swap the
      // Firebase ID token for our own session at POST /auth/firebase.
      if (_firebaseReady && phone != null && phone.isNotEmpty && otp != null && _verificationId != null) {
        final credential = PhoneAuthProvider.credential(verificationId: _verificationId!, smsCode: otp);
        final result = await FirebaseAuth.instance.signInWithCredential(credential);
        final idToken = await result.user?.getIdToken();
        if (idToken == null) throw Exception('Could not get a Firebase token');
        final data = await ApiClient.instance.post('/auth/firebase', data: {'idToken': idToken}) as Map<String, dynamic>;
        await ApiClient.instance.saveToken(data['token'] as String);
        role = 'CUSTOMER';
        user = AppUser.fromJson(data['user'] as Map<String, dynamic>);
        unawaited(PushService.instance.register());
        return true;
      }
      // Web, or the Google/Apple buttons (no phone): the backend's demo login.
      final data = await ApiClient.instance.post('/auth/demo', data: {if (phone != null && phone.isNotEmpty) 'phone': phone, 'otp': ?otp}) as Map<String, dynamic>;
      await ApiClient.instance.saveToken(data['token'] as String);
      role = 'CUSTOMER';
      user = AppUser.fromJson(data['user'] as Map<String, dynamic>);
      return true;
    } on FirebaseAuthException catch (e) {
      error = _firebaseError(e);
      return false;
    } catch (e) {
      error = e.toString();
      return false;
    } finally {
      loading = false;
      notifyListeners();
    }
  }

  /// Lets the customer set their display name and/or profile photo (Account
  /// screen -> Edit Profile). Photo bytes go straight to the Backend, which
  /// hosts them the same way as product images (services/storage.js).
  Future<bool> updateProfile({String? name, XFile? photo}) async {
    loading = true;
    error = null;
    notifyListeners();
    try {
      if (photo != null) {
        final form = FormData.fromMap({'photo': await imagePart(photo)});
        final data = await ApiClient.instance.post('/me/photo', data: form) as Map<String, dynamic>;
        user = AppUser.fromJson(data);
      }
      if (name != null && name.trim().isNotEmpty) {
        final data = await ApiClient.instance.patch('/me', data: {'name': name.trim()}) as Map<String, dynamic>;
        user = AppUser.fromJson(data);
      }
      return true;
    } catch (e) {
      error = e.toString();
      return false;
    } finally {
      loading = false;
      notifyListeners();
    }
  }

  Future<void> signOut() async {
    // Needs the session token, so it goes before the token is cleared.
    if (user != null) await PushService.instance.unregister();
    if (_firebaseReady) {
      try {
        await FirebaseAuth.instance.signOut();
      } catch (_) {}
    }
    await ApiClient.instance.clearToken();
    user = null;
    role = null;
    notifyListeners();
  }
}
