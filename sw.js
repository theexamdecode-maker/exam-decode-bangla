/* Exam Decode Bangla: static public shell only; all API/auth/quiz data stay online. */
'use strict';
const CACHE_PREFIX = 'edb-pwa-static-';
const CACHE = CACHE_PREFIX + 'v4-admin-messages';
const OFFLINE = '/offline.html';

// Both Cloudflare Pages clean URLs and the original .html links are supported.
const PAGES = new Map([
  ['/', '/'], ['/index', '/'], ['/index.html', '/'],
  ['/about', '/about.html'], ['/about.html', '/about.html'],
  ['/contact', '/contact.html'], ['/contact.html', '/contact.html'],
  ['/install', '/install.html'], ['/install.html', '/install.html'],
  ['/offline', OFFLINE], [OFFLINE, OFFLINE]
]);

// Never cache arbitrary uploads, videos, payment proofs or API resources.
const ASSETS = new Set([
  '/assets/styles.css', '/assets/global-chrome.css', '/assets/upgrade.css',
  '/assets/site.js', '/assets/global-chrome.js',
  '/assets/pwa.css', '/assets/pwa.js',
  '/assets/exam-decode-logo.png', '/assets/exam-decode-logo.webp',
  '/assets/home-study-hero.webp',
  '/icons/icon-192.png', '/icons/icon-512.png',
  '/icons/maskable-512.png', '/icons/apple-touch-icon.png'
]);

function cacheable(response, expectedKey, isPage) {
  if (!response || !response.ok || response.status !== 200 || response.type !== 'basic') return false;
  const final = new URL(response.url);
  if (final.origin !== self.location.origin || final.search) return false;
  if ((isPage ? PAGES.get(final.pathname) : final.pathname) !== expectedKey) return false;
  if (/\b(?:no-store|private)\b/i.test(response.headers.get('cache-control') || '')) return false;
  if (/(?:^|,)\s*(?:\*|cookie|authorization)\s*(?:,|$)/i.test(response.headers.get('vary') || '')) return false;
  const type = response.headers.get('content-type') || '';
  if (isPage) return /^text\/html\b/i.test(type);
  if (expectedKey.endsWith('.css')) return /^text\/css\b/i.test(type);
  if (expectedKey.endsWith('.js')) return /javascript|ecmascript/i.test(type);
  return /^image\//i.test(type);
}

// Store clean, non-redirected HTML responses: a navigation may have redirect
// mode "manual", so a cached redirected response cannot safely be returned.
function cacheCopy(response, isPage) {
  const copy = response.clone();
  if (!isPage) return copy;
  const headers = new Headers(copy.headers);
  headers.delete('content-encoding');
  headers.delete('content-length');
  return new Response(copy.body, { status: copy.status, headers });
}

async function cacheInitial(key, isPage) {
  const response = await fetch(key, { cache: 'reload', credentials: 'omit', redirect: 'follow' });
  if (!cacheable(response, key, isPage)) throw new Error('Not a public static response: ' + key);
  const cache = await caches.open(CACHE);
  await cache.put(key, cacheCopy(response, isPage));
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    // Always install the offline fallback before taking control.
    await cacheInitial(OFFLINE, true);
    // Nice-to-have static pages/assets: failure of one asset must not block installation.
    await Promise.allSettled([
      ...['/', '/about.html', '/contact.html', '/install.html'].map(key => cacheInitial(key, true)),
      ...Array.from(ASSETS, key => cacheInitial(key, false))
    ]);
    // Do not force skipWaiting/refresh: an open quiz or payment must not be interrupted.
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith(CACHE_PREFIX) && key !== CACHE).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

async function offlinePage() {
  try {
    const cache = await caches.open(CACHE);
    const fallback = await cache.match(OFFLINE);
    if (fallback) {
      // Give the originally requested URL a useful offline response, even if the
      // fallback itself was fetched through Cloudflare's .html-to-clean-URL redirect.
      return new Response(await fallback.text(), {
        status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }
      });
    }
  } catch (_) {}
  return new Response('You are offline. Reconnect to Exam Decode Bangla and try again.', {
    status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }
  });
}

async function networkFirst(request, key, isPage) {
  try {
    const response = await fetch(request, { cache: 'no-cache' });
    if (cacheable(response, key, isPage)) {
      try {
        const cache = await caches.open(CACHE);
        await cache.put(key, cacheCopy(response, isPage));
      } catch (_) { /* A full/disabled cache should not block the live site. */ }
    }
    // Real HTTP errors are returned unchanged, never masked with stale content.
    return response;
  } catch (_) {
    try {
      const cached = await (await caches.open(CACHE)).match(key);
      if (cached) return cached;
    } catch (_) {}
    if (isPage) return offlinePage();
    return Response.error();
  }
}

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  // All API calls (public AND private), POSTs, range requests, authenticated
  // requests and external sites bypass the service worker completely.
  if (request.method !== 'GET' || url.origin !== self.location.origin ||
      /^\/api(?:\/|$)/i.test(url.pathname) ||
      request.headers.has('authorization') || request.headers.has('range')) return;

  if (request.mode === 'navigate') {
    const key = !url.search && PAGES.get(url.pathname);
    if (key) {
      event.respondWith(networkFirst(request, key, true));
    } else {
      // All live/unknown routes including courses, quizzes, payments and admin
      // are network-only; show a simple offline message if connection fails.
      event.respondWith(fetch(request, { cache: 'no-store' }).catch(offlinePage));
    }
    return;
  }

  // This deliberately excludes query-bearing URLs and all arbitrary resources.
  if (!url.search && ASSETS.has(url.pathname) &&
      ['style', 'script', 'image'].includes(request.destination)) {
    event.respondWith(networkFirst(request, url.pathname, false));
  }
});

// Community Web Push: encrypted generic alerts; never cache protected chat data.
self.addEventListener('push',event=>{
  let data=null;try{data=event.data?.json();}catch{}
  if(!['community','admin-message'].includes(data?.type))return;
  const privateMessage=data.type==='admin-message';
  event.waitUntil(self.registration.showNotification('Exam Decode Bangla',{
    body:privateMessage?'You have a new private message. Open the app to read it.':'New message in your course community. Open the app to read it.',
    icon:'/icons/icon-192.png',badge:'/icons/icon-192.png',tag:privateMessage?'edb-admin-msg':'edb-community',
    // Request an alert rather than a silent notification; the OS retains final control.
    silent:false,vibrate:[200,120,200],renotify:true,data:{type:data.type}
  }));
});
self.addEventListener('notificationclick',event=>{
  const type=event.notification.data?.type;if(!['community','admin-message'].includes(type))return;
  event.notification.close();
  event.waitUntil((async()=>{
    const path=type==='admin-message'?'/messages':'/community-notifications';
    const target=new URL(path+'.html',self.location.origin);
    const windows=await self.clients.matchAll({type:'window',includeUncontrolled:true});
    const existing=windows.find(c=>{try{return new URL(c.url).origin===target.origin&&[path,path+'.html'].includes(new URL(c.url).pathname);}catch{return false;}});
    if(existing){await existing.focus();return;}
    // Reuse an ordinary dashboard where possible; do not interrupt a quiz or active video.
    const dashboard=windows.find(c=>{try{return new URL(c.url).origin===target.origin&&/^\/(student|teacher|admin)(\.html)?$/.test(new URL(c.url).pathname);}catch{return false;}});
    if(dashboard){try{
      await dashboard.focus();
      const channel=new MessageChannel();
      let timer;
      const opened=await new Promise(resolve=>{
        timer=setTimeout(()=>resolve(false),1000);
        channel.port1.onmessage=e=>resolve(e.data?.opened===true);
        try{dashboard.postMessage({type:'EDB_OPEN_COMMUNITY',url:target.pathname},[channel.port2]);}catch{resolve(false);}
      });
      clearTimeout(timer);channel.port1.close();if(opened)return;
    }catch{}}
    await self.clients.openWindow(target.href);
  })());
});
