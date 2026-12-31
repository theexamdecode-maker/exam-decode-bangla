/* Shared, responsive application navigation. No protected data is embedded in HTML. */
(() => {
 if(!window.EDBCommunityPopup&&!document.querySelector('script[data-edb-popup]')){const popup=document.createElement('script');popup.dataset.edbPopup='true';popup.src='/assets/community-popup.js?v=20261231-messages';document.head.append(popup);}
 const raw=location.pathname.replace(/\/$/,'')||'/index.html';const path=raw.endsWith('.html')?raw:raw+'.html';
 const admin = /^\/admin-|^\/developer\.html$/.test(path);
 const student = ['/student.html','/course-player.html','/payments.html','/payment.html'].includes(path);
 const teacher = path==='/teacher.html';
 const dashboard=admin||student||teacher;
 const auth = document.body.classList.contains('auth-page');
 const token=sessionStorage.getItem('edb_token');
 const current=(url)=>(url==='/admin-courses.html'&&['/admin-course-content.html','/admin-course-students.html','/admin-video-courses.html'].includes(path))||url.split('?')[0].split('#')[0]===path&&(url.includes('#')?url.split('#')[1]===location.hash.slice(1):!location.hash);
 const link=(url,label,icon='')=>'<a href="'+url+'" class="edb-nav-link'+(current(url)?' active':'')+'"'+(current(url)?' aria-current="page"':'')+'><span aria-hidden="true">'+icon+'</span>'+label+'</a>';
 if (dashboard) {
  document.body.classList.add('edb-dashboard');
  const shell=document.createElement('div');shell.className='edb-page-shell';
  [...document.body.children].forEach(el=>{if(!['SCRIPT','STYLE'].includes(el.tagName))shell.appendChild(el)});
  const nav=document.createElement('aside');nav.className='edb-side-nav';nav.id='edb-nav';
  const adminLinks=link('/admin.html','Overview','▦')+link('/admin.html?view=students','Manage students','♙')+link('/admin-students.html','Student directory','•')+link('/admin-login-activity.html','Login activity','◷')+link('/admin.html?view=teachers','Teachers','♧')+link('/admin-courses.html','Courses','▤')+link('/admin-payments.html','Payment requests','₹')+link('/admin.html?view=analytics','Analytics','▥')+link('/admin-mock-tests.html','Mock tests','✎')+link('/admin-current-affairs.html','Current Affairs','▤');
  const studentLinks=link('/student.html','Dashboard','▦')+link('/student.html#my-courses','My courses','▤')+link('/student.html#available-courses','Browse courses','⊕')+link('/student.html#profile','My profile','♙')+link('/mock-test.html','Mock tests','✎')+link('/payments.html','Payments & invoices','₹')+link('/notifications.html','Notifications','•')+link('/current-affairs.html','Current Affairs','▤');
  nav.innerHTML='<a class="edb-side-brand" href="/"><img src="/assets/exam-decode-logo.webp" alt=""><div><b>Exam Decode Bangla</b><small>'+(admin?'Admin workspace':teacher?'Teacher workspace':'Student workspace')+'</small></div></a><nav aria-label="Workspace navigation">'+(admin?adminLinks:teacher?link('/teacher.html','My courses','▤'):studentLinks)+'<a class="edb-nav-link" href="/messages.html" data-edb-message-bell><span aria-hidden="true">✉</span>Messages <span data-edb-unread hidden></span></a><a class="edb-nav-link" href="/community-notifications.html" data-edb-community-bell><span aria-hidden="true">🔔</span>Community alerts <span data-edb-unread hidden></span></a><div id="edb-super-link" hidden>'+link('/developer.html','Developer panel','⚙')+'</div>'+link('/','View website','↗')+link('/contact.html','Support','?')+'</nav><button class="edb-signout" type="button">Sign out ↪</button>';
  const bar=document.createElement('div');bar.className='edb-mobile-bar';bar.innerHTML='<a href="/">Exam Decode Bangla</a><a href="/community-notifications.html" data-edb-community-bell aria-label="Community notifications">🔔 <span data-edb-unread hidden></span></a><button type="button" aria-controls="edb-nav" aria-expanded="false">☰ Menu</button>';bar.querySelector('button').onclick=()=>{const open=nav.classList.toggle('open');bar.querySelector('button').setAttribute('aria-expanded',String(open))};
  document.body.prepend(bar,nav,shell);
  if(token){const alerts=document.createElement("script");alerts.src="/assets/community-alerts.js?v=20261231-messages";document.head.append(alerts);}
  nav.querySelector('.edb-signout').onclick=async()=>{
    if(window.EDBSession)return window.EDBSession.signOut();
    const active=sessionStorage.getItem('edb_token');sessionStorage.removeItem('edb_token');
    try{if(active)await fetch('/api/logout',{method:'POST',headers:{Authorization:'Bearer '+active},keepalive:true})}catch{}
    location.replace('/');
  };
  if(admin&&token)fetch('/api/me',{headers:{Authorization:'Bearer '+token}}).then(r=>r.ok?r.json():null).then(d=>{if(d?.user?.role==='super_admin')nav.querySelector('#edb-super-link').hidden=false}).catch(()=>{});
 } else if(!auth){
  const publicNav=document.querySelector('.site-header nav');if(publicNav&&!publicNav.querySelector('a[href="/current-affairs.html"]')){const a=document.createElement('a');a.href='/current-affairs.html';a.textContent='Current Affairs';const notices=publicNav.querySelector('a[href="/notifications.html"]');if(notices)publicNav.insertBefore(a,notices);else publicNav.append(a);}
  document.querySelectorAll('.site-header nav a').forEach(a=>{if(current(a.getAttribute('href')||'')){a.classList.add('active');a.setAttribute('aria-current','page')}});
  const accountLink=document.querySelector('.header-actions a[href="/login.html"]');
  let accountRender=0;
  async function refreshAccountLink(){
    if(!accountLink)return;
    const render=++accountRender,active=sessionStorage.getItem('edb_token');
    accountLink.href='/login.html';accountLink.textContent='Login';
    if(!active)return;
    try{
      const user=window.EDBSession?await window.EDBSession.getUser(active):await fetch('/api/me',{headers:{Authorization:'Bearer '+active},cache:'no-store'}).then(async r=>r.ok?(await r.json()).user:null);
      if(render!==accountRender||sessionStorage.getItem('edb_token')!==active||!user)return;
      accountLink.href=['admin','super_admin'].includes(user.role)?'/admin.html':user.role==='teacher'?'/teacher.html':'/student.html';accountLink.textContent='Dashboard';
    }catch{}
  }
  refreshAccountLink();
  window.addEventListener('pageshow',event=>{if(event.persisted)refreshAccountLink();});
  // Only display actual published announcements from the configured API.
  Promise.all([fetch('/api/public/notifications').then(r=>r.ok?r.json():{}).catch(()=>({})),fetch('/api/public/site-settings').then(r=>r.ok?r.json():{}).catch(()=>({}))]).then(([n,s])=>{
    const entries=[];
    const home=s.settings?.home_announcement;
    if(s.settings?.home_announcement_enabled==='true'&&typeof home==='string'&&home.trim())entries.push(home.trim());
    const latest=n.notifications?.[0]?.title;
    if(typeof latest==='string'&&latest.trim()&&!entries.includes(latest.trim()))entries.push(latest.trim());
    const header=document.querySelector('.site-header');
    if(!entries.length||!header||document.querySelector('.edb-live-ticker'))return;
    // Two identical text groups give a seamless loop. Text is inserted safely without HTML.
    const message=entries.join('  •  ');
    const ticker=document.createElement('div');ticker.className='edb-live-ticker';ticker.setAttribute('role','region');ticker.setAttribute('aria-label','Latest announcements');
    const label=document.createElement('b');label.className='edb-ticker-label';label.textContent='Announcement';
    const viewport=document.createElement('a');viewport.href='/notifications.html';viewport.className='edb-ticker-viewport';viewport.setAttribute('aria-label',message+' — View notifications');viewport.title=message;
    const track=document.createElement('span');track.className='edb-ticker-track';track.setAttribute('aria-hidden','true');
    const group=document.createElement('span');group.className='edb-ticker-group';
    const text=document.createElement('span');text.className='edb-ticker-text';text.textContent=message;group.append(text);
    const copy=group.cloneNode(true);copy.classList.add('edb-ticker-copy');track.append(group,copy);viewport.append(track);
    ticker.append(label,viewport);header.after(ticker);
    // Set each group to at least the visible width, preserving a readable speed on all screen sizes.
    let frame=0;
    const resize=()=>{cancelAnimationFrame(frame);frame=requestAnimationFrame(()=>{
      const visible=viewport.clientWidth;if(!visible)return;
      const width=Math.ceil(Math.max(visible,text.getBoundingClientRect().width+80));
      const duration=Math.max(8,width/48);
      ticker.style.setProperty('--edb-ticker-width',width+'px');
      ticker.style.setProperty('--edb-ticker-duration',duration.toFixed(2)+'s');
      ticker.dataset.ready='true';
    });};
    resize();
    if(typeof ResizeObserver==='function'){const observer=new ResizeObserver(resize);observer.observe(viewport);observer.observe(text);}
    else window.addEventListener('resize',resize,{passive:true});
    if(document.fonts?.ready)document.fonts.ready.then(resize).catch(()=>{});
  });
 }
})();
