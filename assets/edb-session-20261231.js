/* Exam Decode Bangla — shared session lifecycle. All authority remains server-side. */
(() => {
  "use strict";
  if(window.EDBSession)return;
  const KEY="edb_token";
  const path=location.pathname.replace(/\/+$/,"").replace(/\.html$/i,"")||"/";
  const isAuth=path==="/login"||path==="/register";
  const isProtected=/^\/(?:admin(?:-[a-z0-9-]+)?|developer|student|teacher|course-player|course-community|community-notifications|messages|payment|payments|student-invoice)$/.test(path);
  const optionalPrivate=["/mock-test","/current-affairs-quiz","/notifications"].includes(path);
  function token(){try{return sessionStorage.getItem(KEY)||"";}catch{return "";}}
  const originalToken=token();
  const guard=isProtected||(optionalPrivate&&!!originalToken);
  let generation=0, pending=null, signingOut=false, gate=null, initialCheck=false, hiddenAt=0;
  function dashboard(role){return role==="admin"||role==="super_admin"?"/admin.html":role==="teacher"?"/teacher.html":"/student.html";}
  function setToken(value){if(typeof value!=="string"||!value)throw Error("Invalid login response.");sessionStorage.setItem(KEY,value);}
  function clear(expected){try{if(expected===undefined||token()===expected)sessionStorage.removeItem(KEY);}catch{}}
  const style=document.createElement("style");
  style.textContent='html.edb-session-locked body{visibility:hidden!important;pointer-events:none!important}html.edb-session-locked #edbSessionGate{visibility:visible!important;pointer-events:auto!important;position:fixed;inset:0;z-index:2147483647;background:#eef7f3;display:grid;place-content:center;gap:12px;padding:24px;text-align:center;color:#124b46;font:600 15px/1.5 system-ui,sans-serif}#edbSessionGate button,#edbSessionGate a{font:650 14px system-ui,sans-serif;border:1px solid #087d74;background:#087d74;color:white;padding:12px 16px;border-radius:9px;text-decoration:none;cursor:pointer;margin:4px}';
  document.head.append(style);
  function lock(){document.documentElement.classList.add("edb-session-locked");}
  function unlock(){document.documentElement.classList.remove("edb-session-locked");gate?.remove();gate=null;}
  function gateMessage(text,retry=false){
    lock();
    function render(){
      if(!document.body||!document.documentElement.classList.contains("edb-session-locked"))return;
      if(!gate){gate=document.createElement("div");gate.id="edbSessionGate";gate.setAttribute("role","status");document.body.append(gate);}
      gate.replaceChildren();
      const label=document.createElement("p");label.textContent=text;gate.append(label);
      if(retry){
        const btn=document.createElement("button");btn.type="button";btn.textContent="Retry connection";btn.onclick=()=>guardPage();gate.append(btn);
        const home=document.createElement("a");home.href="/";home.textContent="Website home";gate.append(home);
      }
    }
    if(document.body)render();else document.addEventListener("DOMContentLoaded",render,{once:true});
  }
  function signInRequired(expected,reason="required"){
    if(expected&&token()!==expected)return;
    clear(expected);
    lock();
    location.replace("/login.html?reason="+reason);
  }
  async function fetchUser(expected=token()){
    if(!expected)throw Object.assign(Error("Please sign in again."),{status:401});
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),12000);
    try{
      const r=await fetch("/api/me",{headers:{Authorization:"Bearer "+expected},cache:"no-store",credentials:"same-origin",signal:controller.signal});
      const d=await r.json().catch(()=>null);
      if(!r.ok||!d?.success||!d.user)throw Object.assign(Error(d?.error||"Unable to verify your session."),{status:r.status});
      return d.user;
    }finally{clearTimeout(timer);}
  }
  // Deduplicate /api/me calls while a page is checking its session.
  function getUser(expected=token()){
    if(pending?.token===expected)return pending.promise;
    const promise=fetchUser(expected);const item={token:expected,promise};pending=item;
    promise.then(()=>{if(pending===item)pending=null;},()=>{if(pending===item)pending=null;});
    return promise;
  }
  async function guardPage(){
    if(!guard||signingOut)return;
    const seq=++generation,active=token();
    if(!active){signInRequired(undefined,"required");return;}
    if(originalToken&&active!==originalToken){lock();location.reload();return;}
    gateMessage("Checking your session…");
    try{
      await getUser(active);
      if(seq!==generation||signingOut)return;
      if(token()!==active){guardPage();return;}
      unlock();
    }catch(error){
      if(seq!==generation||signingOut)return;
      if(token()!==active){guardPage();return;}
      if(error.status===401||error.status===403){signInRequired(active,"expired");return;}
      gateMessage("Could not verify your session. Check your internet connection.",true);
    }
  }
  function isLoginMode(){
    const mode=new URLSearchParams(location.search).get("mode");
    return path==="/login"&&mode!=="signup"&&mode!=="verify"&&location.hash!=="#signup"&&location.hash!=="#verify";
  }
  async function authPage(){
    if(!isAuth||!isLoginMode()||signingOut)return;
    const active=token();
    if(!active){unlock();return;}
    const seq=++generation;
    try{
      const user=await getUser(active);
      if(seq===generation&&token()===active&&isLoginMode())location.replace(dashboard(user.role));
    }catch(error){
      if(seq!==generation||token()!==active)return;
      if(error.status===401||error.status===403)clear(active);
      // A connectivity problem should not trap the visitor on a loading screen.
      unlock();
    }
  }
  async function signOut(){
    if(signingOut)return;
    signingOut=true;++generation;
    const active=token();clear(active);lock();
    // Stop private previews and any in-flight page restore before navigating.
    try{window.dispatchEvent(new Event("edb-session-ended"));}catch{}
    gateMessage("Signing out…");
    if(active){
      try{
        await Promise.race([
          fetch("/api/logout",{method:"POST",headers:{Authorization:"Bearer "+active},credentials:"same-origin",cache:"no-store",keepalive:true}).catch(()=>null),
          new Promise(resolve=>setTimeout(resolve,1500))
        ]);
      }catch{}
    }
    // Home is public. Existing protected history entries must pass guardPage.
    location.replace("/");
  }
  window.EDBSession=Object.freeze({token,dashboard,setToken,signOut,getUser,signInRequired});
  if(guard){
    lock();
    if(!originalToken)signInRequired(undefined,"required");
    else{initialCheck=true;guardPage();}
    window.addEventListener("pagehide",()=>{++generation;pending=null;lock();});
    window.addEventListener("pageshow",event=>{
      // 'persisted' catches bfcache restores; normal navigations were checked above.
      if(event.persisted){signingOut=false;pending=null;guardPage();}
      else if(!initialCheck)guardPage();
      initialCheck=false;
    });
    // A mobile PWA can be resumed without performing any navigation.
    document.addEventListener("visibilitychange",()=>{
      if(document.visibilityState==="hidden"){hiddenAt=Date.now();return;}
      if(document.visibilityState==="visible"){
        const elapsed=hiddenAt?Date.now()-hiddenAt:0;hiddenAt=0;
        if(elapsed>15000||token()!==originalToken||document.documentElement.classList.contains("edb-session-locked"))guardPage();
      }
    });
  }else if(isAuth){
    authPage();
    window.addEventListener("pageshow",event=>{if(event.persisted)authPage();});
  }
})();
