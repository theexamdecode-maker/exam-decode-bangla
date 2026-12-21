/* Exam Decode Bangla shared animated announcement + panel navigation */
(() => {
  const rawPath = location.pathname.toLowerCase().replace(/\/+$/, '') || '/';
  // Cloudflare Pages may expose extensionless routes such as /admin and /student.
  const routeAliases = {'/admin':'/admin.html','/student':'/student.html','/developer':'/developer.html','/admin-courses':'/admin-courses.html','/admin-video-courses':'/admin-video-courses.html','/admin-students':'/admin-students.html','/admin-payments':'/admin-payments.html','/admin-mock-tests':'/admin-mock-tests.html','/admin-mock-test-editor':'/admin-mock-test-editor.html','/course-player':'/course-player.html','/payments':'/payments.html'};
  const path = routeAliases[rawPath] || rawPath;
  const adminPages = ['/admin.html','/admin-courses.html','/admin-video-courses.html','/admin-students.html','/admin-payments.html','/admin-mock-tests.html','/admin-mock-test-editor.html','/developer.html'];
  const studentPages = ['/student.html','/course-player.html','/payments.html'];
  const isAdmin = adminPages.includes(path);
  const isStudent = studentPages.includes(path);
  const logo = '/assets/exam-decode-logo.png';
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

  // Every page gets the official transparent logo, including authentication and payment pages.
  const hasLogo = !!document.querySelector('img[src*="exam-decode-logo"]');
  if (!hasLogo) {
    const brand = document.createElement('a');
    brand.className = 'edb-global-brand'; brand.href = '/'; brand.setAttribute('aria-label','Exam Decode Bangla Home');
    brand.innerHTML = `<img src="${logo}" alt="Exam Decode Bangla">`;
    document.body.prepend(brand);
  }

  if (isAdmin || isStudent) {
    const links = isAdmin ? [
      ['⌂','Dashboard','/admin.html'],['▣','Courses','/admin-courses.html'],['▶','Video Courses','/admin-video-courses.html'],['♙','Students','/admin-students.html'],['₹','Payment Requests','/admin-payments.html'],['✎','Mock Test Series','/admin-mock-tests.html'],['⚙','Developer Panel','/developer.html','super'],['↗','View Website','/']
    ] : [
      ['⌂','Dashboard','/student.html'],['▣','My Courses','/student.html#my-courses'],['▶','Video Classes','/student.html#my-courses'],['✎','Mock Tests','/mock-test.html'],['♧','Notifications','/notifications.html'],['₹','Payment History','/payments.html'],['◉','Browse Courses','/courses.html'],['↗','Website Home','/']
    ];
    const nav = document.createElement('aside'); nav.className = 'edb-side-nav';
    nav.innerHTML = `<a class="edb-side-brand" href="/"><img src="${logo}" alt="Exam Decode Bangla"></a><div class="edb-side-caption">${isAdmin?'ADMIN MENU':'STUDENT MENU'}</div><nav>${links.map(([ic,label,url,flag])=>`<a href="${url}" ${flag?'data-super-only="1"':''} class="${path===(routeAliases[url]||url)?'active':''}"><span>${ic}</span>${label}</a>`).join('')}</nav><div class="edb-side-bottom">EXAM DECODE BANGLA</div>`;
    document.body.prepend(nav);
    if (isAdmin) {
      const token = sessionStorage.getItem('edb_token');
      fetch('/api/me',{headers:{Authorization:'Bearer '+token}}).then(r=>r.ok?r.json():null).then(d=>{
        if (!d || d.user?.role !== 'super_admin') nav.querySelectorAll('[data-super-only]').forEach(a=>a.remove());
      }).catch(()=>nav.querySelectorAll('[data-super-only]').forEach(a=>a.remove()));
    }
  }

  const ticker = document.createElement('div'); ticker.className='edb-live-ticker'; ticker.setAttribute('aria-label','Website announcements');
  ticker.innerHTML='<span class="edb-ticker-label">ANNOUNCEMENT</span><div class="edb-ticker-window"><div class="edb-ticker-track"><span>Loading latest announcements…</span></div></div>';
  const insertionTarget = document.querySelector('.site-header') || document.querySelector('.edb-global-brand') || document.querySelector('main') || document.body.firstElementChild;
  if (insertionTarget && insertionTarget.parentNode) insertionTarget.parentNode.insertBefore(ticker, insertionTarget.nextSibling);
  else document.body.prepend(ticker);

  Promise.all([
    fetch('/api/public/notifications').then(r=>r.ok?r.json():{notifications:[]}).catch(()=>({notifications:[]})),
    fetch('/api/public/site-settings').then(r=>r.ok?r.json():{settings:{}}).catch(()=>({settings:{}}))
  ]).then(([n,s])=>{
    const notices=(n.notifications||[]).filter(x=>Number(x.published)===1);
    const announcement=s.settings?.home_announcement_enabled==='true' && s.settings?.home_announcement ? [{title:s.settings.home_announcement,body:'',isNew:true}]:[];
    const items=[...announcement,...notices];
    const track=ticker.querySelector('.edb-ticker-track');
    if(!items.length){ticker.classList.add('is-empty');track.innerHTML='<span>Welcome to Exam Decode Bangla — Learn. Practice. Succeed.</span>';return;}
    const html=items.map((x,i)=>`<span class="edb-ticker-item">${(x.isNew||i===0)?'<b class="edb-new">NEW</b>':''}<strong>${esc(x.title)}</strong>${x.body?` — ${esc(x.body)}`:''}</span>`).join('<i class="edb-ticker-dot">◆</i>');
    track.innerHTML=html+html;
    const duration=Math.max(22,items.reduce((v,x)=>v+String(x.title||'').length+String(x.body||'').length,0)*0.22);
    track.style.animationDuration=duration+'s';
  }).catch(()=>{});
})();
