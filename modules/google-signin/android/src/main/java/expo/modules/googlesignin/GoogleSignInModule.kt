package expo.modules.googlesignin

import android.os.CancellationSignal
import androidx.core.content.ContextCompat
import androidx.credentials.ClearCredentialStateRequest
import androidx.credentials.CredentialManager
import androidx.credentials.CredentialManagerCallback
import androidx.credentials.CustomCredential
import androidx.credentials.GetCredentialRequest
import androidx.credentials.GetCredentialResponse
import androidx.credentials.exceptions.ClearCredentialException
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialException
import androidx.credentials.exceptions.NoCredentialException
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.security.MessageDigest
import java.security.SecureRandom

/**
 * "Continue with Google" using Android's Credential Manager.
 *
 * A fresh random nonce is made for every sign-in. Google gets its SHA-256 hash (it's put
 * inside the ID token), the app gets the raw value to hand to Supabase, and Supabase checks
 * the two match — so a stolen ID token can't be replayed.
 */
class GoogleSignInModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("GoogleSignIn")

    /** Shows the Google account picker. Resolves { idToken, nonce, email, name }. */
    AsyncFunction("signIn") { webClientId: String, promise: Promise ->
      val activity = appContext.currentActivity
      if (activity == null) {
        promise.reject(CodedException("NO_ACTIVITY", "App isn't in the foreground", null))
        return@AsyncFunction
      }

      val rawNonce = ByteArray(32).also { SecureRandom().nextBytes(it) }
        .joinToString("") { "%02x".format(it) }
      val hashedNonce = MessageDigest.getInstance("SHA-256")
        .digest(rawNonce.toByteArray())
        .joinToString("") { "%02x".format(it) }

      val option = GetSignInWithGoogleOption.Builder(webClientId)
        .setNonce(hashedNonce)
        .build()
      val request = GetCredentialRequest.Builder().addCredentialOption(option).build()

      CredentialManager.create(activity).getCredentialAsync(
        activity,
        request,
        CancellationSignal(),
        ContextCompat.getMainExecutor(activity),
        object : CredentialManagerCallback<GetCredentialResponse, GetCredentialException> {
          override fun onResult(result: GetCredentialResponse) {
            val cred = result.credential
            if (cred is CustomCredential && cred.type == GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL) {
              try {
                val google = GoogleIdTokenCredential.createFrom(cred.data)
                promise.resolve(mapOf(
                  "idToken" to google.idToken,
                  "nonce" to rawNonce,
                  "email" to google.id,
                  "name" to (google.displayName ?: ""),
                ))
              } catch (e: Exception) {
                promise.reject(CodedException("BAD_CREDENTIAL", "Google sign-in returned an unreadable answer", e))
              }
            } else {
              promise.reject(CodedException("BAD_CREDENTIAL", "Unexpected sign-in type", null))
            }
          }

          override fun onError(e: GetCredentialException) {
            when (e) {
              is GetCredentialCancellationException ->
                promise.reject(CodedException("CANCELLED", "Sign-in was cancelled", e))
              is NoCredentialException ->
                promise.reject(CodedException("NO_ACCOUNT", "No Google account on this phone", e))
              else ->
                promise.reject(CodedException("SIGN_IN_FAILED", e.message ?: "Google sign-in failed", e))
            }
          }
        }
      )
    }

    /** Forgets the chosen Google account, so the picker shows again next time. */
    AsyncFunction("signOut") { promise: Promise ->
      val ctx = appContext.reactContext
      if (ctx == null) {
        promise.resolve(null)
        return@AsyncFunction
      }
      CredentialManager.create(ctx).clearCredentialStateAsync(
        ClearCredentialStateRequest(),
        CancellationSignal(),
        ContextCompat.getMainExecutor(ctx),
        object : CredentialManagerCallback<Void?, ClearCredentialException> {
          override fun onResult(result: Void?) { promise.resolve(null) }
          override fun onError(e: ClearCredentialException) { promise.resolve(null) }
        }
      )
    }
  }
}
