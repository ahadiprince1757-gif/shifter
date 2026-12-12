import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  NATIVE_AUTH_REDIRECT_URL,
  isNativeCapacitor,
  getAuthRedirectUrl,
  startGoogleOAuth,
  registerNativeListeners,
  handleAuthCallbackUrl,
  handleNativeBackPress,
} from "../utils/nativePlatform.js";
import { isSessionUsable } from "../supabase.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "../../..");

describe("Phase 3 — Android Native Integration & Production Hardening", () => {
  it("only treats sessions with a future expiry as usable", () => {
    const now = 1_800_000_000_000;

    expect(isSessionUsable({ expires_at: now / 1000 + 1 }, now)).toBe(true);
    expect(isSessionUsable({ expires_at: now / 1000 }, now)).toBe(false);
    expect(isSessionUsable({ user: { id: "u1" } }, now)).toBe(false);
  });

  it("uses com.tixar.app://auth-callback on Capacitor native and origin on web", () => {
    const nativeWin = {
      Capacitor: { isNativePlatform: () => true, platform: "android" },
      location: { origin: "https://localhost" },
    };
    const webWin = { location: { origin: "https://tixar-iota.vercel.app" } };

    expect(isNativeCapacitor(nativeWin)).toBe(true);
    expect(isNativeCapacitor(webWin)).toBe(false);
    expect(getAuthRedirectUrl(nativeWin)).toBe(NATIVE_AUTH_REDIRECT_URL);
    expect(getAuthRedirectUrl(webWin)).toBe("https://tixar-iota.vercel.app");
  });

  it("opens the system browser for native Google OAuth", async () => {
    const signInWithOAuth = vi.fn(async () => ({
      data: { url: "https://example.supabase.co/auth/v1/authorize?provider=google" },
      error: null,
    }));
    const open = vi.fn(async () => {});

    const result = await startGoogleOAuth({
      supabaseClient: { auth: { signInWithOAuth } },
      win: {
        Capacitor: { isNativePlatform: () => true, platform: "android" },
        location: { origin: "https://localhost" },
      },
      browserPlugin: { open },
    });

    expect(signInWithOAuth).toHaveBeenCalledWith({
      provider: "google",
      options: {
        redirectTo: NATIVE_AUTH_REDIRECT_URL,
        skipBrowserRedirect: true,
      },
    });
    expect(open).toHaveBeenCalledWith({ url: result.url });
  });

  it("keeps the normal redirect flow for web Google OAuth", async () => {
    const signInWithOAuth = vi.fn(async () => ({
      data: { url: "https://example.supabase.co/auth/v1/authorize?provider=google" },
      error: null,
    }));
    const open = vi.fn();

    await startGoogleOAuth({
      supabaseClient: { auth: { signInWithOAuth } },
      win: { location: { origin: "https://tixar-iota.vercel.app" } },
      browserPlugin: { open },
    });

    expect(signInWithOAuth).toHaveBeenCalledWith({
      provider: "google",
      options: {
        redirectTo: "https://tixar-iota.vercel.app",
      },
    });
    expect(open).not.toHaveBeenCalled();
  });

  it("processes a callback only once and closes the browser after a failed exchange", async () => {
    let exchangeAttempts = 0;
    const handlers = {};
    const close = vi.fn(async () => {});

    const supabaseClient = {
      auth: {
        async exchangeCodeForSession() {
          exchangeAttempts += 1;

          if (exchangeAttempts === 1) {
            return {
              data: { session: null },
              error: { message: "Temporary exchange failure" },
            };
          }

          return { data: { session: null }, error: null };
        },
      },
    };

    const appPlugin = {
      async addListener(event, callback) {
        handlers[event] = callback;
        return { remove: vi.fn() };
      },
      async getLaunchUrl() {
        return { url: null };
      },
    };

    const cleanup = registerNativeListeners({
      supabaseClient,
      win: {
        Capacitor: { isNativePlatform: () => true, platform: "android" },
        location: { origin: "https://localhost", pathname: "/" },
        history: { length: 1 },
      },
      doc: null,
      appPlugin,
      browserPlugin: { close },
    });

    await vi.waitFor(() => {
      expect(handlers.appUrlOpen).toBeTypeOf("function");
    });

    const callback = {
      url: "com.tixar.app://auth-callback?code=retry_test",
    };

    await handlers.appUrlOpen(callback);

    expect(exchangeAttempts).toBe(1);
    expect(close).toHaveBeenCalledTimes(1);

    await handlers.appUrlOpen(callback);

    expect(exchangeAttempts).toBe(1);
    expect(close).toHaveBeenCalledTimes(1);

    cleanup();
  });

  it("completes an already-running PKCE callback and delivers the Supabase session once", async () => {
    const handlers = {};
    const session = {
      access_token: "access_token",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: "u1" },
    };
    const exchangeCodeForSession = vi.fn(async () => ({
      data: { session },
      error: null,
    }));
    const onAuthHandled = vi.fn();
    const close = vi.fn(async () => {});

    const cleanup = registerNativeListeners({
      supabaseClient: { auth: { exchangeCodeForSession } },
      onAuthHandled,
      win: { Capacitor: { isNativePlatform: () => true, platform: "android" } },
      appPlugin: {
        addListener: async (event, callback) => {
          handlers[event] = callback;
          return { remove: vi.fn() };
        },
        getLaunchUrl: async () => ({ url: null }),
      },
      browserPlugin: { close },
    });

    await vi.waitFor(() => {
      expect(handlers.appUrlOpen).toBeTypeOf("function");
    });

    const callback = { url: "com.tixar.app://auth-callback?code=active_pkce" };
    await handlers.appUrlOpen(callback);
    await handlers.appUrlOpen(callback);

    expect(exchangeCodeForSession).toHaveBeenCalledTimes(1);
    expect(onAuthHandled).toHaveBeenCalledTimes(1);
    expect(onAuthHandled).toHaveBeenCalledWith(
      expect.objectContaining({ handled: true, mode: "pkce", session })
    );
    expect(close).toHaveBeenCalledTimes(1);

    cleanup();
  });

  it("deduplicates a callback across overlapping native listener registrations", async () => {
    const urlHandlers = [];
    const session = {
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: "u1" },
    };
    const exchangeCodeForSession = vi.fn(async () => ({
      data: { session },
      error: null,
    }));
    const appPlugin = {
      addListener: async (event, callback) => {
        if (event === "appUrlOpen") urlHandlers.push(callback);
        return { remove: vi.fn() };
      },
      getLaunchUrl: async () => ({ url: null }),
    };
    const options = {
      supabaseClient: { auth: { exchangeCodeForSession } },
      win: { Capacitor: { isNativePlatform: () => true, platform: "android" } },
      appPlugin,
      browserPlugin: { close: async () => {} },
    };

    const cleanupFirst = registerNativeListeners(options);
    const cleanupSecond = registerNativeListeners(options);
    await vi.waitFor(() => {
      expect(urlHandlers).toHaveLength(2);
    });

    const callback = { url: "com.tixar.app://auth-callback?code=strict_mode_pkce" };
    await Promise.all(urlHandlers.map((handler) => handler(callback)));

    expect(exchangeCodeForSession).toHaveBeenCalledTimes(1);
    cleanupFirst();
    cleanupSecond();
  });

  it("validates OAuth/Magic Link callback URLs and rejects untrusted origins or missing credentials", async () => {
    let exchangedCode = null;
    let setSessionTokens = null;
    const mockSupabase = {
      auth: {
        async exchangeCodeForSession(code) {
          exchangedCode = code;
          return {
            data: {
              session: {
                expires_at: Math.floor(Date.now() / 1000) + 3600,
                user: { id: "u1" },
              },
            },
            error: null,
          };
        },
        async setSession(tokens) {
          setSessionTokens = tokens;
          return {
            data: {
              session: {
                expires_at: Math.floor(Date.now() / 1000) + 3600,
                user: { id: "u1" },
              },
            },
            error: null,
          };
        },
      },
    };

    const evilRes = await handleAuthCallbackUrl("https://evil.com/auth?code=steal", mockSupabase);
    expect(evilRes.handled).toBe(false);
    expect(evilRes.reason).toBe("untrusted_callback_origin");

    const missingCreds = await handleAuthCallbackUrl("com.tixar.app://auth-callback", mockSupabase);
    expect(missingCreds.handled).toBe(false);
    expect(missingCreds.reason).toBe("missing_auth_credentials");

    const pkceRes = await handleAuthCallbackUrl(
      "com.tixar.app://auth-callback?code=pkce_123",
      mockSupabase
    );
    expect(pkceRes.handled).toBe(true);
    expect(exchangedCode).toBe("pkce_123");

    const magicRes = await handleAuthCallbackUrl(
      "com.tixar.app://auth-callback#access_token=at_1&refresh_token=rt_1",
      mockSupabase
    );
    expect(magicRes.handled).toBe(true);
    expect(setSessionTokens).toEqual({ access_token: "at_1", refresh_token: "rt_1" });

    const providerError = await handleAuthCallbackUrl(
      "com.tixar.app://auth-callback?error=access_denied&error_description=User%20cancelled",
      mockSupabase
    );
    expect(providerError.handled).toBe(false);
    expect(providerError.reason).toBe("User cancelled");
  });

  it("handles Android hardware Back priority (overlay -> route back -> root exit)", () => {
    let closed = false;
    let backed = false;
    let exited = false;

    expect(
      handleNativeBackPress({
        pathname: "/learn/math/numbers/BODMAS",
        canGoBack: true,
        hasOpenOverlay: true,
        closeOverlay: () => { closed = true; },
        navigateBack: () => { backed = true; },
        exitApp: () => { exited = true; },
      })
    ).toBe("closed_overlay");
    expect(closed).toBe(true);
    expect(backed).toBe(false);

    expect(
      handleNativeBackPress({
        pathname: "/learn/math/numbers/BODMAS",
        canGoBack: true,
        hasOpenOverlay: false,
        navigateBack: () => { backed = true; },
        exitApp: () => { exited = true; },
      })
    ).toBe("navigated_back");
    expect(backed).toBe(true);

    expect(
      handleNativeBackPress({
        pathname: "/subjects",
        canGoBack: true,
        hasOpenOverlay: false,
        exitApp: () => { exited = true; },
      })
    ).toBe("exited_app");
    expect(exited).toBe(true);
  });

  it("enforces hardened Capacitor, AndroidManifest, MainActivity, and Gradle production settings", () => {
    const capCfg = JSON.parse(
      fs.readFileSync(path.join(repoRoot, "capacitor.config.json"), "utf8")
    );
    expect(capCfg.server?.url).toBeUndefined();
    expect(capCfg.server?.cleartext).toBeUndefined();
    expect(capCfg.server?.androidScheme).toBe("https");

    const manifest = fs.readFileSync(
      path.join(repoRoot, "android/app/src/main/AndroidManifest.xml"),
      "utf8"
    );
    expect(manifest).toContain('android:allowBackup="false"');
    expect(manifest).toContain('android:usesCleartextTraffic="false"');
    expect(manifest).toContain('android:scheme="com.tixar.app"');
    expect(manifest).toContain('android:host="auth-callback"');

    const mainActivity = fs.readFileSync(
      path.join(repoRoot, "android/app/src/main/java/com/Tixar/app/MainActivity.java"),
      "utf8"
    );
    expect(mainActivity).toContain("ApplicationInfo.FLAG_DEBUGGABLE");
    expect(mainActivity).not.toMatch(/setWebContentsDebuggingEnabled\(true\)/);

    const gradleProps = fs.readFileSync(
      path.join(repoRoot, "android/gradle.properties"),
      "utf8"
    );
    expect(gradleProps).not.toMatch(/org\.gradle\.java\.home/);

    const buildGradle = fs.readFileSync(
      path.join(repoRoot, "android/app/build.gradle"),
      "utf8"
    );
    expect(buildGradle).toContain("minifyEnabled true");
    expect(buildGradle).toContain("shrinkResources true");
    expect(buildGradle).toContain("signingConfigs");
    expect(buildGradle).not.toContain("credentials-play-services-auth");
    expect(buildGradle).not.toContain("googleid");
    expect(mainActivity).not.toContain("NativeGoogleAuth");
  });

  it("configures Supabase PKCE, AuthModal native redirect, and AuthProvider onAuthHandled wiring", () => {
    const supabaseSrc = fs.readFileSync(
      path.join(repoRoot, "frontend/src/supabase.js"),
      "utf8"
    );
    expect(supabaseSrc).toContain('flowType: "pkce"');
    expect(supabaseSrc).toContain("detectSessionInUrl: true");
    expect(supabaseSrc).toContain("persistSession: true");
    expect(supabaseSrc).toContain("autoRefreshToken: true");

    const authFormSrc = fs.readFileSync(
      path.join(repoRoot, "frontend/src/components/AuthForm.jsx"),
      "utf8"
    );
    expect(authFormSrc).toContain("getAuthRedirectUrl()");
    expect(authFormSrc).toContain("emailRedirectTo");
    expect(authFormSrc).not.toContain("emailRedirectTo: window.location.origin");

    const authModalSrc = fs.readFileSync(
      path.join(repoRoot, "frontend/src/components/AuthModal.jsx"),
      "utf8"
    );
    expect(authModalSrc).toContain("AuthForm");
    expect(authModalSrc).toContain("getAuthRedirectUrl()");

    const authProviderSrc = fs.readFileSync(
      path.join(repoRoot, "frontend/src/auth/AuthProvider.jsx"),
      "utf8"
    );
    expect(authProviderSrc).toContain("onAuthHandled:");
    expect(authProviderSrc).toContain('event === "SIGNED_IN"');
    expect(authProviderSrc).toContain('event !== "TOKEN_REFRESHED"');
    expect(authProviderSrc).toContain("pendingFinalizationsRef");
    expect(authProviderSrc).toContain("isSessionUsable(activeSession)");
  });

  it("invokes onAuthHandled on cold-start getLaunchUrl callback", async () => {
    const handledResults = [];
    let closedCount = 0;
    const mockAppPlugin = {
      addListener: async () => ({ remove: async () => {} }),
      getLaunchUrl: async () => ({ url: "com.tixar.app://auth-callback?code=cold_pkce_99" }),
    };
    const mockSupabase = {
      auth: {
        exchangeCodeForSession: async (code) => ({
          data: {
            session: {
              access_token: "tok",
              expires_at: Math.floor(Date.now() / 1000) + 3600,
              user: { id: `user_${code}` },
            },
          },
          error: null,
        }),
      },
    };

    const cleanup = registerNativeListeners({
      supabaseClient: mockSupabase,
      navigate: () => {},
      onAuthHandled: async (res) => {
        handledResults.push(res);
      },
      win: { Capacitor: { isNativePlatform: () => true, platform: "android" }, location: { pathname: "/welcome" } },
      doc: { querySelector: () => null },
      appPlugin: mockAppPlugin,
      browserPlugin: { close: async () => { closedCount++; } },
    });

    await new Promise((r) => setTimeout(r, 30));
    cleanup();

    expect(handledResults.length).toBe(1);
    expect(handledResults[0].handled).toBe(true);
    expect(handledResults[0].mode).toBe("pkce");
    expect(closedCount).toBe(1);
  });

  it("invokes onAuthCancel on browserFinished and onAuthError on failed callback", async () => {
    let cancelCount = 0;
    const errors = [];
    let browserFinishedHandler = null;
    let urlHandler = null;

    await startGoogleOAuth({
      supabaseClient: {
        auth: {
          signInWithOAuth: async () => ({
            data: { url: "https://example.supabase.co/auth/v1/authorize" },
            error: null,
          }),
        },
      },
      win: { Capacitor: { isNativePlatform: () => true, platform: "android" } },
      browserPlugin: { open: async () => {} },
    });

    const cleanup = registerNativeListeners({
      supabaseClient: {
        auth: {
          exchangeCodeForSession: async () => ({
            data: { session: null },
            error: { message: "PKCE exchange rejected" },
          }),
        },
      },
      navigate: () => {},
      onAuthCancel: () => { cancelCount += 1; },
      onAuthError: (reason) => { errors.push(reason); },
      win: { Capacitor: { isNativePlatform: () => true, platform: "android" }, location: { pathname: "/welcome" } },
      doc: { querySelector: () => null },
      appPlugin: {
        addListener: async (event, cb) => {
          if (event === "appUrlOpen") urlHandler = cb;
          return { remove: async () => {} };
        },
        getLaunchUrl: async () => ({ url: null }),
      },
      browserPlugin: {
        addListener: async (event, cb) => {
          if (event === "browserFinished") browserFinishedHandler = cb;
          return { remove: async () => {} };
        },
        close: async () => {},
      },
    });

    await vi.waitFor(() => {
      expect(browserFinishedHandler).toBeTypeOf("function");
      expect(urlHandler).toBeTypeOf("function");
    });

    browserFinishedHandler();
    await vi.waitFor(() => {
      expect(cancelCount).toBe(1);
    }, { timeout: 2000 });

    await urlHandler({ url: "com.tixar.app://auth-callback?code=bad_code" });
    expect(errors).toEqual(["PKCE exchange rejected"]);

    cleanup();
  });

  it("rejects callbacks when Supabase returns a null session", async () => {
    const nullSessionRes = await handleAuthCallbackUrl(
      "com.tixar.app://auth-callback?code=empty_session_code",
      {
        auth: {
          exchangeCodeForSession: async () => ({
            data: { session: null },
            error: null,
          }),
        },
      }
    );

    expect(nullSessionRes.handled).toBe(false);
    expect(nullSessionRes.reason).toBe("Supabase did not return an active session.");

    const expiredSessionRes = await handleAuthCallbackUrl(
      "com.tixar.app://auth-callback?code=expired_session_code",
      {
        auth: {
          exchangeCodeForSession: async () => ({
            data: {
              session: {
                expires_at: Math.floor(Date.now() / 1000) - 1,
                user: { id: "u1" },
              },
            },
            error: null,
          }),
        },
      }
    );
    expect(expiredSessionRes.handled).toBe(false);
    expect(expiredSessionRes.reason).toBe("The sign-in session expired. Please try again.");
  });
});
