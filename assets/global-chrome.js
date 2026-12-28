/* Shared, responsive application navigation. No protected data is embedded in HTML. */
(() => {
 const raw=location.pathname.replace(/\/$/,'')||'/index.html';const path=raw.endsWith('.html')?raw:raw+'.html';
 const admin = /^\/admin-|^\/developer\.html$/.test(path);
 const student = ['/student.html','/course-player.html','/payments.html','/payment.html'].includes(path);
 const teacher = path==='/teacher.html';
 const dashboard=admin||student||teacher;
 const auth = document.body.classList.contains('auth-page');
 const token=sessionStorage.getItem('edb_token');
 const current=(url)=>url.split('?')[0].split('#')[0]===path&&(url.includes('#')?url.split('#')[1]===location.hash.slice(1):!location.hash);
 const link=(url,label,icon='')=>'<a href="'+url+'" class="edb-nav-link'+(current(url)?' active':'')+'"'+(current(url)?' aria-current="page"':'')+'><span aria-hidden="true">'+icon+'</span>'+label+'</a>';
 if (dashboard) {
  document.body.classList.add('edb-dashboard');
  const shell=document.createElement('div');shell.className='edb-page-shell';
  [...document.body.children].forEach(el=>{if(!['SCRIPT','STYLE'].includes(el.tagName))shell.appendChild(el)});
  const nav=document.createElement('aside');nav.className='edb-side-nav';nav.id='edb-nav';
  const adminLinks=link('/admin.html','Overview','▦')+link('/admin.html?view=students','Manage students','♙')+link('/admin-students.html','Student directory','•')+link('/admin.html?view=teachers','Teachers','♧')+link('/admin-courses.html','Course setup & QR','▤')+link('/admin-video-courses.html','Video classes','▷')+link('/admin-payments.html','Payment requests','₹')+link('/admin.html?view=analytics','Analytics','▥')+link('/admin-mock-tests.html','Mock tests','✎')+link('/admin-current-affairs.html','Current Affairs','▤');
  const studentLinks=link('/student.html','Dashboard','▦')+link('/student.html#my-courses','My courses','▤')+link('/student.html#available-courses','Browse courses','⊕')+link('/student.html#profile','My profile','♙')+link('/mock-test.html','Mock tests','✎')+link('/payments.html','Payment history','₹')+link('/notifications.html','Notifications','•')+link('/current-affairs.html','Current Affairs','▤');
  nav.innerHTML='<a class="edb-side-brand" href="/"><img src="/assets/exam-decode-logo.webp" alt=""><div><b>Exam Decode Bangla</b><small>'+(admin?'Admin workspace':teacher?'Teacher workspace':'Student workspace')+'</small></div></a><nav aria-label="Workspace navigation">'+(admin?adminLinks:teacher?link('/teacher.html','My courses','▤'):studentLinks)+'<div id="edb-super-link" hidden>'+link('/developer.html','Developer panel','⚙')+'</div>'+link('/','View website','↗')+link('/contact.html','Support','?')+'</nav><button class="edb-signout" type="button">Sign out ↪</button>';
  const bar=document.createElement('div');bar.className='edb-mobile-bar';bar.innerHTML='<a href="/">Exam Decode Bangla</a><button type="button" aria-controls="edb-nav" aria-expanded="false">☰ Menu</button>';bar.querySelector('button').onclick=()=>{const open=nav.classList.toggle('open');bar.querySelector('button').setAttribute('aria-expanded',String(open))};
  document.body.prepend(bar,nav,shell);
  nav.querySelector('.edb-signout').onclick=async()=>{try{await fetch('/api/logout',{method:'POST',headers:{Authorization:'Bearer '+token}})}catch{}sessionStorage.removeItem('edb_token');location.replace('/login.html')};
  if(admin&&token)fetch('/api/me',{headers:{Authorization:'Bearer '+token}}).then(r=>r.ok?r.json():null).then(d=>{if(d?.user?.role==='super_admin')nav.querySelector('#edb-super-link').hidden=false}).catch(()=>{});
 } else if(!auth){
  const publicNav=document.querySelector('.site-header nav');if(publicNav&&!publicNav.querySelector('a[href="/current-affairs.html"]')){const a=document.createElement('a');a.href='/current-affairs.html';a.textContent='Current Affairs';const notices=publicNav.querySelector('a[href="/notifications.html"]');if(notices)publicNav.insertBefore(a,notices);else publicNav.append(a);}
  document.querySelectorAll('.site-header nav a').forEach(a=>{if(current(a.getAttribute('href')||'')){a.classList.add('active');a.setAttribute('aria-current','page')}});
  if(token){fetch('/api/me',{headers:{Authorization:'Bearer '+token}}).then(r=>r.ok?r.json():null).then(d=>{if(!d?.user)return;const a=document.querySelector('.header-actions a[href="/login.html"]');if(a){a.href=['admin','super_admin'].includes(d.user.role)?'/admin.html':d.user.role==='teacher'?'/teacher.html':'/student.html';a.textContent='Dashboard'}}).catch(()=>{})}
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
    const toggle=document.createElement('button');toggle.type='button';toggle.className='edb-ticker-toggle';toggle.textContent='Pause';toggle.setAttribute('aria-label','Pause announcement animation');toggle.setAttribute('aria-pressed','false');
    toggle.addEventListener('click',()=>{const paused=ticker.dataset.paused==='true';ticker.dataset.paused=String(!paused);toggle.textContent=paused?'Pause':'Resume';toggle.setAttribute('aria-label',paused?'Pause announcement animation':'Resume announcement animation');toggle.setAttribute('aria-pressed',String(!paused));});
    ticker.append(label,viewport,toggle);header.after(ticker);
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
