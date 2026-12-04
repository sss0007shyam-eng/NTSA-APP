// Seller new-device code, texted by Firebase. The server has no SMS gateway
// of its own, so when it answers a sign-in with `method: 'firebase'` the panel
// runs Firebase phone sign-in here in the browser (the service the customer
// app logs in with) and hands the resulting ID token back to the server,
// which checks the number against the one NTSA has on file.
// Loaded only on that screen, so the Firebase SDK never slows the normal login.
let state = null;

/// Texts the code to +91<phone>. [buttonId] is the element the invisible
/// reCAPTCHA (Firebase's anti-abuse check) is attached to.
export async function sendFirebaseCode(config, phone, buttonId) {
  const [{ initializeApp, getApps }, { getAuth, RecaptchaVerifier, signInWithPhoneNumber }] = await Promise.all([import('firebase/app'), import('firebase/auth')]);
  const app = getApps().find(a => a.name === 'seller-otp') || initializeApp(config, 'seller-otp');
  const auth = getAuth(app);
  auth.useDeviceLanguage();
  state?.verifier?.clear?.();
  const verifier = new RecaptchaVerifier(auth, buttonId, { size: 'invisible' });
  try {
    const confirmation = await signInWithPhoneNumber(auth, `+91${phone}`, verifier);
    state = { confirmation, verifier, auth };
  } catch (e) {
    verifier.clear();
    throw new Error(friendly(e));
  }
}

/// Checks the 6-digit code with Firebase; resolves to the ID token for the server.
export async function confirmFirebaseCode(code) {
  if (!state) throw new Error('Send the code first');
  try {
    const { user } = await state.confirmation.confirm(code);
    const token = await user.getIdToken();
    // The seller is only borrowing Firebase to receive a text; don't stay
    // signed in to it in this browser.
    state.auth.signOut().catch(() => {});
    return token;
  } catch (e) {
    throw new Error(friendly(e));
  }
}

function friendly(e) {
  const code = e?.code || '';
  if (code.includes('invalid-verification-code')) return 'Incorrect code';
  if (code.includes('code-expired')) return 'This code has expired. Send a new one';
  if (code.includes('too-many-requests') || code.includes('quota')) return 'Too many tries from this number. Please wait a while and try again';
  if (code.includes('invalid-phone-number')) return 'Enter the 10-digit mobile number';
  if (code.includes('unauthorized-domain') || code.includes('captcha-check-failed')) return 'This website is not yet allowed to send codes. Ask the NTSA administrator to add it in Firebase (Authorized domains)';
  if (code.includes('network')) return 'No internet connection. Check it and try again';
  return e?.message ? `Could not send or check the code (${code || e.message})` : 'Could not send or check the code';
}
