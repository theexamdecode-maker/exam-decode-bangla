/* Admin/member messaging: plain text only, no message data in persistent storage. */
(() => {
"use strict";
const $=id=>document.getElementById(id),token=sessionStorage.getItem("edb_token"),endpoint="/api/admin-messages";
const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!=null)n.textContent=text;return n;};
const format=new Intl.DateTimeFormat("en-IN",{timeZone:"Asia/Kolkata",day:"2-digit",month:"short",year:"numeric",hour:"numeric",minute:"2-digit"});
const time=v=>{const d=new Date(v);return Number.isFinite(d.getTime())?format.format(d)+" IST":"";};
const number=v=>new Intl.NumberFormat("en-IN").format(Number(v)||0);
const audiences={students:"All students",teachers:"All teachers",everyone:"Everyone"};
let role="",admin=false,tab="inbox",peer=null,listPage=1,listLast=1,listSeq=0,threadSeq=0,historySeq=0,historyPage=1,historyLast=1,search="",thread=[],hasOlder=false,readThrough=0,writing=false,threadLoading=false,started=false,stopped=false,timer,counts=null,sendRef=null,broadcastRef=null,listSignature="",historySignature="";
function notice(id,text,error=false){const n=$(id);n.textContent=text||"";n.classList.toggle("error",error);if(["appStatus","broadcastStatus"].includes(id))n.hidden=!text;}
function ref(){return crypto.randomUUID?crypto.randomUUID():Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,"0")).join("");}
function requestRef(old,key){return old?.key===key?old:{key,id:ref()};}
function currentToken(){return sessionStorage.getItem("edb_token")===token;}
function wipe(){stopped=true;clearInterval(timer);thread=[];peer=null;listSeq++;threadSeq++;historySeq++;for(const id of ["timeline","peopleList","historyList"])$(id).replaceChildren();$("message").value="";$("broadcastMessage").value="";$("conversationArea").hidden=true;$("broadcastArea").hidden=true;$("adminTabs").hidden=true;}
function gate(error){if(error?.status===401||!currentToken()){wipe();if(window.parent!==window){location.replace("/login.html?reason=required");}else if(window.EDBSession)window.EDBSession.signInRequired(token,"expired");else{sessionStorage.removeItem("edb_token");location.replace("/login.html");}return true;}if(error?.status===403&&(!started||error.message==="Message access unavailable.")){wipe();notice("appStatus",error.message,true);return true;}return false;}
async function api(view={},method="GET",body){
 if(stopped||!currentToken())throw Object.assign(Error("Please sign in again."),{status:401});
 const q=new URLSearchParams(view);const r=await fetch(endpoint+(q.toString()?"?"+q:""),{method,cache:"no-store",headers:{Authorization:"Bearer "+token,...(body?{"Content-Type":"application/json"}:{})},...(body?{body:JSON.stringify(body)}:{})});
 let d;try{d=await r.json();}catch{}
 if(!r.ok||!d?.success)throw Object.assign(Error(d?.error||"Unable to connect. Try again."),{status:r.status});
 if(!currentToken())throw Object.assign(Error("Please sign in again."),{status:401});
 return d;
}
function updateBadge(n){if(!admin)return;const badge=$("inboxBadge");badge.textContent=Number(n)>99?"99+":String(Number(n)||0);badge.hidden=!Number(n);}
function refreshParentBadge(){window.EDBCommunityPopup?.read?.();window.EDBCommunityAlerts?.refresh?.();}
function initials(name){return String(name||"Member").trim().split(/\s+/).slice(0,2).map(x=>Array.from(x)[0]||"").join("").toUpperCase();}
function showTab(next){
 if(!admin||writing||!["inbox","people","broadcast"].includes(next))return;if(next===tab&&started&&!$("conversationArea").hidden&&$("peoplePane").hidden===false&&peer)return;if($("message").value.trim()&&next!==tab&&!window.confirm("Discard the unsent draft?"))return;
 tab=next;listPage=1;search="";listSignature="";$("search").value="";$("peopleList").replaceChildren();
 document.querySelectorAll("[data-tab]").forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.tab===tab)));
 $("conversationArea").hidden=tab==="broadcast";$("broadcastArea").hidden=tab!=="broadcast";$("peoplePane").hidden=false;
 if(tab==="broadcast"){threadSeq++;listSeq++;threadLoading=false;readThrough=0;peer=null;$("conversationArea").classList.remove("thread-open");$("chatContent").hidden=true;$("emptyThread").hidden=false;thread=[];sendRef=null;$("message").value="";loadCounts();loadHistory(1);return;}
 $("searchLabel").textContent=tab==="people"?"Find a student or teacher":"Search conversations";
 $("search").placeholder="Name, email, mobile or ID";
 $("conversationArea").classList.remove("thread-open");peer=null;threadSeq++;threadLoading=false;thread=[];sendRef=null;readThrough=0;$("message").value="";$("chatContent").hidden=true;$("emptyThread").hidden=false;
 if(tab==="inbox")loadList(1);
 else {notice("listStatus","Type at least 2 characters to find a recipient.");$("listPager").hidden=true;}
}
function selectPerson(p){
 if(writing)return;if(peer?.id===p.id){$("conversationArea").classList.add("thread-open");return;}if($("message").value.trim()&&peer?.id!==p.id&&!window.confirm("Discard the unsent draft?"))return;peer=p;thread=[];threadSeq++;threadLoading=false;hasOlder=false;readThrough=0;sendRef=null;
 $("conversationArea").classList.add("thread-open");$("emptyThread").hidden=true;$("chatContent").hidden=false;$("backToList").hidden=!admin;
 $("chatTitle").textContent=p.name||"Account";$("chatMeta").textContent=[p.role==="teacher"?"Teacher":p.role==="student"?"Student":"Account",p.email,p.phone].filter(Boolean).join(" · ");
 $("message").value="";$("characterCount").textContent="0 / 4000";$("timeline").replaceChildren();$("older").hidden=true;
 setComposer(p.can_message!==false);
 $("messageLabel").textContent="Message "+(p.name||"recipient");$("privateHint").textContent="Only authorized admins and this recipient can read direct messages.";
 for(const n of $("peopleList").querySelectorAll(".person"))n.setAttribute("aria-current",String(n.dataset.peer===p.id));
 loadThread({forceBottom:true});
}
function renderPeople(people){
 const signature=JSON.stringify(people);if(signature===listSignature)return;listSignature=signature;
 const box=$("peopleList"),fragment=document.createDocumentFragment();
 for(const p of people){
  const b=el("button","person");b.type="button";b.dataset.peer=p.id;b.setAttribute("aria-current",String(peer?.id===p.id));
  const info=el("span","person-info");info.append(el("strong","",p.name||"Account"),el("small","",[p.role==="teacher"?"Teacher":"Student",p.email||p.phone].filter(Boolean).join(" · ")));
  if(p.preview)info.append(el("small","",(p.kind==="inbound"?"": "Admin: ")+p.preview));
  b.append(el("span","avatar",initials(p.name)),info);if(p.unread)b.append(el("span","unread-badge",p.unread>99?"99+":p.unread));
  b.addEventListener("click",()=>selectPerson(p));fragment.append(b);
 }
 box.replaceChildren(fragment);if(!people.length)box.append(el("p","chat-empty",tab==="people"?"No matching recipients.":"No conversations yet. Use New message to start one."));
}
async function loadList(page=listPage,quiet=false){
 if(!admin||tab==="broadcast"||stopped)return;
 const t=tab,request=++listSeq;
 if(tab==="people"&&search.length<2){$("peopleList").replaceChildren();listSignature="";$("listPager").hidden=true;notice("listStatus","Type at least 2 characters to find a recipient.");return;}
 if(!quiet)notice("listStatus","Loading…");
 try{
  const d=await api({view:t==="people"?"people":"inbox",q:search,page:String(page)});if(stopped||request!==listSeq||tab!==t)return;
  listPage=d.page;listLast=Math.max(1,Math.ceil(d.total/d.limit));if(listPage>listLast){loadList(listLast);return;}
  if(t==="inbox")updateBadge(d.unread);notice("listStatus",number(d.total)+(t==="people"?" recipients":" conversations"));$("listPager").hidden=listLast<=1;$("listPage").textContent=listPage+" / "+listLast;$("listPrev").disabled=listPage<=1;$("listNext").disabled=listPage>=listLast;
  renderPeople(d.people||[]);
 }catch(e){if(request!==listSeq||gate(e))return;notice("listStatus",e.message,true);}
}
function setComposer(canSend){
 $("composer").hidden=!canSend;
 $("send").disabled=writing||!canSend||!$("message").value.trim();
 $("message").disabled=writing||!canSend;
}
function renderTimeline(forceBottom=false,prepend=false){
 const box=$("timeline"),oldHeight=box.scrollHeight,oldTop=box.scrollTop,atBottom=oldHeight-oldTop-box.clientHeight<100;
 const f=document.createDocumentFragment();
 if(!thread.length)f.append(el("div","empty",admin?"Start a private conversation.":"Write to Admin with questions about courses, payments or your account."));
 for(const m of thread){
  const article=el("article","bubble"+(m.mine?" mine":"")+(m.kind==="broadcast"?" broadcast":""));
  const header=el("div","bubble-meta");header.append(el("span","",m.kind==="inbound"?(admin?m.sender:"You"):(admin?"Admin · "+m.sender:"Admin · "+m.sender)));
  if(m.kind==="broadcast")header.append(el("span","bubble-tag","Broadcast"));
  const dt=el("time","",time(m.created_at));dt.dateTime=m.created_at;
  article.append(header,el("p","",m.body),dt);
  if(m.mine&&m.kind!=="broadcast"&&m.read_at)article.append(el("span","receipt",admin?"Read by recipient":"Read by Admin"));
  f.append(article);
 }
 box.replaceChildren(f);
 if(prepend)box.scrollTop=box.scrollHeight-oldHeight+oldTop;else if(forceBottom||atBottom)box.scrollTop=box.scrollHeight;else box.scrollTop=oldTop;
}
async function markRead(through,seq){
 if(!through||through<=readThrough||document.hidden||stopped||seq!==threadSeq||!$("chatPane").getClientRects().length)return;
 try{
  const d=await api({},"PUT",{through_id:through,...(admin?{peer:peer.id}:{})});
  if(seq===threadSeq)readThrough=Math.max(readThrough,through);
  updateBadge(d.unread);refreshParentBadge();
 }catch(e){gate(e);}
}
async function loadThread({forceBottom=false,older=false,quiet=false}={}){
 if(stopped||threadLoading||(admin&&(!peer||tab==="broadcast"))||$("chatContent").hidden||!$("chatPane").getClientRects().length)return;
 const seq=threadSeq,which=admin?peer.id:null;
 if(older&&!thread.length)return;
 threadLoading=true;$("threadRefresh").disabled=true;$("older").disabled=true;
 if(!quiet)notice("threadStatus",older?"Loading earlier messages…":"Loading messages…");
 try{
  const d=await api({view:"thread",...(admin?{peer:which}:{}),...(older?{before:String(thread[0].id)}:{})});
  if(stopped||seq!==threadSeq)return;
  if(admin&&d.peer){peer=d.peer;setComposer(peer.can_message!==false);}
  const merged=new Map(thread.map(m=>[m.id,m]));for(const m of d.messages||[])merged.set(m.id,m);
  const next=[...merged.values()].sort((a,b)=>a.id-b.id),changed=JSON.stringify(next)!==JSON.stringify(thread);
  if(!thread.length||older)hasOlder=d.has_older;thread=next;
  $("older").hidden=!hasOlder;
  if(changed||forceBottom||older)renderTimeline(forceBottom,older);
  notice("threadStatus",admin&&peer?.can_message===false?"This account cannot receive new messages.":"");
  updateBadge(d.unread);
  if(!older&&thread.length)markRead(thread.at(-1).id,seq);
 }catch(e){if(seq!==threadSeq||gate(e))return;notice("threadStatus",e.message,true);}
 finally{if(seq===threadSeq){threadLoading=false;$("threadRefresh").disabled=false;$("older").disabled=false;}}
}
async function sendDirect(e){
 e.preventDefault();if(writing||stopped||(admin&&(!peer||peer.can_message===false)))return;
 const body=$("message").value.trim();if(!body)return;
 const kind=admin?"direct":"inbound",id=admin?peer.id:null,key=JSON.stringify([kind,id,body]);
 sendRef=requestRef(sendRef,key);writing=true;setComposer(true);notice("threadStatus","Sending…");
 try{await api({},"POST",{kind,message:body,request_id:sendRef.id,...(admin?{peer:id}:{})});
  sendRef=null;$("message").value="";$("characterCount").textContent="0 / 4000";notice("threadStatus","Message sent.");refreshParentBadge();
  // Invalidate any older poll so the confirmed send is immediately fetched.
  threadSeq++;threadLoading=false;await loadThread({forceBottom:true});if(admin&&tab==="inbox")loadList(1,true);
 }catch(e){if(!gate(e))notice("threadStatus",e.message+" Your draft is kept; retry if needed.",true);}
 finally{writing=false;if(!stopped)setComposer(!admin||peer?.can_message!==false);}
}
function audience(){return document.querySelector('input[name="audience"]:checked')?.value||"students";}
function audienceCount(){return counts?(audience()==="teachers"?counts.teachers:audience()==="everyone"?counts.students+counts.teachers:counts.students):0;}
function updateBroadcast(){const n=audienceCount();$("broadcastSend").disabled=writing||!n||!$("broadcastMessage").value.trim();$("broadcastSend").textContent=n?"Send to "+number(n):"Send broadcast";}
async function loadCounts(){
 try{counts=await api({view:"audience"});$("studentCount").textContent=number(counts.students)+" active verified students";$("teacherCount").textContent=number(counts.teachers)+" active verified teachers";$("everyoneCount").textContent=number(counts.students+counts.teachers)+" students and teachers";updateBroadcast();}
 catch(e){if(!gate(e))notice("broadcastStatus",e.message,true);}
}
async function sendBroadcast(e){
 e.preventDefault();if(writing||!admin||tab!=="broadcast"||!audienceCount())return;
 const body=$("broadcastMessage").value.trim(),group=audience(),count=audienceCount();if(!body||!count)return;
 if(!window.confirm("Send this private broadcast to "+number(count)+" eligible accounts ("+audiences[group]+")? Recipients will be determined at send time."))return;
 broadcastRef=requestRef(broadcastRef,JSON.stringify([group,body]));writing=true;updateBroadcast();$("broadcastMessage").disabled=true;for(const input of document.querySelectorAll('input[name="audience"]'))input.disabled=true;notice("broadcastStatus","Sending broadcast…");
 try{const result=await api({},"POST",{kind:"broadcast",audience:group,message:body,request_id:broadcastRef.id});
  broadcastRef=null;$("broadcastMessage").value="";$("broadcastCount").textContent="0 / 4000";notice("broadcastStatus","Broadcast saved for "+number(result.recipients)+" recipients.");loadHistory(1);loadCounts();
 }catch(e){if(!gate(e))notice("broadcastStatus",e.message+" Your draft is kept; retry if needed.",true);}
 finally{writing=false;$("broadcastMessage").disabled=false;for(const input of document.querySelectorAll('input[name="audience"]'))input.disabled=false;updateBroadcast();}
}
function renderHistory(messages){
 const signature=JSON.stringify(messages);if(signature===historySignature)return;historySignature=signature;
 const box=$("historyList"),f=document.createDocumentFragment();
 for(const m of messages){
  const card=el("article","history-card"),h=el("header");h.append(el("strong","",audiences[m.audience]||"Broadcast"),el("small","",time(m.created_at)));const badges=el("div","metrics");badges.append(el("span","",number(m.recipients)+" recipients"),el("span","",number(m.read_count)+" read"));card.append(h,el("small","sent-by",m.sender_name||"Admin"),el("p","",m.body),badges);f.append(card);
 }
 box.replaceChildren(f);
}
async function loadHistory(page=historyPage,quiet=false){
 if(stopped||!admin||tab!=="broadcast")return;const seq=++historySeq;if(!quiet)notice("historyStatus","Loading…");
 try{const d=await api({view:"broadcasts",page:String(page)});if(stopped||seq!==historySeq||tab!=="broadcast")return;historyPage=d.page;historyLast=Math.max(1,Math.ceil(d.total/d.limit));if(historyPage>historyLast){loadHistory(historyLast);return;}renderHistory(d.messages||[]);notice("historyStatus",d.total?number(d.total)+" broadcasts":"No broadcasts yet.");$("historyPager").hidden=historyLast<=1;$("historyPage").textContent=historyPage+" / "+historyLast;$("historyPrev").disabled=historyPage<=1;$("historyNext").disabled=historyPage>=historyLast;}
 catch(e){if(seq!==historySeq||gate(e))return;notice("historyStatus",e.message,true);}
}
async function poll(){
 if(stopped||document.hidden||writing||!started)return;
 if(admin&&tab==="broadcast"){loadHistory(historyPage,true);try{updateBadge((await api({view:"unread"})).unread);}catch(e){gate(e);}return;}
 if(admin&&tab==="inbox")loadList(listPage,true);
 if(!admin||peer)loadThread({quiet:true});
 else if(admin&&tab==="people")try{updateBadge((await api({view:"unread"})).unread);}catch(e){gate(e);}
}
async function init(){
 if(!token){gate({status:401});return;}
 try{const d=await api({view:"unread"});role=d.role;admin=role==="admin";started=true;
  $("dashboard").href=admin?"/admin.html":role==="teacher"?"/teacher.html":"/student.html";
  $("pageTitle").textContent=admin?"Admin messages":"Messages with Admin";
  $("pageSubtitle").textContent=admin?"Private inbox and announcements":"Send a private question or reply to Admin.";
  $("conversationArea").classList.add(admin?"admin":"member");$("adminTabs").hidden=!admin;$("conversationArea").hidden=false;notice("appStatus","");updateBadge(d.unread);
  if(admin){$("peoplePane").hidden=false;showTab("inbox");}
  else{$("peoplePane").hidden=true;$("emptyThread").hidden=true;$("chatContent").hidden=false;$("chatTitle").textContent="Exam Decode Bangla · Admin";$("chatMeta").textContent="Private conversation";$("messageLabel").textContent="Message Admin";$("privateHint").textContent="Your replies, including to broadcasts, are private to Admin.";setComposer(true);loadThread({forceBottom:true});}
  timer=setInterval(poll,25000);
 }catch(e){if(!gate(e))notice("appStatus",e.message+" Refresh the page to retry.",true);}
}
document.querySelectorAll("[data-tab]").forEach(b=>b.addEventListener("click",()=>showTab(b.dataset.tab)));
$("searchForm").addEventListener("submit",e=>{e.preventDefault();if(writing)return;search=$("search").value.trim();listSignature="";loadList(1);});
$("listRefresh").onclick=()=>loadList(listPage);$("listPrev").onclick=()=>loadList(listPage-1);$("listNext").onclick=()=>loadList(listPage+1);
$("backToList").onclick=()=>{if(!writing){if($("message").value.trim()&&!window.confirm("Discard the unsent draft?"))return;threadSeq++;threadLoading=false;peer=null;thread=[];sendRef=null;readThrough=0;$("message").value="";$("chatContent").hidden=true;$("emptyThread").hidden=false;$("conversationArea").classList.remove("thread-open");loadList(listPage,true);}};
$("threadRefresh").onclick=()=>loadThread({forceBottom:true});$("older").onclick=()=>loadThread({older:true});$("composer").addEventListener("submit",sendDirect);
$("message").addEventListener("input",()=>{$("characterCount").textContent=$("message").value.length+" / 4000";setComposer(!admin||peer?.can_message!==false);});
$("broadcastMessage").addEventListener("input",()=>{$("broadcastCount").textContent=$("broadcastMessage").value.length+" / 4000";updateBroadcast();});
document.querySelectorAll('input[name="audience"]').forEach(n=>n.addEventListener("change",updateBroadcast));
$("broadcastForm").addEventListener("submit",sendBroadcast);$("historyRefresh").onclick=()=>{loadCounts();loadHistory(historyPage);};$("historyPrev").onclick=()=>loadHistory(historyPage-1);$("historyNext").onclick=()=>loadHistory(historyPage+1);
document.addEventListener("visibilitychange",()=>{if(!document.hidden)poll();});
window.addEventListener("edb-session-ended",wipe);
window.addEventListener("pagehide",()=>{clearInterval(timer);timer=null;});
window.addEventListener("pageshow",e=>{if(e.persisted){if(!currentToken())gate({status:401});else if(started&&!stopped){if(!timer)timer=setInterval(poll,25000);poll();}}});
init();
})();
