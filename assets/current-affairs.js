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
    fillCategories(category,true);
    search.value=(params.get("q")||"").slice(0,120);
    if(validMonth(params.get("month"))){month.append(option(params.get("month"),formatMonth(params.get("month"))));month.value=params.get("month")}
    if(categories.includes(params.get("category")))category.value=params.get("category");
    const requestedPage=Number(params.get("page"));if(Number.isSafeInteger(requestedPage)&&requestedPage>0&&requestedPage<=100000)page=requestedPage;
    const dateEl=$("caHeroDate");
    if(dateEl){const d=new Date(today()+"T00:00:00Z");$("caTodayDay").textContent=d.getUTCDate();$("caTodayMonth").textContent=d.toLocaleDateString("en-IN",{month:"short",year:"numeric",timeZone:"UTC"});dateEl.hidden=false}
    const filters=()=>({q:search.value.trim(),month:month.value,category:category.value});
    const filtered=f=>Boolean(f.q||f.month||f.category);
    function listParams(){const p=new URLSearchParams();for(const [k,v] of Object.entries(filters()))if(v)p.set(k,v);if(page>1)p.set("page",String(page));return p}
    const listUrl=()=>{const p=listParams().toString();return "/current-affairs.html"+(p?"?"+p:"")};
    function articleUrl(id){const p=listParams();p.set("id",String(id));return "/current-affairs.html?"+p.toString()}
    function publicMeta(a){
      const m=el("div","ca-meta"),pill=el("span","ca-pill",a.category||"Other"),date=el("time","",fmtDate(a.date||""));
      pill.dataset.topic=a.category||"Other";if(a.date)date.dateTime=a.date;m.append(pill,date);return m;
    }
    function card(a,featured){
      const c=el("article","ca-card"+(featured?" ca-featured":"")),link=el("a","ca-card-link"),content=el("div","ca-card-content");
      link.href=articleUrl(a.id);
      if(a.hasImage){
        const media=el("div","ca-card-photo"),img=el("img");c.classList.add("ca-has-image");
        img.alt="";img.loading=featured?"eager":"lazy";img.decoding="async";
        img.addEventListener("error",()=>{media.remove();c.classList.remove("ca-has-image")},{once:true});
        img.src=base+"/"+encodeURIComponent(a.id)+"/image";media.append(img);link.append(media);
      }
      if(featured)content.append(el("span","ca-featured-label","LATEST ARTICLE"));
      content.append(publicMeta(a),el("h2","",a.title||"Untitled article"));
      const summary=String(a.summary||"");if(summary)content.append(el("p","",summary+(summary.length>=180&&!/[.…]$/.test(summary)?"…":"")));
      content.append(el("span","ca-read","Read article"));link.append(content);c.append(link);return c;
    }
    function updateFilterUI(){const active=filtered(filters());if(clear)clear.disabled=!active;if($("caResultsTitle"))$("caResultsTitle").textContent=active?"Search results":"Latest updates"}
    async function load(){
      const version=++requestVersion,f=filters();updateFilterUI();
      try{const p=listParams().toString();history.replaceState(null,"",location.pathname+(p?"?"+p:""))}catch{}
      note(notice,"Loading current affairs…");list.replaceChildren();list.setAttribute("aria-busy","true");$("caCount").textContent="";prev.disabled=next.disabled=true;if(pager)pager.hidden=true;
      try{
        const data=await api(query({...f,page,limit:12}));
        if(version!==requestVersion)return;
        if(!Array.isArray(data.articles)||!Number.isFinite(Number(data.total))||!(Number(data.limit)>0)||!(Number(data.page)>0))throw Error("Unexpected article data. Please try again.");
        const last=Math.max(1,Math.ceil(Number(data.total)/Number(data.limit)));
        if(page>last){page=last;return load()}
        const selected=month.value,months=(Array.isArray(data.months)?data.months:[]).filter(validMonth);
        fillMonths(month,months);if(selected&&!months.includes(selected)){month.append(option(selected,formatMonth(selected)));month.value=selected}
        $("caCount").textContent=Number(data.total)+" article"+(Number(data.total)===1?"":"s");
        pageControls(data,prev,next,$("caPageLabel"));if(pager)pager.hidden=last<=1;
        data.articles.forEach((a,i)=>list.append(card(a,!filtered(f)&&page===1&&i===0)));
        note(notice,data.articles.length?"":filtered(f)?"No articles match your search. Try another keyword or reset the filters.":"No current affairs have been published yet. Check back soon.");
      }catch(e){if(version===requestVersion)note(notice,e.message,true)}
      finally{if(version===requestVersion)list.setAttribute("aria-busy","false")}
    }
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
    $("caFilters").addEventListener("submit",e=>{e.preventDefault();page=1;load()});
    [month,category].forEach(node=>node.addEventListener("change",()=>{page=1;load()}));
    search.addEventListener("input",()=>{if(clear)clear.disabled=!filtered(filters())});
    if(clear)clear.onclick=()=>{search.value=month.value=category.value="";page=1;load()};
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
