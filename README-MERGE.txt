TIXAR — FOCUSED MERGE PATCH FOR THE ORIGINAL “shifter 2” PROJECT

Purpose
This patch applies selected Tixar improvements to the original Shifter 2 source.
It is an overlay, not a replacement project.

Included files
- nativePlatform.js: retry-safe native OAuth callback processing.
- AuthModal.jsx and WelcomeAuthScreen.jsx: use the native Google OAuth helper and do not falsely log browser launch as successful sign-in.
- package.json / package-lock.json: add the Capacitor Browser plugin dependency.
- contentLoader.js: lazy topic loading/cache improvements from the supplied startup patch.
- syncEngine.js: prevent overlapping startup sync preparation.
- phase3NativeAndroid.test.js: native OAuth regression coverage from the Tixar audit snapshot.

Apply
1. Make a backup copy of your local “shifter 2” folder first.
2. Extract this ZIP directly into the existing “shifter 2” project folder and allow these files to be replaced.
3. Do not replace your .env files, android/keystore.properties, upload-keystore.jks, local.properties, .git, node_modules, or generated Android assets. They are intentionally not included.
4. From the project root, run: npm install
5. Then run: npx cap sync android
6. Build and test before release. A successful merge does not prove Google OAuth works on a physical device.

Important
- Android generated plugin files/assets are intentionally omitted; Capacitor regenerates them during sync.
- Existing signing credentials and environment configuration remain untouched.
- This patch has been assembled from the uploaded archives. It has not been installed into your local Windows folder and has not been device-tested.
