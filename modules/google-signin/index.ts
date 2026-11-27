import { Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo';

export type GoogleSignInResult = { idToken: string; nonce: string; email: string; name: string };

type GoogleSignInNative = {
  signIn(webClientId: string): Promise<GoogleSignInResult>;
  signOut(): Promise<void>;
};

const native =
  Platform.OS === 'android' ? requireOptionalNativeModule<GoogleSignInNative>('GoogleSignIn') : null;

export const googleSignInAvailable = native != null;

/**
 * Shows the Google account picker. Rejects with an error whose `code` is
 * 'CANCELLED' (user closed it), 'NO_ACCOUNT' (no Google account on the phone) or another failure.
 */
export function googleSignIn(webClientId: string): Promise<GoogleSignInResult> {
  if (!native) return Promise.reject(Object.assign(new Error('Google sign-in not available'), { code: 'UNAVAILABLE' }));
  return native.signIn(webClientId);
}

export async function googleSignOut(): Promise<void> {
  try {
    await native?.signOut();
  } catch {
    // Nothing to clear
  }
}
