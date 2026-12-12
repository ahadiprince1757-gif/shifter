
import { App } from "@capacitor/app";
import { Browser } from "@capacitor/browser";
import { registerPlugin } from "@capacitor/core";

/**
 * Native Capacitor Platform Utilities (Phase 3)
 *
 * Handles:
 * - Native OAuth / Magic Link redirects
 * - Validated Supabase callback processing
 * - Android hardware Back button routing
 */

export const NATIVE_APP_ID = "com.tixar.app";
export const NATIVE_AUTH_REDIRECT_URL = `${NATIVE_APP_ID}://auth-callback`;
const NativeGoogleAuth = registerPlugin("NativeGoogleAuth");
const AUTH_REQUEST_TIMEOUT_MS = 15000;

async function withAuthTimeout(promise, label, timeoutMs = AUTH_REQUEST_TIMEOUT_MS) {
  let timerId = null;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timerId = setTimeout(() => {
          reject(new Error(`${label} timed out. Please check your internet connection and try again.`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timerId !== null) clearTimeout(timerId);
  }
}

export function isNativeCapacitor(
  win = typeof window !== "undefined" ? window : null
) {
  if (!win?.Capacitor) return false;

  if (typeof win.Capacitor.isNativePlatform === "function") {
    return Boolean(win.Capacitor.isNativePlatform());
  }

  return (
    win.Capacitor.platform === "android" ||
    win.Capacitor.platform === "ios"
  );
}

export function getAuthRedirectUrl(
  win = typeof window !== "undefined" ? window : null
) {
  if (isNativeCapacitor(win)) {
    return NATIVE_AUTH_REDIRECT_URL;
  }

  return win?.location?.origin || "https://tixar-iota.vercel.app";
}

/**
 * Starts Google OAuth using the native system browser on Capacitor
 * and the normal Supabase redirect flow on the web.
 */
export async function startGoogleOAuth({
  supabaseClient,
  win = typeof window !== "undefined" ? window : null,
  browserPlugin = Browser,
  nativeGoogleAuthPlugin = NativeGoogleAuth,
  googleWebClientId = typeof import.meta !== "undefined" && import.meta.env
    ? import.meta.env.VITE_GOOGLE_WEB_CLIENT_ID || ""
    : "",
} = {}) {
  if (!supabaseClient?.auth?.signInWithOAuth) {
    throw new Error("Supabase authentication is unavailable.");
  }

  const isNative = isNativeCapacitor(win);

  if (
    isNative &&
    googleWebClientId &&
    typeof nativeGoogleAuthPlugin?.signIn === "function" &&
    typeof supabaseClient.auth.signInWithIdToken === "function"
  ) {
    let credentialResult = null;
    try {
      credentialResult = await nativeGoogleAuthPlugin.signIn({
        serverClientId: googleWebClientId,
      });
    } catch (nativeErr) {
      if (nativeErr?.code === "CANCELLED") {
        return { cancelled: true };
      }
      console.warn(
        "[Tixar Auth] Native Google Credential Manager unavailable, falling back to browser OAuth:",
        nativeErr?.message || nativeErr
      );
    }

    const idToken = credentialResult?.idToken;
    if (idToken) {
      const { data: idData, error: idError } = await withAuthTimeout(
        supabaseClient.auth.signInWithIdToken({
          provider: "google",
          token: idToken,
          ...(credentialResult?.nonce ? { nonce: credentialResult.nonce } : {}),
        }),
        "Google sign-in"
      );
      if (idError) throw idError;
      return { native: true, ...idData };
    }
  }

  const { data, error } = await withAuthTimeout(
    supabaseClient.auth.signInWithOAuth({
      provider: "google",
      options: {
        redirectTo: getAuthRedirectUrl(win),
        ...(isNative ? { skipBrowserRedirect: true } : {}),
      },
    }),
    "Google sign-in"
  );

  if (error) throw error;

  if (isNative) {
    if (!data?.url) {
      throw new Error("Supabase did not return a Google OAuth URL.");
    }

    if (typeof browserPlugin?.open !== "function") {
      throw new Error("Capacitor Browser is unavailable.");
    }

    await browserPlugin.open({ url: data.url });
  }

  return data;
}
/**
 * Validates and processes an incoming Supabase OAuth / Magic Link callback.
 */
export async function handleAuthCallbackUrl(rawUrl, supabaseClient) {
  if (!rawUrl || typeof rawUrl !== "string" || !supabaseClient?.auth) {
    return { handled: false, reason: "invalid_input" };
  }

  let parsed;

  try {
    parsed = new URL(rawUrl);
  } catch {
    return { handled: false, reason: "malformed_url" };
  }

  const isAllowedCustomScheme =
    parsed.protocol.toLowerCase() === `${NATIVE_APP_ID.toLowerCase()}:` &&
    parsed.host.toLowerCase() === "auth-callback";

  const isAllowedHttpsOrigin =
    parsed.protocol === "https:" &&
    (
      parsed.origin === "https://tixar-iota.vercel.app" ||
      parsed.origin === "https://localhost"
    );

  if (!isAllowedCustomScheme && !isAllowedHttpsOrigin) {
    return { handled: false, reason: "untrusted_callback_origin" };
  }

  const queryParams = new URLSearchParams(parsed.search || "");
  const hashParams = new URLSearchParams(
    String(parsed.hash || "").replace(/^#/, "")
  );

  const code = queryParams.get("code");

  if (
    code &&
    typeof supabaseClient.auth.exchangeCodeForSession === "function"
  ) {
    const { data, error } = await withAuthTimeout(
      supabaseClient.auth.exchangeCodeForSession(code),
      "Sign-in verification"
    );

    if (error || !data?.session) {
      return {
        handled: false,
        reason: error?.message || "missing_session",
      };
    }

    return {
      handled: true,
      mode: "pkce",
      session: data.session,
    };
  }

  const accessToken =
    hashParams.get("access_token") ||
    queryParams.get("access_token");

  const refreshToken =
    hashParams.get("refresh_token") ||
    queryParams.get("refresh_token");

  if (
    accessToken &&
    refreshToken &&
    typeof supabaseClient.auth.setSession === "function"
  ) {
    const { data, error } = await withAuthTimeout(
      supabaseClient.auth.setSession({
        access_token: accessToken,
        refresh_token: refreshToken,
      }),
      "Session activation"
    );

    if (error || !data?.session) {
      return {
        handled: false,
        reason: error?.message || "missing_session",
      };
    }

    return {
      handled: true,
      mode: "token",
      session: data.session,
    };
  }

  return { handled: false, reason: "missing_auth_credentials" };
}

/**
 * Handles Android hardware Back button priority:
 * 1. Close an open overlay
 * 2. Navigate back where possible
 * 3. Exit at root
 */
export function handleNativeBackPress({
  pathname = "/",
  canGoBack = false,
  hasOpenOverlay = false,
  closeOverlay = null,
  navigateBack = null,
  exitApp = null,
} = {}) {
  if (hasOpenOverlay) {
    if (typeof closeOverlay === "function") closeOverlay();
    return "closed_overlay";
  }

  const isRootRoute =
    pathname === "/" ||
    pathname === "/subjects" ||
    pathname === "/welcome";

  if (!isRootRoute && canGoBack) {
    if (typeof navigateBack === "function") navigateBack();
    return "navigated_back";
  }

  if (typeof exitApp === "function") exitApp();

  return "exited_app";
}

/**
 * Registers Capacitor 8 listeners.
 *
 * Returns a synchronous cleanup function while listener registration
 * and removal are handled asynchronously.
 */
export function registerNativeListeners({
  supabaseClient,
  navigate,
  onAuthHandled = null,
  onAuthError = null,
  onAuthCancel = null,
  win = typeof window !== "undefined" ? window : null,
  doc = typeof document !== "undefined" ? document : null,
  appPlugin = App,
  browserPlugin = Browser,
} = {}) {
  if (!isNativeCapacitor(win) || !appPlugin?.addListener) {
    return () => {};
  }

  let disposed = false;
  let urlSub = null;
  let backSub = null;
  let browserSub = null;

  // Prevent duplicate and concurrent processing of callback URLs.
  const processedUrls = new Set();
  const processingUrls = new Set();

  const processCallback = async (url) => {
    if (!url || processedUrls.has(url) || processingUrls.has(url)) {
      return;
    }

    processingUrls.add(url);

    try {
      const result = await handleAuthCallbackUrl(url, supabaseClient);

      if (!result.handled) {
        console.warn(
          "[Tixar Auth] Native callback was not processed:",
          result.reason
        );
        if (typeof onAuthError === "function") {
          onAuthError(result.reason);
        }
        return;
      }

      processedUrls.add(url);

      console.info(
        "[Tixar Auth] Native callback processed:",
        result.mode
      );

      try {
        await browserPlugin?.close?.();
      } catch (error) {
        console.warn(
          "[Tixar Auth] Could not close OAuth browser:",
          error
        );
      }

      if (typeof onAuthHandled === "function") {
        await onAuthHandled(result);
      }
    } catch (error) {
      console.error("[Tixar Auth] Callback processing failed:", error);
      if (typeof onAuthError === "function") {
        onAuthError(error?.message || "callback_processing_failed");
      }
    } finally {
      processingUrls.delete(url);
    }
  };
  const registerListeners = async () => {
    try {
      urlSub = await appPlugin.addListener(
        "appUrlOpen",
        async ({ url } = {}) => {
          await processCallback(url);
        }
      );

      backSub = await appPlugin.addListener(
        "backButton",
        ({ canGoBack } = {}) => {
          const openDialog = doc?.querySelector?.(
            '[role="dialog"], [role="alertdialog"], .modal-overlay, .search-overlay--open'
          );

          handleNativeBackPress({
            pathname: win?.location?.pathname || "/",
            canGoBack:
              Boolean(canGoBack) ||
              (win?.history?.length || 0) > 1,
            hasOpenOverlay: Boolean(openDialog),
            closeOverlay: () => {
              if (typeof KeyboardEvent !== "undefined") {
                win?.dispatchEvent?.(
                  new KeyboardEvent("keydown", { key: "Escape" })
                );
              }
            },
            navigateBack: () => navigate?.(-1),
            exitApp: () => appPlugin.exitApp?.(),
          });
        }
      );

      if (typeof browserPlugin?.addListener === "function") {
        browserSub = await browserPlugin.addListener("browserFinished", () => {
          if (processingUrls.size === 0 && typeof onAuthCancel === "function") {
            onAuthCancel();
          }
        });
      }

      // If cleanup happened while listeners were registering,
      // immediately remove the newly registered listeners.
      if (disposed) {
        await urlSub?.remove?.();
        await backSub?.remove?.();
        await browserSub?.remove?.();
        return;
      }

      // Also handle a deep link that launched a completely closed app.
      if (typeof appPlugin.getLaunchUrl === "function") {
        const launch = await appPlugin.getLaunchUrl();

        if (!disposed && launch?.url) {
          await processCallback(launch.url);
        }
      }
    } catch (error) {
      console.error(
        "[Tixar Native] Listener registration failed:",
        error
      );
    }
  };

  void registerListeners();

  return () => {
    disposed = true;

    Promise.resolve(urlSub?.remove?.()).catch((error) => {
      console.warn("[Tixar Native] URL listener cleanup failed:", error);
    });

    Promise.resolve(backSub?.remove?.()).catch((error) => {
      console.warn("[Tixar Native] Back listener cleanup failed:", error);
    });

    Promise.resolve(browserSub?.remove?.()).catch((error) => {
      console.warn("[Tixar Native] Browser listener cleanup failed:", error);
    });
  };
}

