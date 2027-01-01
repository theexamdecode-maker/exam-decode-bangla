/* Private unread counts. Never place messages in persistent browser storage. */
(() => {
  "use strict";
  if(window.EDBCommunityAlerts)return;
  let busy=false,timer;
  const links=()=>document.querySelectorAll("[data-edb-community-bell],[data-edb-message-bell]");
  const token=()=>sessionStorage.getItem("edb_token");
  function render(communityCount,privateCount=0){
    for(const a of links()){
      const direct=a.hasAttribute("data-edb-message-bell"),count=direct?privateCount:communityCount+privateCount;
      const badge=a.querySelector("[data-edb-unread]");
      if(badge){badge.textContent=count>99?"99+":String(count);badge.hidden=!count;}
      a.setAttribute("aria-label",(direct?"Messages":"Community and message alerts")+(count?", "+count+" unread":""));
    }
  }
  async function refresh(){
    if(busy||document.hidden||!links().length||!token()){if(!token())render(0);return;}
    busy=true;const t=token();
    try{
      const r=await fetch("/api/community-notifications",{cache:"no-store",headers:{Authorization:"Bearer "+t}});
      if(r.status===401||r.status===403){render(0);return;}
      if(!r.ok)return;
      const d=await r.json();if(d.success&&token()===t){render(Math.max(0,Number(d.unread)||0),Math.max(0,Number(d.private_unread)||0));}
    }catch{}finally{busy=false;}
  }
  const style=document.createElement("style");
  style.textContent="[data-edb-community-bell],[data-edb-message-bell]{position:relative;text-decoration:none!important}[data-edb-unread]{display:inline-flex!important;align-items:center;justify-content:center;min-width:20px;height:20px;border-radius:20px;background:#dc2626;color:#fff!important;font-size:11px!important;font-weight:750;padding:0 5px;margin-left:4px;line-height:1;vertical-align:middle;flex:none}[data-edb-unread][hidden]{display:none!important}";
  document.head.append(style);
  window.EDBCommunityAlerts=Object.freeze({refresh});
  const startTimer=()=>{if(!timer)timer=setInterval(refresh,60000);};
  refresh();startTimer();
  document.addEventListener("visibilitychange",()=>{if(!document.hidden)refresh()});
  window.addEventListener("pageshow",()=>{refresh();startTimer();});
  window.addEventListener("pagehide",()=>{clearInterval(timer);timer=null;});
})();
