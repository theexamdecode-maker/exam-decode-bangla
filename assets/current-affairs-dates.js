/* Shared helpers for the Drive-backed Current Affairs module. No article data kept in browser storage. */
(() => {
  const $=id=>document.getElementById(id);
  const categories=['National','International','West Bengal','Economy','Science & Technology','Sports','Environment','Awards & Honours','Important Days','Appointments','Defence','Other'];
  const el=(tag,cls,value)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(value!==undefined)e.textContent=value;return e;};
  const admin=document.body.dataset.caPage==="admin",base=admin?"/api/admin/current-affairs":"/api/current-affairs";
  const token=()=>sessionStorage.getItem("edb_token")||"";
  const api=async (path="",opts={})=>{
    const headers={Accept:"application/json",...(admin?{Authorization:"Bearer "+token()}:{}),...(opts.body?{"Content-Type":"application/json"}:{})};
    const r=await fetch(base+path,{...opts,headers,cache:"no-store"});let data;
    try{data=await r.json()}catch{throw Error("Unexpected server response. Check the deployment.")};
    if(!r.ok||data.success===false){if(admin&&r.status===401)location.replace("/login.html");throw Error(data.error||"Request failed.")}
    return data;
  };
  const note=(target,text="",error=false)=>{target.textContent=text;target.dataset.error=String(error)};
  const option=(value,label)=>{const o=el("option","",label);o.value=value;return o};
  const fillCategories=(node,all=false)=>{node.replaceChildren(option("",all?"All categories":"Select category"),...categories.map(c=>option(c,c)))};
  const formatMonth=s=>{const [y,m]=s.split("-");return new Date(Number(y),Number(m)-1,1).toLocaleDateString("en-IN",{month:"long",year:"numeric"})};
  const fillMonths=(node,months)=>{const old=node.value;node.replaceChildren(option("","All months"),...(months||[]).map(m=>option(m,formatMonth(m))));if((months||[]).includes(old))node.value=old};
  const fmtDate=s=>{const d=new Date(s+"T00:00:00Z");return isNaN(d)?s:d.toLocaleDateString("en-IN",{day:"numeric",month:"short",year:"numeric",timeZone:"UTC"})};
  function meta(a,withStatus=false){const m=el("div","ca-meta");m.append(el("span","ca-pill",a.category),el("span","",fmtDate(a.date)));if(withStatus)m.append(el("span","ca-pill "+a.status,a.status));if(a.hasImage)m.append(el("span","","Image"));return m}
  function pageControls(data,prev,next,label){label.textContent=data.total?"Page "+data.page+" of "+Math.max(1,Math.ceil(data.total/data.limit)):"No results";prev.disabled=data.page<=1;next.disabled=data.page*data.limit>=data.total}
  const query=(params)=>"?"+new URLSearchParams(params).toString();
  const today=()=>{const d=Object.fromEntries(new Intl.DateTimeFormat("en",{timeZone:"Asia/Kolkata",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date()).map(p=>[p.type,p.value]));return d.year+"-"+d.month+"-"+d.day};
  const safeLink=url=>{try{const u=new URL(url);return ["https:","http:"].includes(u.protocol)?u.href:""}catch{return ""}};
  let page=1,requestVersion=0;
  if(!admin){
    const params=new URLSearchParams(location.search),search=$("caSearch"),month=$("caMonth"),category=$("caCategory");
    const list=$("caResults"),notice=$("caStatus"),listing=$("caListing"),detail=$("caDetail");
    const prev=$("caPrev"),next=$("caNext"),pager=$("caPager"),clear=$("caClear");
    const validMonth=m=>/^\d{4}-(0[1-9]|1[0-2])$/.test(m||"");
    const validDate=d=>typeof d==="string"&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&!isNaN(Date.parse(d+"T00:00:00Z"))&&new Date(d+"T00:00:00Z").toISOString().slice(0,10)===d;
    function previousDay(d,n=1){const day=new Date(d+"T00:00:00Z");day.setUTCDate(day.getUTCDate()-n);return day.toISOString().slice(0,10)}
    function dateHeading(d){return validDate(d)?new Date(d+"T00:00:00Z").toLocaleDateString("en-IN",{weekday:"long",day:"numeric",month:"long",year:"numeric",timeZone:"UTC"}):"Other updates"}
    const dayToday=$("caDateToday"),dayYesterday=$("caDateYesterday"),dayMore=$("caDateMore"),datePicker=$("caDatePicker"),olderDate=$("caOlderDate");
    let selectedDate=validDate(params.get("date"))&&params.get("date")<today()?params.get("date"):"";
    let archiveCache=null;
    function setMonth(value){
      if(value&&![...month.options].some(o=>o.value===value))month.append(option(value,formatMonth(value)));
      month.value=value;
    }
    function dateNav(){
      const now=today(),yesterday=previousDay(now),isToday=!selectedDate&&!month.value;
      dayToday.setAttribute("aria-pressed",String(isToday));
      dayYesterday.setAttribute("aria-pressed",String(selectedDate===yesterday));
      dayMore.classList.toggle("is-selected",Boolean(selectedDate&&selectedDate<yesterday));
      $("caNavToday").textContent=fmtDate(now);$("caNavToday").dateTime=now;
      $("caNavYesterday").textContent=fmtDate(yesterday);$("caNavYesterday").dateTime=yesterday;
      $("caMoreLabel").textContent=selectedDate&&selectedDate<yesterday?fmtDate(selectedDate):"Older dates";
      olderDate.max=previousDay(now,2);
      if(selectedDate&&selectedDate<yesterday)olderDate.value=selectedDate;
    }

    fillCategories(category,true);
    search.value=(params.get("q")||"").slice(0,120);
    if(validMonth(params.get("month"))){month.append(option(params.get("month"),formatMonth(params.get("month"))));month.value=params.get("month")}
    if(categories.includes(params.get("category")))category.value=params.get("category");
    if(selectedDate)setMonth(selectedDate.slice(0,7));
    dateNav();
    const requestedPage=Number(params.get("page"));if(Number.isSafeInteger(requestedPage)&&requestedPage>0&&requestedPage<=100000)page=requestedPage;
    const dateEl=$("caHeroDate");
    if(dateEl){const d=new Date(today()+"T00:00:00Z");$("caTodayDay").textContent=d.getUTCDate();$("caTodayMonth").textContent=d.toLocaleDateString("en-IN",{month:"short",year:"numeric",timeZone:"UTC"});dateEl.hidden=false}
    const filters=()=>({q:search.value.trim(),month:month.value,category:category.value});
    const filtered=f=>Boolean(f.q||f.month||f.category);
    function listParams(){const p=new URLSearchParams();for(const [k,v] of Object.entries(filters()))if(v)p.set(k,v);if(selectedDate)p.set("date",selectedDate);if(page>1)p.set("page",String(page));return p}
    const listUrl=()=>{const p=listParams().toString();return "/current-affairs.html"+(p?"?"+p:"")};
    function articleUrl(id){const p=listParams();p.set("id",String(id));return "/current-affairs.html?"+p.toString()}
    function publicMeta(a){
      const m=el("div","ca-meta"),pill=el("span","ca-pill",a.category||"Other"),date=el("time","",fmtDate(a.date||""));
      pill.dataset.topic=a.category||"Other";if(a.date)date.dateTime=a.date;m.append(pill,date);return m;
    }
    function card(a,featured,compact=false){
      const c=el("article","ca-card"+(featured?" ca-featured":"")+(compact?" ca-compact":"")),link=el("a","ca-card-link"),content=el("div","ca-card-content");
      link.href=articleUrl(a.id);
      if(a.hasImage){
        const media=el("div","ca-card-photo"),img=el("img");c.classList.add("ca-has-image");
        img.alt="";img.loading=featured?"eager":"lazy";img.decoding="async";
        img.addEventListener("error",()=>{media.remove();c.classList.remove("ca-has-image")},{once:true});
        img.src=base+"/"+encodeURIComponent(a.id)+"/image";media.append(img);link.append(media);
      }
      if(featured)content.append(el("span","ca-featured-label",a.date===today()?"LATEST ARTICLE":"HIGHLIGHT"));
      content.append(publicMeta(a),el("h2","",a.title||"Untitled article"));
      const summary=String(a.summary||"");if(summary)content.append(el("p","",summary+(summary.length>=180&&!/[.…]$/.test(summary)?"…":"")));
      content.append(el("span","ca-read","Read article"));link.append(content);c.append(link);return c;
    }
    function updateFilterUI(){
      const active=filtered(filters())||!!selectedDate;
      if(clear)clear.disabled=!active;
      $("caResultsTitle").textContent=selectedDate?"Daily updates":active?"Search results":"Latest updates";
      dateNav();
    }
    function checkPage(data){
      if(!Array.isArray(data.articles)||!Number.isFinite(Number(data.total))||Number(data.total)<0||
         !(Number(data.limit)>0)||!(Number(data.page)>0))throw Error("Unexpected article data. Please try again.");
      return data;
    }
    // The existing Drive API supports month, not exact date; use its paginated
    // monthly list for an older-date selection, without changing the server.
    // Keep only a temporary in-memory result for paging, never browser storage.
    async function loadArchive(f,version){
      const key=JSON.stringify([selectedDate,f]);
      if(archiveCache?.key===key)return archiveCache.data;
      const first=checkPage(await api(query({...f,page:1,limit:20})));
      if(version!==requestVersion)return null;
      const pages=Math.max(1,Math.ceil(Number(first.total)/Number(first.limit)));
      const all=[...first.articles],seen=new Set(all.map(a=>a.id));
      for(let nextPage=2;nextPage<=pages;nextPage+=3){
        const batch=await Promise.all(Array.from({length:Math.min(3,pages-nextPage+1)},(_,i)=>api(query({...f,page:nextPage+i,limit:20})).then(checkPage)));
        if(version!==requestVersion)return null;
        for(const part of batch)for(const article of part.articles)if(!seen.has(article.id)){all.push(article);seen.add(article.id)}
      }
      const cutoff=selectedDate;
      const articles=all.filter(a=>validDate(a.date)&&a.date<=cutoff).sort((a,b)=>b.date.localeCompare(a.date));
      const data={articles,months:first.months||[],limit:Number(first.limit),total:articles.length};
      archiveCache={key,data};
      return data;
    }
    function renderGroups(articles,f){
      const groups=new Map();
      for(const a of articles){const d=validDate(a.date)?a.date:"";if(!groups.has(d))groups.set(d,[]);groups.get(d).push(a)}
      const dates=[...groups.keys()].sort((a,b)=>b.localeCompare(a));
      const spotlight=selectedDate||(f.month?dates[0]:today());
      if(spotlight&&page===1&&!groups.has(spotlight))groups.set(spotlight,[]);
      const ordered=[...(spotlight&&groups.has(spotlight)?[spotlight]:[]),...dates.filter(d=>d!==spotlight)];
      list.classList.add("ca-grouped-results");
      for(const d of ordered){
        const rows=groups.get(d),active=!!d&&d===spotlight;
        const section=el("section","ca-date-group "+(active?"ca-date-focus":"ca-date-older"));
        const heading=el("div","ca-date-group-head"),title=el("h3","",dateHeading(d));
        if(d){const time=el("time","",dateHeading(d));time.dateTime=d;title.replaceChildren(time)}
        heading.append(title);
        const label=d===today()?"Today":d===previousDay(today())?"Yesterday":"";
        if(label)heading.append(el("span","ca-day-label",label));
        heading.append(el("span","ca-date-count",rows.length+" "+(rows.length===1?"article":"articles")));
        section.append(heading);
        if(!rows.length){section.append(el("p","ca-date-empty","No articles for this date yet."));}
        else{
          const grid=el("div","ca-results "+(active?"ca-day-grid":"ca-compact-grid"));
          rows.forEach((a,i)=>grid.append(card(a,active&&i===0&&(!f.q&&!f.category),!active)));
          section.append(grid);
        }
        list.append(section);
      }
    }
    async function load(){
      const version=++requestVersion,f=filters();updateFilterUI();
      try{const p=listParams().toString();history.replaceState(null,"",location.pathname+(p?"?"+p:""))}catch{}
      note(notice,"Loading current affairs…");list.replaceChildren();list.setAttribute("aria-busy","true");$("caCount").textContent="";prev.disabled=next.disabled=true;if(pager)pager.hidden=true;
      try{
        let data;
        if(selectedDate){
          const archive=await loadArchive(f,version);
          if(version!==requestVersion||!archive)return;
          data={...archive,page,articles:archive.articles.slice((page-1)*archive.limit,page*archive.limit)};
        }else data=checkPage(await api(query({...f,page,limit:12})));
        if(version!==requestVersion)return;
        const last=Math.max(1,Math.ceil(Number(data.total)/Number(data.limit)));
        if(page>last){page=last;return load()}
        const selected=month.value,months=(Array.isArray(data.months)?data.months:[]).filter(validMonth);
        fillMonths(month,months);if(selected&&!months.includes(selected)){month.append(option(selected,formatMonth(selected)));month.value=selected}
        $("caCount").textContent=Number(data.total)+" article"+(Number(data.total)===1?"":"s");
        pageControls(data,prev,next,$("caPageLabel"));if(pager)pager.hidden=last<=1;
        if(data.articles.length||selectedDate||(!filtered(f)&&page===1))renderGroups(data.articles,f);
        note(notice,data.articles.length||selectedDate||(!filtered(f)&&page===1)?"":filtered(f)?"No articles match your search. Try another keyword or reset the filters.":"No current affairs have been published yet. Check back soon.");
      }catch(e){if(version===requestVersion)note(notice,e.message,true)}
      finally{if(version===requestVersion)list.setAttribute("aria-busy","false")}
    }
    function chooseDate(d){
      selectedDate=d===today()?"":d;
      setMonth(selectedDate?selectedDate.slice(0,7):"");
      page=1;archiveCache=null;datePicker.hidden=true;dayMore.setAttribute("aria-expanded","false");load();
    }
    dayToday.onclick=()=>chooseDate(today());
    dayYesterday.onclick=()=>chooseDate(previousDay(today()));
    dayMore.onclick=()=>{
      datePicker.hidden=!datePicker.hidden;dayMore.setAttribute("aria-expanded",String(!datePicker.hidden));
      if(!datePicker.hidden)olderDate.focus();
    };
    datePicker.addEventListener("submit",e=>{
      e.preventDefault();
      const d=olderDate.value;
      if(validDate(d)&&d<=previousDay(today(),2))chooseDate(d);
    });
    async function showDetail(id){
      listing.hidden=true;detail.hidden=false;const back=$("caBack");if(back)back.href=listUrl();
      note($("caDetailStatus"),"Loading article…");
      try{
        const {article:a}=await api("/"+encodeURIComponent(id));
        $("caDetailMeta").replaceChildren(publicMeta(a));$("caTitle").textContent=a.title;$("caBody").textContent=a.body;
        const img=$("caDetailImage");img.hidden=!a.hasImage;if(a.hasImage){img.alt=a.imageAlt||a.title;img.onerror=()=>{img.hidden=true};img.src=base+"/"+encodeURIComponent(a.id)+"/image";}
        const url=safeLink(a.sourceUrl),source=$("caSource");source.hidden=!url;if(url)$("caSourceLink").href=url;
        note($("caDetailStatus"),"");document.title=a.title+" | Exam Decode Bangla";
      }catch(e){note($("caDetailStatus"),e.message,true)}
    }
    $("caFilters").addEventListener("submit",e=>{e.preventDefault();archiveCache=null;page=1;load()});
    month.addEventListener("change",()=>{selectedDate="";archiveCache=null;page=1;load()});
    category.addEventListener("change",()=>{archiveCache=null;page=1;load()});
    search.addEventListener("input",()=>{if(clear)clear.disabled=!(filtered(filters())||selectedDate)});
    if(clear)clear.onclick=()=>{search.value=month.value=category.value="";selectedDate="";archiveCache=null;page=1;datePicker.hidden=true;dayMore.setAttribute("aria-expanded","false");load()};
    prev.onclick=()=>{if(!prev.disabled&&page>1){page--;load()}};next.onclick=()=>{if(!next.disabled){page++;load()}};
    const id=params.get("id");id?showDetail(id):load();return;
  }
  if(!token()){location.replace("/login.html");return}
  const form=$("caForm"),notice=$("caAdminStatus"),listStatus=$("caListStatus"),rows=$("caAdminRows"),save=$("caSave"),preview=$("caPreview");
  fillCategories($("aCategory"));fillCategories($("filterCategory"),true);
  let editing=null,revision=0,existingImage=false,imageObjectUrl=null,submitting=false,removeImage=false;
  function clearPreview(){if(imageObjectUrl)URL.revokeObjectURL(imageObjectUrl);imageObjectUrl=null;preview.removeAttribute("src");preview.hidden=true}
  function reset(){form.reset();editing=null;revision=0;existingImage=false;removeImage=false;clearPreview();$("aDate").value=today();$("aStatus").value="draft";$("caEditorTitle").textContent="Add Current Affairs";save.textContent="Save article";$("caRemoveImage").hidden=true;note(notice,"")}
  function encodeFile(file){return new Promise((resolve,reject)=>{const reader=new FileReader;reader.onload=()=>resolve(String(reader.result).split(",")[1]);reader.onerror=reject;reader.readAsDataURL(file)})}
  function validateImage(file){if(!["image/jpeg","image/png","image/webp"].includes(file.type))throw Error("Choose a JPG, PNG or WebP image.");if(file.size>3*1024*1024)throw Error("Image must be 3 MB or smaller.")}
  $("aImage").onchange=()=>{const f=$("aImage").files[0];if(!f)return;try{validateImage(f);clearPreview();imageObjectUrl=URL.createObjectURL(f);preview.src=imageObjectUrl;preview.hidden=false;removeImage=false;$("caRemoveImage").hidden=false;note(notice,"")}catch(e){$("aImage").value="";note(notice,e.message,true)}};
  $("caRemoveImage").onclick=()=>{$("aImage").value="";removeImage=true;clearPreview();$("caRemoveImage").hidden=true;note(notice,"Image will be removed when you save.")};
  $("caNew").onclick=()=>{if(!submitting)reset()};
  async function edit(a){
    if(submitting)return;note(notice,"Loading article…");try{
      const {article:d}=await api("/"+encodeURIComponent(a.id));reset();editing=d.id;revision=d.revision;existingImage=d.hasImage;
      $("aTitle").value=d.title;$("aDate").value=d.date;$("aCategory").value=d.category;$("aBody").value=d.body;$("aSource").value=d.sourceUrl||"";$("aAlt").value=d.imageAlt||"";$("aStatus").value=d.status;
      $("caEditorTitle").textContent="Edit Current Affairs";save.textContent="Save changes";$("caRemoveImage").hidden=!existingImage;
      if(existingImage){
        const selected=editing;fetch(base+"/"+encodeURIComponent(editing)+"/image",{headers:{Authorization:"Bearer "+token()}}).then(r=>r.ok?r.blob():Promise.reject(Error("Image unavailable"))).then(blob=>{if(editing!==selected||removeImage||$("aImage").files.length)return;clearPreview();imageObjectUrl=URL.createObjectURL(blob);preview.src=imageObjectUrl;preview.hidden=false}).catch(()=>{});
      }
      note(notice,"");$("caEditor").scrollIntoView({behavior:"smooth",block:"start"});$("aTitle").focus({preventScroll:true});
    }catch(e){note(notice,e.message,true)}
  }
  async function archive(a){
    if(submitting||!confirm("Archive this article? It will be hidden from students but retained in Drive."))return;
    submitting=true;try{await api("/"+encodeURIComponent(a.id),{method:"DELETE",body:JSON.stringify({revision:a.revision})});if(editing===a.id)reset();note(notice,"Article archived.");loadAdmin()}catch(e){note(notice,e.message,true)}finally{submitting=false}
  }
  async function loadAdmin(){
    const version=++requestVersion;note(listStatus,"Loading articles…");rows.replaceChildren();
    try{
      const d=await api(query({q:$("filterSearch").value.trim(),month:$("filterMonth").value,category:$("filterCategory").value,status:$("filterStatus").value,page}));
      if(version!==requestVersion)return;fillMonths($("filterMonth"),d.months);pageControls(d,$("adminPrev"),$("adminNext"),$("adminPageLabel"));$("caAdminCount").textContent=d.total+" articles";
      for(const a of d.articles){
        const row=el("article","ca-list-row"),actions=el("div","ca-actions"),editBtn=el("button","ca-btn","Edit");editBtn.type="button";editBtn.onclick=()=>edit(a);actions.append(editBtn);
        if(a.status==="published"){const link=el("a","ca-btn","View");link.href="/current-affairs.html?id="+encodeURIComponent(a.id);link.target="_blank";link.rel="noopener";actions.append(link)}
        if(a.status!=="archived"){const arch=el("button","ca-btn danger","Archive");arch.type="button";arch.onclick=()=>archive(a);actions.append(arch)}
        row.append(meta(a,true),el("h3","",a.title),actions);rows.append(row);
      }
      note(listStatus,d.total?"":"No articles found. Create your first Current Affairs article.");
    }catch(e){if(version===requestVersion)note(listStatus,e.message,true)}
  }
  form.addEventListener("submit",async e=>{
    e.preventDefault();if(submitting||!form.reportValidity())return;
    submitting=true;save.disabled=true;note(notice,"Saving to Google Drive…");
    try{
      const data={title:$("aTitle").value.trim(),date:$("aDate").value,category:$("aCategory").value,body:$("aBody").value.trim(),sourceUrl:$("aSource").value.trim(),imageAlt:$("aAlt").value.trim(),status:$("aStatus").value,revision,removeImage};
      const file=$("aImage").files[0];if(file){validateImage(file);data.image={mime:file.type,base64:await encodeFile(file)}}
      const result=await api(editing?"/"+encodeURIComponent(editing):"",{method:editing?"PUT":"POST",body:JSON.stringify(data)});
      reset();note(notice,result.article.status==="published"?"Article published successfully.":"Article saved to Google Drive.");page=1;await loadAdmin();
    }catch(err){note(notice,err.message,true)}finally{submitting=false;save.disabled=false}
  });
  $("caAdminFilters").onsubmit=e=>{e.preventDefault();page=1;loadAdmin()};
  ["filterMonth","filterCategory","filterStatus"].forEach(id=>$(id).onchange=()=>{page=1;loadAdmin()});
  $("adminPrev").onclick=()=>{if(page>1){page--;loadAdmin()}};$("adminNext").onclick=()=>{page++;loadAdmin()};
  reset();loadAdmin();
})();
