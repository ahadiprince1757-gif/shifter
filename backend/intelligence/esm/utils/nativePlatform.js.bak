/**
 * Native Capacitor Platform Utilities (Phase 3)
 *
 * Handles:
 * - Native OAuth / Magic Link redirect URL (`com.Tixar.app://auth-callback`)
 * - Validated deep-link auth callback parsing & Supabase session restoration
 * - Android hardware Back button routing (overlays -> router back -> root exit)
 */

export const NATIVE_APP_ID = "com.Tixar.app";
export const NATIVE_AUTH_REDIRECT_URL = `${NATIVE_APP_ID}://auth-callback`;

export function isNativeCapacitor(win = typeof window !== "undefined" ? window : null) {
  if (!win?.Capacitor) return false;
  if (typeof win.Capacitor.isNativePlatform === "function") {
    return Boolean(win.Capacitor.isNativePlatform());
  }
  return win.Capacitor.platform === "android" || win.Capacitor.platform === "ios";
}

export function getAuthRedirectUrl(win = typeof window !== "undefined" ? window : null) {
  if (isNativeCapacitor(win)) {
    return NATIVE_AUTH_REDIRECT_URL;
  }
  return win?.location?.origin || "https://tixar-iota.vercel.app";
}

/**
 * Parses and validates an incoming OAuth / Magic Link callback URL and exchanges
 * it with Supabase. Rejects arbitrary URLs that do not match Tixar's callback
 * scheme/origin or lack valid Supabase auth parameters.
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
    (parsed.origin === "https://tixar-iota.vercel.app" || parsed.origin === "https://localhost");

  if (!isAllowedCustomScheme && !isAllowedHttpsOrigin) {
    return { handled: false, reason: "untrusted_callback_origin" };
  }

  const queryParams = new URLSearchParams(parsed.search || "");
  const hashStr = String(parsed.hash || "").replace(/^#/, "");
  const hashParams = new URLSearchParams(hashStr);

  const code = queryParams.get("code");
  if (code && typeof supabaseClient.auth.exchangeCodeForSession === "function") {
    const { data, error } = await supabaseClient.auth.exchangeCodeForSession(code);
    if (error) {
      return { handled: false, reason: error.message || "code_exchange_failed" };
    }
    return { handled: true, mode: "pkce", session: data?.session || null };
  }

  const accessToken = hashParams.get("access_token") || queryParams.get("access_token");
  const refreshToken = hashParams.get("refresh_token") || queryParams.get("refresh_token");
  if (accessToken && refreshToken && typeof supabaseClient.auth.setSession === "function") {
    const { data, error } = await supabaseClient.auth.setSession({
      access_token: accessToken,
      refresh_token: refreshToken,
    });
    if (error) {
      return { handled: false, reason: error.message || "set_session_failed" };
    }
    return { handled: true, mode: "token", session: data?.session || null };
  }

  return { handled: false, reason: "missing_auth_credentials" };
}

/**
 * Handles Android hardware Back button press according to Tixar priority:
 * 1. Close any open modal / alertdialog / search overlay
 * 2. Navigate back if not on a root screen (/subjects or /welcome)
 * 3. Exit app when on root screen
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

  const isRootRoute = pathname === "/" || pathname === "/subjects" || pathname === "/welcome";
  if (!isRootRoute && canGoBack) {
    if (typeof navigateBack === "function") navigateBack();
    return "navigated_back";
  }

  if (typeof exitApp === "function") exitApp();
  return "exited_app";
}

/**
 * Registers Capacitor `appUrlOpen` and `backButton` listeners when running natively.
 */
export function registerNativeListeners({
  supabaseClient,
  navigate,
  win = typeof window !== "undefined" ? window : null,
  doc = typeof document !== "undefined" ? document : null,
} = {}) {
  const appPlugin = win?.Capacitor?.Plugins?.App;
  if (!appPlugin || typeof appPlugin.addListener !== "function") {
    return () => {};
  }

  const cleanups = [];

  const urlSub = appPlugin.addListener("appUrlOpen", async ({ url }) => {
    await handleAuthCallbackUrl(url, supabaseClient);
  });
  if (urlSub && typeof urlSub.remove === "function") {
    cleanups.push(() => urlSub.remove());
  }

  const backSub = appPlugin.addListener("backButton", ({ canGoBack }) => {
    const openDialog = doc?.querySelector?.(
      '[role="dialog"], [role="alertdialog"], .modal-overlay, .search-overlay--open'
    );
    handleNativeBackPress({
      pathname: win?.location?.pathname || "/",
      canGoBack: Boolean(canGoBack) || (win?.history?.length || 0) > 1,
      hasOpenOverlay: Boolean(openDialog),
      closeOverlay: () => {
        win?.dispatchEvent?.(new KeyboardEvent("keydown", { key: "Escape" }));
      },
      navigateBack: () => navigate(-1),
      exitApp: () => appPlugin.exitApp?.(),
    });
  });
  if (backSub && typeof backSub.remove === "function") {
    cleanups.push(() => backSub.remove());
  }

  return () => {
    for (const fn of cleanups) {
      try {
        fn();
      } catch {
        // Ignore listener cleanup errors
      }
    }
  };
}
