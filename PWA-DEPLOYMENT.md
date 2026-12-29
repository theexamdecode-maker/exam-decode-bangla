# Exam Decode Bangla — Free PWA deployment / App installation

## Existing website: keep the same Cloudflare Pages project

The archive is a full updated copy of the supplied website. It adds a PWA to the existing site; it does not create a new Cloudflare project, database, APK, Play Store listing, or push-notification subscription system.

1. Back up your current Git repository and existing live configuration.
2. Extract this ZIP. Copy the **contents** of `exam-decode-bangla-main` to the root of your existing repository, replacing the matching HTML files. Add the new root files, `assets/pwa.js`, `assets/pwa.css` and `icons/`. Keep all other deployment settings, database bindings and secrets as they are.
3. Commit and push to the same branch that currently deploys your site. If a newer live version exists, merge only the PWA changes rather than overwriting newer work.
4. Wait for the Cloudflare Pages deployment to finish. Do not reset D1, rerun schema.sql, recreate the backend, or change any API keys.
5. Verify the HTTPS site:
   - https://examdecodebangla.online/
   - https://examdecodebangla.online/manifest.json
   - https://examdecodebangla.online/sw.js
   - https://examdecodebangla.online/install.html
6. Open the homepage in Chrome on Android. Tap **Install free app**. If the browser provides a native installer, confirm it. Otherwise use the bilingual instructions on the guide page.
7. On iPhone/iPad, open the site in Safari, use Share → Add to Home Screen, enable Open as Web App if shown, then Add.
8. Verify the icon, standalone launch, live courses/news/quiz, student login, payment pages and admin operations on your real deployment. Test offline by opening the app once while online, disabling internet, and opening the homepage or About page. Live/dynamic functions should require reconnection.

## Files added

- `manifest.json`: standalone app identity, branding and icons.
- `sw.js`: network-first public static caching; network-only live routes. All API, POST, external, authorization-bearing and range requests bypass the PWA cache. Authenticated/private HTML routes are not cached. No API responses, results, payment files or protected media are cached by the service worker.
- `assets/pwa.js`: service-worker registration, installation prompt and manual guide fallback.
- `assets/pwa.css`: install button styling, guide layout and offline message.
- `install.html`: bilingual phone and desktop installation guide.
- `offline.html`: branded connection-unavailable fallback.
- `icons/`: four icons resized from your existing Exam Decode Bangla logo.
- `_headers`: Cloudflare Pages static-file caching headers for the PWA manifest and service worker.

The public/student HTML files have PWA head tags; the homepage alone gains an Install free app link in its hero and an Install App footer link. Admin/teacher HTML, all original backend and schema files, and the original CSS and JS assets are unchanged.

## Updating the PWA later

- Normal deployments update live content as usual. No App Store submission is required.
- When you change the offline cache list or offline assets, increment the `edb-pwa-static-v1` cache version in `sw.js`. Old EDB PWA caches are removed when the new worker activates.
- Close all app/browser tabs of this domain to allow a waiting worker to activate. Reopen the app. The worker intentionally does not force reloads during active quizzes or payment flows.
- The browser controls installation eligibility, splash-screen behavior and prompt timing. Some browsers will only offer manual home-screen installation.
- PWA installation itself does not require an additional payment or app-store account. Existing hosting/domain/database expenses or limits remain unchanged.
- Existing on-site notifications remain as before; background device push notifications require a separate future implementation.

## বাংলা সংক্ষিপ্ত নির্দেশিকা

বর্তমান Cloudflare Pages-এর একই Git repository-তে ZIP-এর ভেতরের website files replace/add করুন, commit এবং push করুন। পুরনো D1 Database, API keys, secrets ও Cloudflare project settings অপরিবর্তিত রাখুন। Deploy সম্পূর্ণ হলে Android Chrome-এ homepage থেকে Install free app-এ চাপুন। iPhone-এর ক্ষেত্রে Safari → Share → Add to Home Screen। App install করার জন্য Play Store-এর প্রয়োজন নেই। Live quiz, courses, login, results ও payment-এর জন্য internet চালু থাকতে হবে।

## Validation status

The manifest JSON, icon dimensions, PWA head references, JavaScript syntax, and original backend/assets were checked. The service-worker rules were exercised with simulated network and Cache Storage behavior, including private/API bypass and offline fallback. The browser executable in the local test environment was unavailable, so actual installation prompts, real Android/iOS behavior and live backend flows still need to be verified after deploying. The production site has not been changed by this package.
