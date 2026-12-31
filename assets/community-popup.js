/* Shared same-origin community modal. Existing pages remain directly accessible.
   Only allowlisted messaging and community routes can be loaded in the frame. */
(() => {
  "use strict";
  if(window.EDBCommunityPopup)return;
  const origin=location.origin,marker="edbCommunityPopupV1";
  const route=path=>path.replace(/\/+$/,"").replace(/\.html$/i,"")||"/";
  const here=route(location.pathname);
  const embedded=window.parent!==window&&new URLSearchParams(location.search).get("edb_popup")==="1"&&["/course-community","/community-notifications","/messages"].includes(here);
  function target(raw){
    try{
      const u=new URL(raw,origin);
      if(u.origin!==origin||u.username||u.password)return null;
      const path=route(u.pathname);
      if(path==="/community-notifications")return "/community-notifications.html";
      if(path==="/messages")return "/messages.html";
      if(path!=="/course-community")return null;
      const course=u.searchParams.get("course_id");
      return /^[a-f0-9]{1,128}$/i.test(course||"")?"/course-community.html?course_id="+encodeURIComponent(course):null;
    }catch{return null;}
  }
  function navEvent(event){
    if(event.defaultPrevented||event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return null;
    const a=event.target?.closest?.("a[href]");
    if(!a||a.hasAttribute("download")||a.hasAttribute("data-edb-full-page")||a.target==="_blank")return null;
    return a;
  }
  if(embedded){
    document.documentElement.classList.add("edb-community-embedded");
    document.addEventListener("click",event=>{
      const a=navEvent(event);if(!a)return;
      const url=target(a.href);
      if(url){event.preventDefault();window.parent.postMessage({type:"EDB_COMMUNITY_NAVIGATE",url},origin);}
      else if(a.origin===origin){
        // An explicit link to ordinary pages/settings may leave the popup.
        event.preventDefault();window.parent.postMessage({type:"EDB_COMMUNITY_LEAVE",url:a.pathname+a.search+a.hash},origin);
      }
    });
    document.addEventListener("keydown",event=>{
      if(event.key==="Escape"){event.preventDefault();window.parent.postMessage({type:"EDB_COMMUNITY_CLOSE"},origin);}
    });
    window.EDBCommunityPopup=Object.freeze({embedded:true,read(){window.parent.postMessage({type:"EDB_COMMUNITY_READ"},origin);}});
    return;
  }
  if(["/course-community","/community-notifications","/messages"].includes(here))document.documentElement.classList.add("edb-community-direct");
  const token=()=>{try{return sessionStorage.getItem("edb_token");}catch{return null;}};
  let dialog,frame,slot,closeButton,backButton,alertsButton,title,stack=[],returnFocus=null,active=false,ownedHistory=false,closing=false;
  const create=(tag,cls,text)=>{const el=document.createElement(tag);if(cls)el.className=cls;if(text!=null)el.textContent=text;return el;};
  const style=create("style");
  style.textContent=`
    html.edb-community-open,body.edb-community-open{overflow:hidden!important;overscroll-behavior:none}
    #edbCommunityPopup{position:fixed;inset:0;width:min(1050px,calc(100vw - 32px));height:min(830px,calc(100vh - 32px));height:min(830px,calc(100dvh - 32px));max-width:none;max-height:none;margin:auto;padding:0;border:1px solid #c7dfdc;border-radius:18px;background:#f1f8f5;color:#164a49;overflow:hidden;box-shadow:0 22px 90px #07363b65;z-index:2147483600;box-sizing:border-box;font:14px/1.4 system-ui,sans-serif}
    #edbCommunityPopup:not([open]){display:none!important}#edbCommunityPopup[open]{display:flex;flex-direction:column}
    #edbCommunityPopup::backdrop{background:#071e29bb;backdrop-filter:blur(4px)}
    #edbCommunityPopup[data-fallback="true"]{outline:9999px solid #071e29bb}
    #edbCommunityPopup .edb-cp-head{display:flex;align-items:center;gap:8px;flex:none;padding:10px 14px;background:#073d42;color:#fff;border-bottom:1px solid #1c6062;min-width:0}
    #edbCommunityPopup .edb-cp-logo{width:34px;height:34px;border-radius:50%;object-fit:contain;flex:none;margin:0}
    #edbCommunityPopup .edb-cp-title{color:white!important;flex:1;min-width:0;font:750 16px/1.25 system-ui,sans-serif;margin:0;overflow-wrap:anywhere}
    #edbCommunityPopup .edb-cp-button{border:1px solid #83b4b49c!important;border-radius:8px;min-height:42px;flex:none;padding:8px 11px;background:#1b5c60!important;color:#fff!important;font:700 13px/1.15 system-ui,sans-serif;cursor:pointer;white-space:nowrap}
    #edbCommunityPopup .edb-cp-close{font-size:23px;line-height:1;min-width:42px}
    #edbCommunityPopup .edb-cp-button[hidden]{display:none!important}#edbCommunityPopup .edb-cp-button:focus-visible{outline:2px solid #b0fff2;outline-offset:2px}
    #edbCommunityPopup .edb-cp-slot{flex:1;min-height:0;min-width:0;overflow:hidden;position:relative;background:#eef6f2}
    #edbCommunityPopup iframe{display:block;width:100%!important;height:100%!important;max-width:none!important;border:0!important;margin:0!important;background:#eef6f2;border-radius:0!important}
    @media(max-width:760px){#edbCommunityPopup{width:100%;height:100vh;height:var(--edb-cp-vh,100dvh);margin:0;border:0;border-radius:0;top:var(--edb-cp-top,0px);bottom:auto}
      #edbCommunityPopup .edb-cp-head{padding:max(8px,env(safe-area-inset-top)) max(9px,env(safe-area-inset-right)) 8px max(9px,env(safe-area-inset-left));gap:6px}
      #edbCommunityPopup .edb-cp-logo{width:28px;height:28px}#edbCommunityPopup .edb-cp-title{font-size:14px}
      #edbCommunityPopup .edb-cp-button{font-size:12px;padding:8px;min-width:40px}#edbCommunityPopup .edb-cp-close{font-size:22px}}
    @media(max-width:370px){#edbCommunityPopup .edb-cp-logo{display:none}}
  `;
  style.textContent+=`
    .edb-community-entry{position:fixed;right:max(14px,env(safe-area-inset-right));bottom:max(14px,env(safe-area-inset-bottom));z-index:105;display:inline-flex;align-items:center;gap:7px;background:#075b5d;color:#fff!important;padding:12px 16px;border:1px solid #c7eee4;border-radius:24px;box-shadow:0 3px 16px #123b3b40;font:700 13px/1.2 system-ui,sans-serif;text-decoration:none!important}
    .edb-community-entry:focus-visible{outline:3px solid #78dacc;outline-offset:2px}
    @media print{.edb-community-entry{display:none!important}}
    html.edb-community-open .edb-community-entry{visibility:hidden}
  `;
  document.head.append(style);
  function viewport(){
    if(!dialog)return;
    const h=window.visualViewport?.height||window.innerHeight;
    if(h>0)dialog.style.setProperty("--edb-cp-vh",Math.round(h)+"px");
    dialog.style.setProperty("--edb-cp-top",Math.max(0,Math.round(window.visualViewport?.offsetTop||0))+"px");
  }
  function button(text,label,fn,cls=""){
    const b=create("button","edb-cp-button "+cls,text);b.type="button";b.setAttribute("aria-label",label);b.addEventListener("click",fn);return b;
  }
  function build(){
    if(dialog)return;
    dialog=create("dialog");dialog.id="edbCommunityPopup";dialog.setAttribute("aria-labelledby","edbCpTitle");dialog.setAttribute("aria-modal","true");
    const head=create("div","edb-cp-head");
    backButton=button("←","Back within community",()=>{if(stack.length>1){stack.pop();render();}});
    const logo=create("img","edb-cp-logo");logo.src="/assets/exam-decode-logo.webp";logo.alt="";
    title=create("h2","edb-cp-title","Community");title.id="edbCpTitle";
    alertsButton=button("Alerts","Community alerts",()=>switchTo("/community-notifications.html"));
    closeButton=button("×","Close community",()=>close(),"edb-cp-close");
    head.append(backButton,logo,title,alertsButton,closeButton);
    slot=create("div","edb-cp-slot");
    dialog.append(head,slot);document.body.append(dialog);
    dialog.addEventListener("cancel",e=>{e.preventDefault();close();});
    dialog.addEventListener("close",()=>{if(active&&!dialog.hasAttribute("open"))close();});
    dialog.addEventListener("click",e=>{if(e.target===dialog)close();});
    viewport();
  }
  function render(){
    if(!active||!stack.length)return;
    const url=stack.at(-1),chat=url.startsWith("/course-community"),messages=url.startsWith("/messages");
    title.textContent=chat?"Course community":messages?"Messages":"Community alerts";
    alertsButton.hidden=!chat&&!messages;backButton.hidden=stack.length<=1;
    // Replace the entire frame to stop polling and avoid nested frame history.
    const next=create("iframe");next.title=chat?"Course community discussion":messages?"Private messages":"Community alerts";next.referrerPolicy="same-origin";
    const u=new URL(url,origin);u.searchParams.set("edb_popup","1");next.src=u.href;
    frame=next;
    next.addEventListener("load",()=>{
      if(!active||frame!==next)return;
      try{const loaded=route(next.contentWindow.location.pathname);
        if(loaded==="/login"||loaded==="/register"){close(false);location.replace("/login.html?reason=required");}
      }catch{}
    });
    slot.replaceChildren(next);
  }
  function switchTo(raw){
    const url=target(raw);if(!url)return false;
    if(!active)return open(url);
    if(stack.at(-1)!==url){stack.push(url);render();}
    return true;
  }
  function open(raw){
    const url=target(raw);if(!url||!token()||!document.body)return false;
    if(active)return switchTo(url);
    build();active=true;closing=false;stack=[url];returnFocus=document.activeElement;
    try{dialog.showModal();}catch{dialog.dataset.fallback="true";dialog.setAttribute("open","");}
    document.documentElement.classList.add("edb-community-open");document.body.classList.add("edb-community-open");
    try{
      history.pushState({...((history.state&&typeof history.state==="object")?history.state:{}),[marker]:true},"",location.href);
      ownedHistory=true;
    }catch{ownedHistory=false;}
    render();viewport();try{closeButton.focus({preventScroll:true});}catch{}
    return true;
  }
  function close(consumeHistory=true){
    if(!active||closing)return;
    closing=true;active=false;stack=[];frame=null;slot.replaceChildren();
    try{if(typeof dialog.close==="function"&&dialog.dataset.fallback!=="true")dialog.close();else dialog.removeAttribute("open");}catch{dialog.removeAttribute("open");}
    document.documentElement.classList.remove("edb-community-open");document.body.classList.remove("edb-community-open");
    const restore=ownedHistory;ownedHistory=false;closing=false;
    if(consumeHistory&&restore&&history.state?.[marker]){try{history.back();}catch{}}
    try{returnFocus?.focus({preventScroll:true});}catch{}returnFocus=null;
    window.EDBCommunityAlerts?.refresh();
  }
  document.addEventListener("click",event=>{
    const a=navEvent(event);if(!a)return;
    const url=target(a.href);if(url&&open(url))event.preventDefault();
  });
  window.addEventListener("message",event=>{
    if(!active||event.origin!==origin||event.source!==frame?.contentWindow)return;
    const msg=event.data;
    if(msg?.type==="EDB_COMMUNITY_NAVIGATE")switchTo(msg.url);
    else if(msg?.type==="EDB_COMMUNITY_CLOSE")close();
    else if(msg?.type==="EDB_COMMUNITY_READ")window.EDBCommunityAlerts?.refresh();
    else if(msg?.type==="EDB_COMMUNITY_LEAVE"){
      // Only known ordinary pages from the community UI, no arbitrary target.
      try{const u=new URL(msg.url,origin);if(u.origin===origin&&["/","/index","/student","/admin","/teacher","/admin-courses","/course-player","/notifications","/login","/community-notifications"].includes(route(u.pathname))){
        close(false);location.assign(u.pathname+u.search+u.hash);
      }}catch{}
    }
  });
  window.addEventListener("popstate",()=>{if(active)close(false);});
  window.addEventListener("pageshow",()=>{if(!active&&history.state?.[marker]){try{const state={...history.state};delete state[marker];history.replaceState(state,"",location.href);}catch{}}});
  window.addEventListener("pagehide",()=>close(false));
  window.addEventListener("edb-session-ended",()=>close(false));
  document.addEventListener("keydown",event=>{if(active&&event.key==="Escape"){event.preventDefault();close();}});
  window.addEventListener("resize",viewport,{passive:true});window.visualViewport?.addEventListener("resize",viewport,{passive:true});
  navigator.serviceWorker?.addEventListener("message",event=>{
    if(event.data?.type!=="EDB_OPEN_COMMUNITY")return;
    const opened=open(event.data.url);
    try{event.ports?.[0]?.postMessage({opened});}catch{}
  });
  // On signed-in pages without the workspace bell, offer a small direct entry.
  function addEntry(){
    if(!token()||["/login","/register","/course-community","/community-notifications","/messages"].includes(here)||document.querySelector("[data-edb-community-bell]"))return;
    const a=create("a","edb-community-entry","Community");a.href="/community-notifications.html";a.setAttribute("data-edb-community-bell","");a.setAttribute("aria-label","Open community and messages");document.body.append(a);
    const badge=create("span");badge.setAttribute("data-edb-unread","");badge.hidden=true;a.append(badge);
    if(!document.querySelector('script[src*="/assets/community-alerts.js"]')){const script=create("script");script.src="/assets/community-alerts.js";document.head.append(script);}
  }
  if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",addEntry,{once:true});else addEntry();
  window.EDBCommunityPopup=Object.freeze({open,close,target,embedded:false});
})();
