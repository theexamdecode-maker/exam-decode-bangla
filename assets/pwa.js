/* Native installation where available; a manual guide everywhere else. */
(() => {
  'use strict';
  let deferredPrompt = null;
  let installedNow = false;
  let prompting = false;
  const displayMode = window.matchMedia('(display-mode: standalone)');
  const isInstalled = () => installedNow || displayMode.matches || navigator.standalone === true;
  const links = () => document.querySelectorAll('[data-pwa-install-link]');
  const nativeButton = () => document.querySelector('[data-pwa-native-install]');
  const status = () => document.querySelector('[data-pwa-install-status]');
  const setStatus = text => { if (status()) status().textContent = text; };

  function refresh() {
    const installed = isInstalled();
    links().forEach(link => { link.hidden = installed; });
    const button = nativeButton();
    if (button) {
      button.hidden = installed || !deferredPrompt;
      button.disabled = prompting;
    }
    const installedMessage = document.querySelector('[data-pwa-installed]');
    if (installedMessage) installedMessage.hidden = !installed;
    if (installed) setStatus('The app is installed.');
  }

  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    deferredPrompt = event;
    refresh();
  });
  window.addEventListener('appinstalled', () => {
    installedNow = true;
    deferredPrompt = null;
    setStatus('Exam Decode Bangla is installed.');
    refresh();
  });

  async function install() {
    if (!deferredPrompt || prompting || isInstalled()) return;
    prompting = true;
    const prompt = deferredPrompt;
    deferredPrompt = null;
    try {
      await prompt.prompt();
      const choice = await prompt.userChoice;
      if (choice.outcome === 'accepted') setStatus('App installation accepted.');
      else setStatus('Installation cancelled. You can still use the browser menu or the instructions below.');
    } catch (_) {
      setStatus('Use the manual installation instructions on this page.');
      if (!document.querySelector('[data-pwa-guide]')) location.assign('/install.html');
    } finally {
      prompting = false;
      refresh();
    }
  }

  function updateConnectivity() {
    const banner = document.querySelector('[data-pwa-offline-banner]');
    if (banner) banner.hidden = navigator.onLine !== false;
  }

  function init() {
    links().forEach(link => link.addEventListener('click', event => {
      // Preserve normal link navigation to the guide if no native prompt exists.
      if (deferredPrompt && !isInstalled()) {
        event.preventDefault();
        install();
      }
    }));
    nativeButton()?.addEventListener('click', install);
    refresh();
    updateConnectivity();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
  if (displayMode.addEventListener) displayMode.addEventListener('change', refresh);
  else if (displayMode.addListener) displayMode.addListener(refresh);
  window.addEventListener('online', updateConnectivity);
  window.addEventListener('offline', updateConnectivity);

  if ('serviceWorker' in navigator && window.isSecureContext) {
    // Each deploy is checked for updates; waiting workers activate after older
    // tabs/apps close. No forced reloads during quizzes or payments.
    navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' })
      .then(registration=>{
        let last=0;
        function check(){if(Date.now()-last>60000){last=Date.now();registration.update().catch(()=>{});}}
        check();
        document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')check();});
        window.addEventListener('pageshow',event=>{if(event.persisted)check();});
      })
      .catch(error => console.warn('EDB PWA registration unavailable:', error));
  }
})();
