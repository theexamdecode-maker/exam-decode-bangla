/* Exam Decode Bangla: shared dashboard navigation, announcements and fixed chrome. */
(() => {
  const rawPath = location.pathname.toLowerCase().replace(/\/+$/, '') || '/';
  const aliases = {'/admin':'/admin.html','/student':'/student.html','/developer':'/developer.html','/admin-courses':'/admin-courses.html','/admin-video-courses':'/admin-video-courses.html','/admin-students':'/admin-students.html','/admin-payments':'/admin-payments.html','/admin-mock-tests':'/admin-mock-tests.html','/admin-mock-test-editor':'/admin-mock-test-editor.html','/course-player':'/course-player.html','/payments':'/payments.html'};
  const path = aliases[rawPath] || rawPath;
  const adminPages = ['/admin.html','/admin-courses.html','/admin-video-courses.html','/admin-students.html','/admin-payments.html','/admin-mock-tests.html','/admin-mock-test-editor.html','/admin-staff.html','/developer.html'];
  const studentPages = ['/student.html','/course-player.html','/payments.html'];
  const isAdmin = adminPages.includes(path), isStudent = studentPages.includes(path);
  const logo='/assets/exam-decode-logo.png';
  const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&','<':'<','>':'>','"':'"',"'":'''}[c]));
  const token=sessionStorage.getItem('edb_token');
  if(!document.querySelector('img[src*="exam-decode-logo"]') && !isAdmin && !isStudent){const brand=document.createElement('a');brand.className='edb-global-brand';brand.href='/';brand.innerHTML=`<img src="${logo}" alt="Exam Decode Bangla">`;document.body.prepend(brand);}

  const nav=document.createElement('aside');
  if(isAdmin||isStudent){
    nav.className='edb-side-nav';
    nav.innerHTML=`<a class="edb-side-brand" href="/"><img src="${logo}" alt="Exam Decode Bangla"></a><div class="edb-profile-mini"><span>${isAdmin?'A':'S'}</span><div><b>${isAdmin?'Admin Panel':'Student Panel'}</b><small>EXAM DECODE BANGLA</small></div></div><nav class="edb-nav-groups">
      <a class="edb-nav-link ${path==='/admin.html'||path==='/student.html'?'active':''}" href="${isAdmin?'/admin.html':'/student.html'}"><span>⌂</span>Dashboard</a>
      ${isAdmin?`
      <details class="edb-nav-group" ${path.includes('admin-courses')||path.includes('admin-video')?'open':''}><summary><span>▣</span> Courses <i>⌄</i></summary><div class="edb-subnav"><a href="/admin-courses.html">All Courses</a><a href="/admin-courses.html#add-course">Add / Edit Course</a><a href="/admin-video-courses.html">Video Classes</a></div></details>
      <details class="edb-nav-group" ${path.includes('admin-students')?'open':''}><summary><span>♙</span> Students & Enrolments <i>⌄</i></summary><div class="edb-subnav"><a href="/admin-students.html">Student Management</a><a href="/admin-students.html#enrolments">Enrolments</a></div></details>
      <details class="edb-nav-group" ${path.includes('admin-payments')?'open':''}><summary><span>₹</span> Payments <i>⌄</i></summary><div class="edb-subnav"><a href="/admin-payments.html">Payment Requests</a></div></details>
      <details class="edb-nav-group" ${path.includes('admin-mock')?'open':''}><summary><span>✎</span> Mock Tests <i>⌄</i></summary><div class="edb-subnav"><a href="/admin-mock-tests.html">Test Series</a><a href="/admin-mock-test-editor.html">Question Editor</a></div></details>
      <details class="edb-nav-group" ${path.includes('admin-staff')?'open':''}><summary><span>♧</span> Staff <i>⌄</i></summary><div class="edb-subnav"><a href="/admin-staff.html">Staff Management</a></div></details>
      <a class="edb-nav-link" href="/developer.html" data-super-only="1"><span>⚙</span>Developer Panel</a>
      <a class="edb-nav-link" href="/" ><span>↗</span>View Website</a>`:`
      <details class="edb-nav-group" open><summary><span>▣</span> My Learning <i>⌄</i></summary><div class="edb-subnav"><a href="/student.html#my-courses">My Courses</a><a href="/student.html#my-courses">Video Classes</a><a href="/student.html#available-courses">Browse Courses</a></div></details>
      <a class="edb-nav-link" href="/mock-test.html"><span>✎</span>Mock Tests</a><a class="edb-nav-link" href="/notifications.html"><span>♧</span>Notifications</a><a class="edb-nav-link" href="/payments.html"><span>₹</span>Payment History</a><a class="edb-nav-link" href="/contact.html"><span>◉</span>Help & Support</a>`}
      </nav><div class="edb-side-bottom"><a href="/" >EXAM DECODE BANGLA</a></div>`;
    document.body.prepend(nav);

    if(isAdmin){
      fetch('/api/me',{headers:{Authorization:'Bearer '+token}}).then(r=>r.ok?r.json():null).then(d=>{if(!d||d.user?.role!=='super_admin')nav.querySelectorAll('[data-super-only]').forEach(a=>a.remove());}).catch(()=>nav.querySelectorAll('[data-super-only]').forEach(a=>a.remove()));
    }
    if(isStudent){
      fetch('/api/student/courses',{headers:{Authorization:'Bearer '+token}}).then(r=>r.ok?r.json():null).then(d=>{
        const group=nav.querySelector('.edb-nav-group'); if(!group)return;
        const courses=d?.courses||[]; if(!courses.length)return;
        const sub=group.querySelector('.edb-subnav');
        courses.forEach(c=>{const wrap=document.createElement('div');wrap.className='edb-course-nav-item';wrap.innerHTML=`<a href="/course-player.html?course_id=${encodeURIComponent(c.id)}">${esc(c.name)}</a><a class="edb-community-link" href="/course-player.html?course_id=${encodeURIComponent(c.id)}#community">Community</a>`;sub.appendChild(wrap);});
      }).catch(()=>{});
    }
  }

  // Keep dashboard content in its own scroll area; the ticker and footer stay fixed.
  let shell = null;
  if(isAdmin||isStudent){
    shell=document.createElement('div');shell.className='edb-page-shell';
    [...document.body.children].forEach(el=>{if(el!==nav&&el.tagName!=='SCRIPT')shell.appendChild(el);});
    document.body.appendChild(shell);
  }

// Remove any duplicate ticker before placing the new one.
  document.querySelectorAll('.edb-live-ticker, #edb-ticker, [data-edb-ticker]').forEach(el => el.remove());

  const ticker = document.createElement('div');
  ticker.className = 'edb-live-ticker';
  ticker.setAttribute('data-edb-ticker', 'true');
  ticker.setAttribute('aria-label', 'Website announcements');
  ticker.innerHTML = '<span class="edb-ticker-label">ANNOUNCEMENT</span><div class="edb-ticker-window"><div class="edb-ticker-track"><span>Welcome to Exam Decode Bangla — Learn. Practice. Succeed.</span></div></div>';

  const headerTarget =
    document.querySelector('.site-header') ||
    document.querySelector('header') ||
    document.querySelector('.main-nav') ||
    document.querySelector('nav');

  if (headerTarget) {
    headerTarget.insertAdjacentElement('afterend', ticker);
  } else if (shell) {
    shell.prepend(ticker);
  } else {
    document.body.prepend(ticker);
  }

  // Keep it right below the top menubar across normal and dashboard layouts.
  const headerHeight = headerTarget ? Math.ceil(headerTarget.getBoundingClientRect().height) : 0;
  ticker.style.position = headerTarget ? 'sticky' : 'relative';
  ticker.style.top = headerTarget ? `${headerHeight}px` : '0px';
  ticker.style.left = '0';
  ticker.style.right = '0';
  ticker.style.width = '100%';
  ticker.style.zIndex = '990';
  ticker.style.clear = 'both';
