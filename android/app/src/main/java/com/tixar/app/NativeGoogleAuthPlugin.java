package com.tixar.app;

import android.os.CancellationSignal;
import android.util.Log;
import androidx.annotation.NonNull;
import androidx.credentials.Credential;
import androidx.credentials.CredentialManager;
import androidx.credentials.CredentialManagerCallback;
import androidx.credentials.CustomCredential;
import androidx.credentials.GetCredentialRequest;
import androidx.credentials.GetCredentialResponse;
import androidx.credentials.exceptions.GetCredentialCancellationException;
import androidx.credentials.exceptions.GetCredentialException;
import androidx.credentials.exceptions.NoCredentialException;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption;
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.UUID;
import java.util.concurrent.Executor;

@CapacitorPlugin(name = "NativeGoogleAuth")
public class NativeGoogleAuthPlugin extends Plugin {
    private static final String TAG = "TixarNativeAuth";

    private static String sha256Hex(String input) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        byte[] hash = digest.digest(input.getBytes(StandardCharsets.UTF_8));
        StringBuilder hex = new StringBuilder(hash.length * 2);
        for (byte b : hash) {
            String h = Integer.toHexString(0xff & b);
            if (h.length() == 1) hex.append('0');
            hex.append(h);
        }
        return hex.toString();
    }

    @PluginMethod
    public void signIn(PluginCall call) {
        String serverClientId = call.getString("serverClientId");
        if (serverClientId == null || serverClientId.trim().isEmpty()) {
            call.reject("Missing Google Web Client ID.", "UNAVAILABLE");
            return;
        }

        if (getActivity() == null) {
            call.reject("Activity unavailable.", "UNAVAILABLE");
            return;
        }

        String rawNonce = UUID.randomUUID().toString();
        String hashedNonce;
        try {
            hashedNonce = sha256Hex(rawNonce);
        } catch (Exception e) {
            call.reject("Failed to initialize sign-in nonce.", "UNAVAILABLE");
            return;
        }

        Log.i(TAG, "Starting native Google Credential Manager sign-in");
        CredentialManager credentialManager = CredentialManager.create(getActivity());
        GetSignInWithGoogleOption googleOption = new GetSignInWithGoogleOption.Builder(serverClientId.trim())
                .setNonce(hashedNonce)
                .build();

        GetCredentialRequest request = new GetCredentialRequest.Builder()
                .addCredentialOption(googleOption)
                .build();

        Executor mainExecutor = getActivity().getMainExecutor();
        CancellationSignal cancellationSignal = new CancellationSignal();

        credentialManager.getCredentialAsync(
                getActivity(),
                request,
                cancellationSignal,
                mainExecutor,
                new CredentialManagerCallback<GetCredentialResponse, GetCredentialException>() {
                    @Override
                    public void onResult(@NonNull GetCredentialResponse result) {
                        Credential credential = result.getCredential();
                        if (credential instanceof CustomCredential &&
                                GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL.equals(credential.getType())) {
                            try {
                                GoogleIdTokenCredential googleCred = GoogleIdTokenCredential.createFrom(credential.getData());
                                Log.i(TAG, "Received Google ID token from Credential Manager");
                                JSObject ret = new JSObject();
                                ret.put("idToken", googleCred.getIdToken());
                                ret.put("nonce", rawNonce);
                                call.resolve(ret);
                            } catch (Exception e) {
                                Log.e(TAG, "Failed to parse Google ID token", e);
                                call.reject("Invalid Google ID token: " + e.getMessage(), "UNAVAILABLE");
                            }
                        } else {
                            Log.w(TAG, "Unexpected credential type: " + credential.getType());
                            call.reject("Unexpected credential type.", "UNAVAILABLE");
                        }
                    }

                    @Override
                    public void onError(@NonNull GetCredentialException e) {
                        if (e instanceof GetCredentialCancellationException) {
                            Log.i(TAG, "Native Google sign-in cancelled by user");
                            call.reject("Google sign-in was cancelled.", "CANCELLED");
                        } else if (e instanceof NoCredentialException) {
                            Log.w(TAG, "No Google credential available", e);
                            call.reject("No Google account credential available.", "UNAVAILABLE");
                        } else {
                            Log.e(TAG, "Native Google sign-in error: " + e.getClass().getSimpleName() + ": " + e.getMessage());
                            call.reject(e.getMessage() != null ? e.getMessage() : "Native Google sign-in unavailable.", "UNAVAILABLE");
                        }
                    }
                }
        );
    }
}
