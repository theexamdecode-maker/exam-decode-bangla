/* Exam Decode Bangla — two-guard login animation.
 * Presentation only. This module never reads credentials or calls the API.
 * The caller supplies the actual verified server outcome.
 */
(() => {
"use strict";
if(window.EDBLoginGate)return;
let active=null,root=null;
const markup=`
<section class="edb-modal">
  <header class="edb-header">
    <div class="edb-brandmark"><img src="/assets/exam-decode-logo.webp" alt="" width="43" height="43"></div>
    <div class="edb-brand"><strong id="edbGateTitle">Exam Decode Bangla</strong><div class="edb-subtitle">Secure sign in</div></div>
    <span class="edb-top-lock">Secure access</span>
  </header>
  <div class="edb-scene">
    <div class="edb-stage-labels"><span>OUTSIDE</span><span>SECURITY GATE</span><span>INSIDE CAMPUS</span></div>
    <canvas width="1600" height="800" role="img" aria-label="An aspirant meets the outside guard, and the inside guard takes the request to the authority. If approved, both guards greet the aspirant and open the gate.">Secure login illustration</canvas>
    <div class="edb-scene-caption" aria-hidden="true"><span><b class="edb-dot"></b><span id="edbSceneState" style="background:none;border:0;padding:0">Awaiting request</span></span><span>Restricted entrance</span></div>
  </div>
  <div class="edb-message" role="status" aria-live="polite">
    <div class="edb-symbol" aria-hidden="true">↗</div><div><strong id="edbGateStatus">Requesting permission</strong><p id="edbGateDetail">The aspirant approaches the outside guard.</p></div>
  </div>
  <div class="edb-progress" aria-label="Login progress">
    <span class="edb-step"><b aria-hidden="true">1</b>Request</span>
    <span class="edb-step"><b aria-hidden="true">2</b>Verification</span>
    <span class="edb-step"><b aria-hidden="true">3</b>Decision</span>
    <span class="edb-step"><b aria-hidden="true">4</b>Entry</span>
  </div>
  <div class="edb-actions"><button type="button" id="edbGateAction">Skip animation</button></div>
</section>`;
function mount(){
  if(root)return root;
  root=document.createElement("dialog");root.id="edbLoginGate";
  root.setAttribute("aria-modal","true");root.setAttribute("aria-labelledby","edbGateTitle");
  root.innerHTML=markup;
  document.body.append(root);
  return root;
}
function makeScene(root){
    const canvas=root.querySelector("canvas"),ctx=canvas.getContext("2d");
    if(!ctx)throw Error("Canvas unavailable");
    const steps=[...root.querySelectorAll(".edb-step")],message=root.querySelector(".edb-message"),sym=root.querySelector(".edb-symbol"),status=root.querySelector("#edbGateStatus"),detail=root.querySelector("#edbGateDetail"),sceneState=root.querySelector("#edbSceneState"),sceneCaption=root.querySelector(".edb-scene-caption");
    const W=800,H=400;ctx.setTransform(2,0,0,2,0,0);
    const reduced=matchMedia("(prefers-reduced-motion: reduce)").matches;
    const clamp=(v,a=0,b=1)=>Math.min(b,Math.max(a,v)),mix=(a,b,t)=>a+(b-a)*clamp(t),ease=t=>{t=clamp(t);return t*t*(3-2*t);};
    let outcome=null,started=false,last=-1;
    function rect(x,y,w,h,r,fill,stroke,sw=1){ctx.beginPath();const rr=Math.min(r,w/2,h/2);if(typeof ctx.roundRect==="function")ctx.roundRect(x,y,w,h,rr);else{ctx.moveTo(x+rr,y);ctx.lineTo(x+w-rr,y);ctx.quadraticCurveTo(x+w,y,x+w,y+rr);ctx.lineTo(x+w,y+h-rr);ctx.quadraticCurveTo(x+w,y+h,x+w-rr,y+h);ctx.lineTo(x+rr,y+h);ctx.quadraticCurveTo(x,y+h,x,y+h-rr);ctx.lineTo(x,y+rr);ctx.quadraticCurveTo(x,y,x+rr,y);ctx.closePath();}if(fill){ctx.fillStyle=fill;ctx.fill()}if(stroke){ctx.strokeStyle=stroke;ctx.lineWidth=sw;ctx.stroke()}}
    function poly(p,fill,stroke,sw=1){ctx.beginPath();ctx.moveTo(p[0][0],p[0][1]);p.slice(1).forEach(q=>ctx.lineTo(q[0],q[1]));ctx.closePath();if(fill){ctx.fillStyle=fill;ctx.fill()}if(stroke){ctx.strokeStyle=stroke;ctx.lineWidth=sw;ctx.stroke()}}
    function line(x1,y1,x2,y2,color,w=2){ctx.beginPath();ctx.moveTo(x1,y1);ctx.lineTo(x2,y2);ctx.lineCap="round";ctx.strokeStyle=color;ctx.lineWidth=w;ctx.stroke()}
    function ellipse(x,y,rx,ry,color){ctx.beginPath();ctx.ellipse(x,y,rx,ry,0,0,Math.PI*2);ctx.fillStyle=color;ctx.fill()}
    function text(s,x,y,size=13,color="#295b54",weight=600,align="center"){ctx.font=weight+" "+size+"px system-ui,sans-serif";ctx.textAlign=align;ctx.textBaseline="middle";ctx.fillStyle=color;ctx.fillText(s,x,y)}
    function shadow(x,y,s=1){ellipse(x,y,29*s,7*s,"#1e514329")}
    function palm(x,y,s){
      ctx.save();ctx.translate(x,y);ctx.scale(s,s);
      ctx.beginPath();ctx.moveTo(0,0);ctx.quadraticCurveTo(13,-46,7,-89);ctx.strokeStyle="#9a8060";ctx.lineWidth=8;ctx.lineCap="round";ctx.stroke();
      const leaves=[[-50,-95,-39,-120,-8,-96],[-34,-127,-10,-139,9,-98],[9,-101,45,-134,64,-104],[8,-100,53,-103,59,-72],[6,-94,32,-74,25,-53]];
      leaves.forEach((a,i)=>{ctx.beginPath();ctx.moveTo(7,-93);ctx.quadraticCurveTo(a[0],a[1],a[2],a[3]);ctx.quadraticCurveTo(a[2]*.65,a[3]+24,a[4],a[5]);ctx.quadraticCurveTo(13,-86,7,-93);ctx.fillStyle=i%2?"#338e78":"#24765f";ctx.fill()});
      ellipse(7,-92,7,5,"#5d7650");ctx.restore()
    }
    function shrub(x,y,s){ellipse(x,y+7,29*s,7*s,"#477a5e27");ellipse(x-15*s,y,14*s,12*s,"#579c78");ellipse(x,y-4*s,20*s,17*s,"#77b395");ellipse(x+17*s,y+1*s,13*s,11*s,"#3e9278")}
    function cloud(x,y,s){ellipse(x,y,40*s,12*s,"#f7fffdbb");ellipse(x-15*s,y-10*s,18*s,15*s,"#f7fffdbb");ellipse(x+10*s,y-13*s,23*s,18*s,"#f7fffdbb")}
    function gradient(x1,y1,x2,y2,stops){let g=ctx.createLinearGradient(x1,y1,x2,y2);stops.forEach(([p,c])=>g.addColorStop(p,c));return g}
    function fenceSegment(x1,y1,x2,y2,h1,h2){
      const length=Math.hypot(x2-x1,y2-y1),n=Math.max(2,Math.round(length/12));
      // Continuous masonry foundation with iron railings; perspective-height interpolation.
      poly([[x1,y1-13],[x2,y2-13],[x2,y2+4],[x1,y1+4]],"#9fb8a4","#8ca997",1);
      poly([[x1-3,y1-15],[x2-3,y2-15],[x2+4,y2-10],[x1+4,y1-10]],"#d3e2cc");
      for(let i=0;i<=n;i++){const u=i/n,x=mix(x1,x2,u),y=mix(y1,y2,u),h=mix(h1,h2,u);
        line(x,y-13,x,y-h,"#365f55",2.5);
        poly([[x,y-h-5],[x-3,y-h+2],[x+3,y-h+2]],"#315c53");
      }
      line(x1,y1-h1+7,x2,y2-h2+7,"#426c5e",3);
      line(x1,y1-25,x2,y2-25,"#426c5e",3);
      for(let i=0;i<=Math.max(1,Math.round(length/70));i++){
        const u=i/Math.max(1,Math.round(length/70)),x=mix(x1,x2,u),y=mix(y1,y2,u),h=mix(h1,h2,u);
        rect(x-5,y-h-2,10,h+4,2,gradient(x-5,y-h,x+5,y,[[0,"#e3ead9"],[1,"#90ac98"]]),"#7ea091",1);
        rect(x-7,y-h-6,14,6,2,"#3e7569");
      }
    }
    function foregroundFence(){
      // Gate's near pillar connects all the way to the lower edge; no side gap.
      fenceSegment(359,343,328,400,80,86);
      // The rest of the perimeter continues beyond the lower edge of the camera.
      poly([[328,400],[800,386],[800,400]],"#a0b9a3");
    }
    function background(){
      // A coastal campus in soft morning light: layered hills, sea and landscaped courtyard.
      ctx.fillStyle=gradient(0,0,0,200,[[0,"#a0d5cf"],[.55,"#d9eee0"],[1,"#fff0c8"]]);ctx.fillRect(0,0,W,H);
      let sun=ctx.createRadialGradient(662,74,2,662,74,105);sun.addColorStop(0,"#fff6c4dd");sun.addColorStop(.35,"#fff0b678");sun.addColorStop(1,"#fff4c100");ctx.fillStyle=sun;ctx.fillRect(550,0,250,190);
      ellipse(662,74,33,33,"#fff5cf");cloud(132,67,.9);cloud(460,53,.63);cloud(722,92,.58);
      ctx.beginPath();ctx.moveTo(0,144);ctx.bezierCurveTo(71,108,94,118,143,144);ctx.bezierCurveTo(190,113,274,113,336,145);ctx.lineTo(336,171);ctx.lineTo(0,171);ctx.closePath();ctx.fillStyle="#88bdb0";ctx.fill();
      ctx.fillStyle=gradient(0,133,0,197,[[0,"#86c6c2"],[1,"#c5e4d6"]]);ctx.fillRect(0,146,W,63);
      for(let i=0;i<12;i++){const x=14+i*76,y=155+(i%3)*11;line(x,y,x+33+(i%4)*9,y,"#e6f8e6a6",1.8)}
      // Ground plane and the pale stone pathway, with perspective seams.
      ctx.fillStyle=gradient(0,175,0,H,[[0,"#b1cdb0"],[.6,"#cfdfc7"],[1,"#93b39b"]]);ctx.fillRect(0,185,W,H-185);
      poly([[0,210],[800,181],[800,334],[0,382]],"#96b7a1");
      poly([[0,238],[800,211],[800,327],[0,364]],"#f1e4cf");
      poly([[0,252],[800,225],[800,310],[0,345]],gradient(0,223,0,356,[[0,"#e6d6b7"],[.5,"#f8ecd8"],[1,"#e6d6b7"]]));
      line(0,237,800,210,"#809f89",3);line(0,364,800,327,"#819b86",4);
      line(0,347,800,311,"#c7b598",2);
      for(let x=-40;x<810;x+=64){line(x,254-x*.033,x+28,347-x*.045,"#b8ab932c",1.2)}
      for(let i=0;i<8;i++){const x=i*113-5;line(x,289-x*.034,x+36,289-x*.034,"#fff5dfb5",3)}
      // Continuous perimeter behind the entrance: the only visitor entrance is the gate.
      fenceSegment(428,230,491,139,61,52);
      fenceSegment(491,139,764,133,52,50);
      fenceSegment(764,133,797,190,50,61);fenceSegment(797,190,815,374,61,72);
      // Garden planting at either end of campus.
      palm(48,198,.93);palm(760,187,.88);
      shrub(88,203,.8);shrub(155,208,.55);shrub(492,200,.85);shrub(718,203,.68);
      for(let i=0;i<15;i++){const x=20+i*55,y=377+(i%3)*6;line(x,y,x-4,y-6,"#6ea189",1.3);line(x,y,x+4,y-7,"#729c7c",1.3)}
      for(const [x,y] of [[104,214],[165,216],[508,209],[731,207]]){rect(x-13,y-6,26,7,3,"#b3c8af");ellipse(x-7,y-8,5,5,"#447f67");ellipse(x,y-10,7,6,"#37755e");ellipse(x+7,y-8,5,5,"#559c78");ellipse(x+2,y-14,2,2,"#f0c56e")}
    }
    function office(decision,t){
      shadow(650,242,2.9);
      // Modern reception pavilion, layered roof, glass windows and a brass sign.
      poly([[543,108],[718,108],[746,88],[573,88]],"#3a7772");
      poly([[538,107],[718,107],[746,88],[740,83],[566,83]],"#638d7c");
      poly([[718,107],[746,88],[746,219],[718,239]],gradient(718,110,746,220,[[0,"#97b8af"],[1,"#708f84"]]));
      rect(543,103,175,139,4,"#dfe8d6","#90afa0",1.5);
      rect(539,103,183,10,3,"#225c59");
      rect(550,117,161,23,4,"#f7edce","#bfae82");
      text("AUTHORITY",630,129,13,"#315e53",750);
      rect(557,143,147,66,5,"#6dada8","#3b786e",2);
      let win=gradient(557,143,704,209,[[0,"#d9f2e6"],[.64,"#a6c7bd"],[1,"#5b9e9b"]]);rect(560,146,141,60,3,win);
      poly([[563,148],[581,148],[560,177],[560,161]],"#ffffff65");poly([[597,148],[605,148],[574,187],[566,187]],"#fff5cf3d");
      line(558,207,704,207,"#c3e2d4",2);line(631,146,631,205,"#6a9e90",2);
      rect(550,217,160,16,3,"#b3c9b6");line(551,219,708,219,"#edf4df",1.5);
      person(652,204,.70,"authority",0,0,decision!==null&&t>4.5?1:0,false);
      rect(559,198,143,12,3,"#2a625c");
      rect(594,179,30,20,3,"#2b4d50","#d6e9db",1);rect(597,182,24,13,1,decision===null?"#c9e2cb":decision?"#a8f2cc":"#ffd4cb");
      for(let ix=601;ix<620;ix+=5)ellipse(ix,188,1,1,"#587b6c");line(607,199,607,201,"#335650",2);
      ellipse(699,129,5,5,decision===null?"#d7b878":decision?"#3ae79a":"#e96e58");
    }
    function gate(open,result){
      const far={x:428,y:230,h:100},near={x:359,y:343,h:117},mid={x:(far.x+near.x)/2,y:(far.y+near.y)/2};
      // Each leaf pivots toward the private campus, leaving one clear entrance when open.
      function leaf(p,end){
        const h=p.h-24,dy=end.y-p.y,dx=end.x-p.x;
        for(let i=0;i<=8;i++){const u=i/8,x=p.x+dx*u,y=p.y+dy*u;
          line(x,y-7,x,y-h,"#325f55",3.2);poly([[x,y-h-6],[x-3,y-h+1],[x+3,y-h+1]],"#c9ae77");
        }
        line(p.x,p.y-h+6,end.x,end.y-h+6,"#245d52",5);
        line(p.x,p.y-9,end.x,end.y-9,"#245d52",5);
        line(p.x,p.y-43,end.x,end.y-43,"#47786a",3);
        line(p.x,p.y-h+9,end.x,end.y-10,"#5f8b79",1.8);
      }
      function pillar(p,nearSide){
        const x=p.x,y=p.y,h=p.h,w=nearSide?23:19;
        ellipse(x+7,y+3,21,6,"#345b452b");
        poly([[x+w/2,y-h],[x+w/2+8,y-h-6],[x+w/2+8,y-5],[x+w/2,y]],"#8ba89a");
        rect(x-w/2,y-h,w,h,3,gradient(x-w/2,y-h,x+w/2,y-h,[[0,"#f0ead1"],[.7,"#d0d8bf"],[1,"#a4bca6"]]),"#839f8d");
        for(let j=y-h+23;j<y-9;j+=23)line(x-w/2+1,j,x+w/2-1,j,"#adbaa3",1);
        rect(x-w/2-3,y-h-8,w+6,12,3,"#315f56");
        rect(x-w/2-3,y-10,w+6,10,2,"#809b87");
        if(nearSide){
          rect(x-24,y-h+11,48,21,4,"#285d52","#d4bd82",1);
          text("GATE",x,y-h+21,11,"#fff4cf",700);
          ellipse(x,y-h+39,6,6,result===null?"#e7ba61":result?"#75e7a5":"#ef806e");
        }
      }
      // The far leaf and far pillar are drawn first.
      leaf(far,{x:mix(mid.x,far.x+67,open),y:mix(mid.y,far.y+18,open)});pillar(far,false);
      leaf(near,{x:mix(mid.x,near.x+68,open),y:mix(mid.y,near.y+4,open)});pillar(near,true);
      // Latch light, always closed on invalid credentials.
      if(result!==null){let glow=ctx.createRadialGradient(near.x,near.y-near.h+39,1,near.x,near.y-near.h+39,19);glow.addColorStop(0,result?"#7defa8bc":"#ff8a77b9");glow.addColorStop(1,"#fff0d000");ctx.fillStyle=glow;ctx.fillRect(near.x-20,near.y-near.h+19,40,40);}
    }
    function card(x,y,s=1,approved=null){
      ctx.save();ctx.translate(x,y);ctx.scale(s,s);
      rect(-13,-9,26,18,3,"#fff4cc","#d6ae54",1);
      ellipse(-6,-2,3,3,"#bf9960");rect(-9,2,6,4,1,"#bf9960");
      line(0,-3,8,-3,"#ad9063",1.6);line(0,1,8,1,"#ad9063",1.6);
      if(approved!==null){ellipse(10,7,6,6,approved?"#1a9c72":"#d95748");text(approved?"✓":"×",10,7,9,"white",700)}
      ctx.restore()
    }
    function person(x,y,s,role,pace=0,direction=1,gesture=0,carry=false,approval=null){
      ctx.save();ctx.translate(x,y);ctx.scale(s,s);
      const visitor=role==="visitor",guard=role==="guard",officer=role==="authority";
      const jacket=visitor?"#cda95e":guard?"#125c69":"#397d70",side=visitor?"#b88b48":guard?"#104956":"#28675c",pants=visitor?"#335d66":"#284c58",skin=visitor?"#b87d51":guard?"#b47b53":"#d2a071";
      shadow(0,2,0.75);
      const phase=pace?Math.sin(pace):0;
      ctx.translate(0,pace?-Math.abs(phase)*3:0);ctx.scale(direction||1,1);
      const left=-7+phase*12,right=7-phase*12;
      line(-6,-38,left,-7,pants,10);line(7,-38,right,-7,pants,10);
      rect(left-7,-8,16,7,3,"#2e423e");rect(right-5,-8,16,7,3,"#2e423e");
      if(visitor){rect(-24,-78,17,39,6,"#286b68");line(-15,-75,-10,-45,"#accfc4",3)}
      const armWave=gesture?1:0;
      line(-13,-72,-20,-45+phase*4,side,8);ellipse(-20,-44+phase*4,4.5,5,skin);
      rect(-14,-83,29,46,9,gradient(-14,-83,15,-37,[[0,jacket],[.62,jacket],[1,side]]));rect(-12,-75,5,27,2,"#ffffff18");
      if(guard){rect(-14,-45,29,7,1,"#244655");rect(-4,-44,7,5,1,"#c9b47d");rect(5,-73,7,8,1,"#d6e9d8");ellipse(8,-70,1.7,1.7,"#d7b36b");line(0,-78,0,-47,"#98bfc0",1.2)}
      else if(visitor){line(-11,-78,-7,-44,"#f0d392",3);line(0,-80,0,-42,"#9b7946",1)}
      else{poly([[-6,-81],[0,-68],[6,-81]],"#f2ebcd");line(0,-73,0,-52,"#e4c875",3)}
      rect(-4,-91,8,9,2,skin);ellipse(0,-102,12,15,skin);ellipse(-11,-102,3.5,5,skin);ellipse(4,-109,7,7,"#ffffff16");
      if(guard){rect(-15,-117,31,11,4,"#144b5e");rect(-9,-122,20,9,4,"#215f6c");rect(0,-109,18,4,2,"#1d444d");rect(-3,-118,7,5,1,"#d2b66c")}
      else{ctx.beginPath();ctx.ellipse(-1,-108,13,10,0,Math.PI,Math.PI*2);ctx.lineTo(11,-101);ctx.lineTo(3,-111);ctx.lineTo(-11,-100);ctx.fillStyle=visitor?"#3b3832":"#4c4134";ctx.fill()}
      ellipse(5,-104,1.6,1.8,"#253c39");line(3,-108,8,-108,"#73513d",1);line(9,-104,11,-100,"#9d694e",1.4);line(7,-95,10,-96,"#81523f",1.2);
      let handX=gesture===2?10:gesture?33:carry?24:19,handY=gesture===2?-110:gesture?-82:carry?-60:-43-phase*5;
      line(12,-72,gesture===2?32:22,gesture===2?-88:-61,side,8);line(gesture===2?32:22,gesture===2?-88:-61,handX,handY,side,7);ellipse(handX,handY,5,5,skin);
      if(carry)card(handX+7,handY-3,.8,approval);
      ctx.restore()
    }
    function bubble(textValue,x,y,color="#e9f7ee",ink="#205e53"){
      ctx.font="600 14px system-ui,sans-serif";const width=Math.min(220,Math.max(87,ctx.measureText(textValue).width+21));
      const left=clamp(x-width/2,7,W-width-7);
      rect(left,y,width,30,9,color,"#fff",1.4);
      poly([[x-6,y+29],[x+6,y+29],[x,y+36]],color);
      text(textValue,left+width/2,y+15,14,ink,600);
    }
    function verifyPanel(t,result){
      const x=516,y=32,w=217,h=70;
      if(t<4.05||t>=5.9)return;
      const settled=t>=5.1;
      const bg=settled?(result?"#e0f6e4":"#fbe5df"):"#eef8ec";
      rect(x+3,y+4,w,h,10,"#28574e26");rect(x,y,w,h,10,bg,"#f6fff4",1.2);
      text(settled?(result?"ACCESS APPROVED":"ACCESS DENIED"):"CHECKING CREDENTIALS",x+14,y+17,12,settled?(result?"#247657":"#a34d43"):"#2c655b",750,"left");
      line(x+14,y+28,x+w-14,y+28,"#88ad9a5b",1);
      text("User ID",x+14,y+40,12,"#4d6e63",600,"left");
      text("Password",x+14,y+57,12,"#4d6e63",600,"left");
      text(settled?"✓":"•••",x+w-16,y+40,13,"#478773",700,"right");
      text(settled?(result?"✓":"×"):"•••",x+w-16,y+57,14,settled&&!result?"#b24c43":"#478773",700,"right");
    }
    function guardLabel(x,y,s){
      ctx.font="650 12px system-ui,sans-serif";let w=ctx.measureText(s).width+16;rect(x-w/2,y-9,w,18,7,"#e9f1dfeb","#ffffff9a",.8);text(s,x,y,12,"#285c51",650);
    }
    function draw(t,result){
      ctx.clearRect(0,0,W,H);background();
      const decision=result!==null&&t>=6.15?result:null;
      office(decision,t);
      // Outside guard never crosses the gate; inside guard never leaves the campus.
      let vx=!started?104:mix(104,196,ease(t/1.25)),vy=302;
      let ox=264,oy=310,ix=466,iy=283;
      let vWalk=started&&t<1.25,oWalk=false,iWalk=false,vDir=1,oDir=-1,iDir=-1;
      if(t>=1.65&&t<2.9){
        const u=ease((t-1.65)/1.25);ox=mix(264,328,u);oy=mix(310,296,u);ix=mix(466,448,u);iy=mix(283,279,u);oDir=1;oWalk=true;iWalk=true;iDir=-1;
      }else if(t>=2.9&&t<3.5){ox=328;oy=296;ix=448;iy=279;oDir=1;iDir=-1}
      else if(t>=3.5&&t<5.05){
        const u=ease((t-3.5)/1.55);ox=mix(328,268,u);oy=mix(296,310,u);ix=mix(448,573,u);iy=mix(279,256,u);oDir=-1;iDir=1;oWalk=iWalk=true;
      }else if(t>=5.05&&t<6.65){ox=268;ix=573;iy=256;iDir=1}
      else if(t>=6.65&&t<8.2){const u=ease((t-6.65)/1.55);ox=268;ix=mix(573,460,u);iy=mix(256,283,u);iWalk=true;iDir=-1}
      else if(t>=8.2){ox=268;ix=460;iy=283;iDir=result?-1:-1}
      const gateOpen=result===true?ease((t-8.3)/.95):0;
      // Visitor moves only after an opening has been granted.
      if(result===true&&t>=9.3){const u=ease((t-9.3)/2.45);vx=mix(196,546,u);vy=mix(302,287,u);vWalk=t<11.75;vDir=1}
      if(result===false&&t>=9){const u=ease((t-9)/2.2);vx=mix(196,51,u);vWalk=t<11.2;vDir=-1}
      let outsideGesture=t>=8.2&&t<10?(result?2:1):0;
      let insideGesture=result===true&&t>=8.2&&t<10.9?2:0;
      // A fixed boundary separates the two guard stations.
      gate(gateOpen,t>=8.2?result:null);
      person(ix,iy,.94,"guard",iWalk?t*18:0,iDir,insideGesture,t>=3.22&&t<8.2,decision);
      person(ox,oy,1.02,"guard",oWalk?t*18:0,oDir,outsideGesture,t>=1.6&&t<3.22,null);
      person(vx,vy,1.05,"visitor",vWalk?t*18:0,vDir,t>=1.25&&t<1.65?1:0,t<1.6&&started,null);
      // Fence nearest the camera, joined to the actual gate pillar.
      foregroundFence();
      guardLabel(ox,oy+12,"Outside guard");guardLabel(ix,iy+13,"Inside guard");
      if(!started){bubble("May I enter?",115,143)}
      else if(t<1.3)bubble("Requesting access",Math.max(vx,105),143);
      else if(t<1.65)bubble("May I see your ID?",ox,148);
      else if(t<2.9)bubble("Passing the details",ox,145);
      else if(t<3.5){
        const u=ease((t-2.9)/.6);card(mix(357,418,u),mix(219,213,u),1);
        bubble("Details received",448,120);
      }
      else if(t<5.05)bubble("Taking request to authority",ix,Math.max(86,iy-157));
      else if(t<6.65){verifyPanel(t-1,result);}
      else if(t<8.2)bubble(result?"Approved — returning":"Rejected — returning",ix,Math.max(85,iy-158),result?"#d9f6e3":"#ffe2db",result?"#17684a":"#9c3b31");
      else if(t<9.3){bubble(result?"Welcome! Please enter.":"Sorry, access denied.",ox,145,result?"#d9f6e3":"#ffe2db",result?"#17684a":"#9c3b31");if(result)bubble("Welcome!",ix,120,"#d9f6e3","#17684a")}
      else if(t<11.75){bubble(result?"Welcome aboard!":"Please try again",result?ix:Math.max(vx,83),135,result?"#d9f6e3":"#ffe2db",result?"#17684a":"#9c3b31")}
      else if(result===true){bubble("Best of luck, aspirant!",vx,130,"#d9f6e3","#17684a");}
      else if(result===false){bubble("Please try again",85,145,"#ffe2db","#9c3b31")}
      // A brief, restrained welcome effect, not a distraction while credentials are checked.
      if(result&&t>=10.8&&t<12){const p=ease((t-10.8)/1.2);ctx.save();ctx.globalAlpha=(1-p)*.9;for(let j=0;j<18;j++){let a=j*Math.PI*2/18,r=18+66*p,x=548+Math.cos(a)*r,y=190+Math.sin(a)*r;line(x-3,y,x+3,y,j%2?"#f6c978":"#4fa47d",2.5);line(x,y-3,x,y+3,j%2?"#f6c978":"#4fa47d",2.5)}ctx.restore()}
    }
    function setPhase(t){
      let n=0,heading="Requesting permission",description="The aspirant approaches the outside security guard.",icon="↗",result="",scene="Request received";
      if(t>=1.3&&t<3.5){n=1;heading="Collecting your details";description="The outside guard passes the request to the guard inside the gate.";icon="…";scene="Security handover"}
      else if(t>=3.5&&t<5.05){n=1;heading="Taking request to authority";description="The inside guard carries the request to the verification desk.";icon="…";scene="Checking details"}
      else if(t>=5.05&&t<6.65){n=1;heading="Verifying credentials";description="The authority checks the ID and password.";icon="…";scene="Verifying"}
      else if(t>=6.65&&t<8.2){n=2;heading=outcome?"Permission granted":"Permission refused";description=outcome?"The inside guard returns with approval.":"The inside guard returns with the rejected request.";icon=outcome?"✓":"×";result=outcome?"allowed":"denied";scene=outcome?"Approved":"Rejected"}
      else if(t>=8.2){n=3;heading=outcome?(t>=11.75?"Welcome to Exam Decode Bangla!":"Welcome! The gate is opening…"):"Access denied";description=outcome?(t>=11.75?"Login successful. Best of luck with your preparation!":"Both security guards greet the verified aspirant."):"The gate remains closed. Check your ID or password and try again.";icon=outcome?"✓":"×";result=outcome?"allowed":"denied";scene=outcome?(t>=11.75?"Entry granted":"Gate opening"):"Entry denied"}
      const key=n+"|"+heading;if(key===last)return;last=key;
      status.textContent=heading;detail.textContent=description;sym.textContent=icon;message.dataset.result=result;sceneCaption.dataset.tone=result;sceneState.textContent=scene;
      steps.forEach((el,i)=>el.dataset.state=i<n?"done":i===n?(n===3&&!outcome?"denied":n===3&&outcome&&t>=11.75?"success":"active"):"");
    }
    return {
      start(){started=true;last=-1;outcome=null;draw(0,null);setPhase(0);},
      render(t,decision){outcome=decision;draw(t,decision);setPhase(t);},
      final(result){
        const kind=result.kind;
        if(kind==="unavailable"){
          // Connectivity/server errors are not a credential rejection. Keep the gate closed.
          outcome=null;draw(5.05,null);status.textContent="Could not verify your login";
          detail.textContent=result.message||"Check your internet connection and try again.";
          sym.textContent="!";message.dataset.result="unavailable";sceneCaption.dataset.tone="unavailable";sceneState.textContent="Verification unavailable";
          steps.forEach((el,i)=>el.dataset.state=i===0?"done":i===1?"denied":"");
        }else{
          outcome=kind==="allowed";draw(12,outcome);setPhase(12);
          if(!outcome)detail.textContent=result.message||"Check your ID or password and try again.";
        }
      }
    };
}
function begin(){
  if(active)active.cancel();
  let dialog,scene;
  try{dialog=mount();scene=makeScene(dialog);scene.start();}catch{return null;}
  const action=dialog.querySelector("#edbGateAction");
  const priorFocus=document.activeElement;
  const body=document.body;
  const fallbackInert=[];
  let disposed=false,skipped=matchMedia("(prefers-reduced-motion: reduce)").matches,
      t=0, lastClock=performance.now(),frame=0,watchdog=0,autoClose=0,result=null,
      settled=false,finishResolve=null;
  let finishPromise=null;
  function cleanup(){
    if(disposed)return;
    disposed=true;cancelAnimationFrame(frame);clearTimeout(watchdog);clearTimeout(autoClose);
    action.removeEventListener("click",onAction);
    dialog.removeEventListener("cancel",onCancel);
    dialog.removeEventListener("keydown",trapFocus);
    document.removeEventListener("visibilitychange",onVisibility);
    try{if(dialog.open&&typeof dialog.close==="function")dialog.close();else dialog.removeAttribute("open");}catch{dialog.removeAttribute("open");}
    dialog.removeAttribute("data-fallback");
    fallbackInert.forEach(([node,previous])=>{node.inert=previous;});
    body.classList.remove("edb-login-gate-open");
    if(active===controller)active=null;
    try{priorFocus?.focus({preventScroll:true});}catch{}
    if(finishResolve)finishResolve();
  }
  function settle(){
    if(disposed||settled||!result)return;
    settled=true;cancelAnimationFrame(frame);clearTimeout(watchdog);
    try{scene.final(result);}catch{cleanup();return;}
    action.dataset.primary="true";
    if(result.kind==="allowed"){
      action.textContent="Continue to dashboard";
      autoClose=setTimeout(cleanup,850);
    }else{
      action.textContent="Try again";
      action.focus({preventScroll:true});
    }
  }
  function tick(now){
    frame=0;
    if(disposed||settled)return;
    const delta=Math.max(0,Math.min(.2,(now-lastClock)/1000));lastClock=now;
    // Show the full handover faster than the demo (about 6 seconds). Hold at the
    // verification desk until the actual API result arrives — never guess.
    if(!result){t=skipped?5.05:Math.min(5.05,t+delta*2.25);}
    else if(result.kind==="unavailable"){settle();return;}
    else{t=skipped?12:Math.min(12,t+delta*2.25);}
    try{scene.render(t,result?result.kind==="allowed":null);}catch{cleanup();return;}
    if(result&&t>=12){settle();return;}
    // An idle verification frame does not consume animation/battery time.
    if(!result&&t>=5.05)return;
    frame=requestAnimationFrame(tick);
  }
  function onAction(){
    if(settled){cleanup();return;}
    skipped=true;
    if(result)settle();
    else{action.textContent="Waiting for verification…";action.disabled=true;}
  }
  function onCancel(e){
    e.preventDefault();
    if(settled)cleanup();else if(result){skipped=true;settle();}else onAction();
  }
  function trapFocus(e){
    if(dialog.dataset.fallback!=="true"||e.key!=="Tab")return;
    if(!action.disabled){e.preventDefault();action.focus();}
    else{e.preventDefault();}
  }
  function onVisibility(){
    if(document.hidden)return;
    // If the app was backgrounded, don't replay or delay an already-completed response.
    if(result&&!settled&&skipped)settle();
    else lastClock=performance.now();
  }
  const controller={
    finish(serverOutcome){
      if(disposed)return Promise.resolve();
      if(finishPromise)return finishPromise;
      result=serverOutcome&&["allowed","denied","unavailable"].includes(serverOutcome.kind)?serverOutcome:{kind:"unavailable",message:"Unable to verify your login."};
      finishPromise=new Promise(resolve=>{finishResolve=resolve;});
      action.disabled=false;
      // Never strand a successful login if RAF is slowed by a background tab.
      watchdog=setTimeout(settle,7500);
      if(skipped||document.hidden||result.kind==="unavailable")settle();
      else if(!frame){lastClock=performance.now();frame=requestAnimationFrame(tick);}
      return finishPromise;
    },
    cancel:cleanup
  };
  active=controller;
  action.disabled=false;action.textContent=skipped?"Waiting for verification…":"Skip animation";action.dataset.primary="false";
  action.addEventListener("click",onAction);
  dialog.addEventListener("cancel",onCancel);
  dialog.addEventListener("keydown",trapFocus);
  document.addEventListener("visibilitychange",onVisibility);
  try{
    body.classList.add("edb-login-gate-open");
    if(typeof dialog.showModal==="function")dialog.showModal();
    else throw Error("Dialog fallback");
  }catch{
    try{
      dialog.dataset.fallback="true";dialog.setAttribute("open","");
      for(const node of body.children){if(node===dialog||node.tagName==="SCRIPT"||node.tagName==="STYLE")continue;fallbackInert.push([node,node.inert]);node.inert=true;}
    }catch{cleanup();return null;}
  }
  action.focus({preventScroll:true});
  frame=requestAnimationFrame(tick);
  return controller;
}
window.EDBLoginGate=Object.freeze({begin,cancel(){active?.cancel();}});
})();
