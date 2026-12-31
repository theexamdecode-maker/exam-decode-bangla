/* Exam Decode Bangla: visible student-specific deterrence, not screenshot DRM.
   No personal contact details, credentials, or external services in watermarks. */
(() => {
  "use strict";
  let cachedToken=null,cachedIdentity=null,identityPromise=null;
  function cleanId(value){
    const id=String(value??"").trim();
    if(!/^[A-Za-z0-9_-]{1,128}$/.test(id))throw Error("Student identity unavailable. Please sign in again.");
    return id;
  }
  function getIdentity(token){
    if(!token)return Promise.reject(Error("Sign in to view protected course content."));
    if(cachedToken===token&&cachedIdentity)return Promise.resolve(cachedIdentity);
    if(cachedToken===token&&identityPromise)return identityPromise;
    cachedToken=token;cachedIdentity=null;
    const requestToken=token;
    const pending=(async()=>{
      const r=await fetch("/api/me",{headers:{Authorization:"Bearer "+requestToken},cache:"no-store",credentials:"same-origin"});
      const data=await r.json().catch(()=>null);
      if(!r.ok||!data?.success||!data.user?.id)throw Error("Could not verify your student identity. Refresh or sign in again.");
      // An account ID is enough to attribute a preview. Never display email,
      // mobile number, token, or other account details from /api/me.
      const identity=Object.freeze({id:cleanId(data.user.id)});
      if(cachedToken===requestToken)cachedIdentity=identity;
      return identity;
    })();
    identityPromise=pending;
    pending.then(()=>{if(identityPromise===pending)identityPromise=null;},()=>{if(identityPromise===pending)identityPromise=null;});
    return pending;
  }
  const stampFormat=new Intl.DateTimeFormat("en-IN",{timeZone:"Asia/Kolkata",day:"2-digit",month:"short",year:"numeric",hour:"2-digit",minute:"2-digit",hour12:false});
  // Deliberately keep the mark in the inner band of the frame. This reduces
  // the chance that an embedded player's letterbox puts it entirely off video.
  const positions=[[.23,.46],[.73,.52],[.48,.34],[.31,.60],[.68,.38],[.5,.55]];
  function mount(host,identity,kind="video"){
    if(!host||!identity)throw Error("Watermark identity unavailable.");
    const id=cleanId(identity.id);
    const overlay=document.createElement("div");overlay.className="edb-protected-watermark "+(kind==="document"?"edb-watermark-document":"edb-watermark-video");
    overlay.setAttribute("aria-hidden","true");
    const label=document.createElement("div");label.className="edb-watermark-label";
    const identifier=document.createElement("span");identifier.className="edb-watermark-id";identifier.textContent="Student ID: "+id;
    const timestamp=document.createElement("span");timestamp.className="edb-watermark-time";
    label.append(identifier,timestamp);overlay.append(label);host.append(overlay);
    let index=0,stopped=false,observer=null,timer=null;
    function position(){
      if(stopped)return;
      timestamp.textContent="Exam Decode Bangla · "+stampFormat.format(new Date())+" IST";
      const w=host.clientWidth,h=host.clientHeight;
      if(!w||!h)return;
      const lw=label.offsetWidth,lh=label.offsetHeight,gap=8;
      const [px,py]=positions[index%positions.length];
      const x=Math.max(gap,Math.min(w-lw-gap,w*px-lw/2));
      const y=Math.max(gap,Math.min(h-lh-gap,h*py-lh/2));
      label.style.left=Math.round(x)+"px";label.style.top=Math.round(y)+"px";
    }
    position();
    if(typeof ResizeObserver!=="undefined"){observer=new ResizeObserver(position);observer.observe(host);}
    window.addEventListener("resize",position,{passive:true});
    timer=setInterval(()=>{if(!document.hidden){index=(index+1)%positions.length;position();}},18000);
    function dispose(){
      if(stopped)return;stopped=true;clearInterval(timer);observer?.disconnect();
      window.removeEventListener("resize",position);overlay.remove();
    }
    return dispose;
  }
  window.EDBContentProtection=Object.freeze({getIdentity,mount});
})();
