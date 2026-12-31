/* Exam Decode Bangla — private, read-first course material viewer.
   PDF.js runs locally in the browser. No private document is sent to a
   third-party viewer. Downloads require a deliberate click. */
(() => {
  "use strict";
  const ROOT = "/assets/pdfjs/";
  const MAX_DOC = 20 * 1024 * 1024;
  let ui, state = null, generation = 0, pdfModulePromise = null;

  function node(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  }
  function button(text, fn, primary = false) {
    const b = node("button", "mp-btn" + (primary ? " mp-primary" : ""), text);
    b.type = "button"; b.addEventListener("click", fn); return b;
  }
  function link(text) {
    const a = node("a", "mp-btn", text);
    a.target = "_blank"; a.rel = "noopener noreferrer"; a.hidden = true; return a;
  }
  function build() {
    if (ui) return ui;
    const dialog = node("dialog");
    dialog.id = "edbMaterialPreview"; dialog.setAttribute("aria-labelledby", "edbMaterialTitle");
    const head = node("div", "mp-head"), titleWrap = node("div", "mp-title-wrap");
    const title = node("h2", "mp-title", "Study material"); title.id = "edbMaterialTitle";
    const sub = node("p", "mp-sub", "Read the material before downloading.");
    titleWrap.append(title, sub);
    const actions = node("div", "mp-actions");
    const download = button("Download", () => downloadCurrent(), true); download.hidden = true;
    const openNative = link("Open PDF"); const openDrive = link("Open in Drive");
    const close = button("Close", () => dialog.close());
    actions.append(download, openNative, openDrive, close); head.append(titleWrap, actions);
    const tools = node("div", "mp-tools"); tools.hidden = true;
    const prev = button("‹ Previous", () => movePage(-1));
    const input = node("input", "mp-page-number"); input.type = "number"; input.min = "1"; input.value = "1"; input.setAttribute("aria-label", "Page number");
    input.addEventListener("change", () => { if(state?.pdf) { const n=Number(input.value); state.page = Number.isFinite(n)?Math.max(1,Math.min(state.pdf.numPages,Math.trunc(n))):state.page; drawPage(state); } });
    const total = node("span", "mp-page-total", " / 1");
    const next = button("Next ›", () => movePage(1));
    const minus = button("−", () => zoom(-.25)); minus.setAttribute("aria-label","Zoom out");
    const level = node("span", "mp-zoom-label", "100%");
    const plus = button("+", () => zoom(.25)); plus.setAttribute("aria-label","Zoom in");
    const fit = button("Fit width", () => {if(state?.pdf){state.zoom=1;drawPage(state);}});
    tools.append(prev,input,total,next,minus,level,plus,fit);
    const body = node("div","mp-body");
    const foot = node("p","mp-foot","Files stay private; preview and download use your course access.");
    const viewport=node("div","mp-protected-viewport");viewport.append(body);
    dialog.append(head,tools,viewport,foot);
    document.body.append(dialog);
    dialog.addEventListener("close", () => { if (!dialog.open) dispose(); });
    dialog.addEventListener("cancel", () => { /* browser closes the dialog */ });
    ui={dialog,title,sub,download,openNative,openDrive,tools,prev,input,total,next,minus,level,plus,body,viewport,foot};
    return ui;
  }
  function current(s) { return state===s && s.generation===generation && ui.dialog.open; }
  function dispose() {
    generation++;
    const s = state; state=null;
    if(s){
      s.watermarkCleanup?.();
      s.controller?.abort();
      if(s.renderTask)try{s.renderTask.cancel();}catch{}
      if(s.loadingTask)Promise.resolve(s.loadingTask.destroy()).catch(()=>{});
      if(s.objectURL)URL.revokeObjectURL(s.objectURL);
    }
    if(ui){
      ui.body.replaceChildren();ui.tools.hidden=true;ui.download.hidden=true;ui.openNative.hidden=true;ui.openNative.removeAttribute("href");ui.openDrive.hidden=true;ui.openDrive.removeAttribute("href");
    }
  }
  function status(s,text) {
    if(!current(s))return;
    ui.body.replaceChildren(node("div","mp-status",text));
  }
  function privateURL(item){
    const url=new URL(String(item.url||("/api/course-media/file/"+encodeURIComponent(item.id))),location.origin);
    if(url.origin!==location.origin||!/^\/api\/course-media\/file\/[a-f0-9]+$/i.test(url.pathname)||url.search||url.hash)throw Error("Invalid private file reference.");
    return url.pathname;
  }
  function driveId(item) {
    try{
      const url=new URL(item.url);
      if(url.protocol!=="https:"||url.hostname!=="drive.google.com"||url.username||url.password)return null;
      const id=url.pathname.match(/^\/file\/d\/([A-Za-z0-9_-]{10,128})(?:\/|$)/)?.[1]||url.searchParams.get("id");
      return /^[A-Za-z0-9_-]{10,128}$/.test(id||"")?id:null;
    }catch{return null;}
  }
  function filename(item,blob) {
    const ext=blob.type==="application/pdf"?".pdf":blob.type==="text/plain"?".txt":
      blob.type.includes("wordprocessingml")?".docx":blob.type.includes("presentationml")?".pptx":"";
    const text=String(item.file_name||item.title||"study-material").replace(/[\x00-\x1f\x7f\\/]/g,"_").slice(0,180);
    return ext&&!text.toLowerCase().endsWith(ext)?text+ext:text;
  }
  function downloadCurrent(){
    const s=state;if(!s?.blob||ui.download.hidden)return;
    const objectURL=URL.createObjectURL(s.blob),a=node("a");
    a.href=objectURL;a.download=filename(s.item,s.blob);document.body.append(a);a.click();a.remove();
    // Independent from preview lifetime so a just-started download can finish.
    setTimeout(()=>URL.revokeObjectURL(objectURL),60000);
  }
  function showDrive(s) {
    const id=driveId(s.item);
    if(!id){status(s,"This Google Drive link is invalid.");return;}
    const base="https://drive.google.com/file/d/"+encodeURIComponent(id);
    const frame=node("iframe","mp-frame");frame.src=base+"/preview";frame.title="Google Drive preview";frame.referrerPolicy="no-referrer";
    ui.body.replaceChildren(frame);
    ui.openDrive.href=base+"/view";ui.openDrive.hidden=false;
    ui.sub.textContent="Linked Google Drive file";
    ui.foot.textContent="Google Drive controls access and downloading for linked files. If the preview is unavailable, use Open in Drive.";
  }
  async function pdfModule(){
    if(!pdfModulePromise)pdfModulePromise=import(ROOT+"pdf.min.mjs").catch(e=>{pdfModulePromise=null;throw e;});
    const pdfjs=await pdfModulePromise;pdfjs.GlobalWorkerOptions.workerSrc=ROOT+"pdf.worker.min.mjs";return pdfjs;
  }
  async function showPDF(s){
    ui.sub.textContent="PDF document";
    try{
      const pdfjs=await pdfModule();if(!current(s))return;
      const bytes=new Uint8Array(await s.blob.arrayBuffer());if(!current(s))return;
      s.loadingTask=pdfjs.getDocument({data:bytes,cMapUrl:ROOT+"cmaps/",cMapPacked:true,standardFontDataUrl:ROOT+"standard_fonts/",wasmUrl:ROOT+"wasm/",iccUrl:ROOT+"iccs/",isEvalSupported:false,enableXfa:false});
      s.pdf=await s.loadingTask.promise;if(!current(s))return;
      s.page=1;s.zoom=1;
      ui.tools.hidden=false;
      await drawPage(s);
    }catch(e){if(current(s))nativePDF(s,"The built-in document viewer could not render this PDF. Use Open PDF or Download.");}
  }
  function nativePDF(s,message){
    if(!current(s))return;
    ui.tools.hidden=true;
    if(!s.objectURL)s.objectURL=URL.createObjectURL(s.blob);
    const frame=node("iframe","mp-frame");frame.src=s.objectURL;frame.title="PDF preview";
    ui.body.replaceChildren(frame);
    ui.openNative.href=s.objectURL;ui.openNative.hidden=false;ui.download.hidden=false;ui.foot.textContent=message;
  }
  async function drawPage(s) {
    if(!current(s)||!s.pdf)return;
    const job=(s.drawGeneration||0)+1;s.drawGeneration=job;
    if(s.renderTask)try{s.renderTask.cancel();}catch{}
    try{
      const page=await s.pdf.getPage(s.page);
      if(!current(s)||s.drawGeneration!==job)return;
      const raw=page.getViewport({scale:1});
      const available=Math.max(200,ui.body.clientWidth-32);
      const fitScale=Math.min(available/raw.width,1.7);
      const cssScale=fitScale*s.zoom,viewport=page.getViewport({scale:cssScale});
      const pixelScale=Math.min(window.devicePixelRatio||1,2,Math.sqrt(12000000/(viewport.width*viewport.height)));
      const canvas=node("canvas","mp-canvas");
      canvas.width=Math.max(1,Math.floor(viewport.width*pixelScale));canvas.height=Math.max(1,Math.floor(viewport.height*pixelScale));
      canvas.style.width=viewport.width+"px";canvas.style.height=viewport.height+"px";
      const paper=node("div","mp-paper");paper.append(canvas);ui.body.replaceChildren(paper);ui.body.scrollTop=0;ui.body.scrollLeft=0;
      ui.input.value=String(s.page);ui.input.max=String(s.pdf.numPages);ui.total.textContent=" / "+s.pdf.numPages;
      ui.prev.disabled=s.page<=1;ui.next.disabled=s.page>=s.pdf.numPages;ui.level.textContent=Math.round(s.zoom*100)+"%";
      ui.minus.disabled=s.zoom<=.75;ui.plus.disabled=s.zoom>=2.5;
      const canvasContext=canvas.getContext("2d");
      const task=page.render({canvas,canvasContext,viewport,transform:pixelScale!==1?[pixelScale,0,0,pixelScale,0,0]:null});
      s.renderTask=task;
      await task.promise;
      if(current(s)&&s.drawGeneration===job){
        ui.download.hidden=false;ui.foot.textContent="Page "+s.page+" of "+s.pdf.numPages+" • Read here, or download when needed.";
      }
    }catch(e){if(current(s)&&s.drawGeneration===job&&e.name!=="RenderingCancelledException")nativePDF(s,"PDF page could not be rendered. Use Open PDF or Download.");}
  }
  function movePage(delta){const s=state;if(!s?.pdf)return;s.page=Math.max(1,Math.min(s.pdf.numPages,s.page+delta));drawPage(s);}
  function zoom(delta){const s=state;if(!s?.pdf)return;s.zoom=Math.max(.75,Math.min(2.5,s.zoom+delta));drawPage(s);}
  // Read bounded XML from standard Office Open XML ZIP files without loading
  // external relationships or running macros. Only text is displayed.
  function zipIndex(bytes){
    const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    let eocd=-1;for(let i=bytes.length-22;i>=Math.max(0,bytes.length-65557);i--){if(view.getUint32(i,true)===0x06054b50&&i+22+view.getUint16(i+20,true)===bytes.length){eocd=i;break;}}
    if(eocd<0||view.getUint16(eocd+4,true)!==0||view.getUint16(eocd+6,true)!==0)throw Error("Unsupported document archive.");
    const count=view.getUint16(eocd+10,true),size=view.getUint32(eocd+12,true),offset=view.getUint32(eocd+16,true);
    if(count>5000||offset+size>eocd)throw Error("Unsupported document archive.");
    let cursor=offset;const result=new Map(),decoder=new TextDecoder();
    for(let i=0;i<count;i++){
      if(cursor+46>offset+size||view.getUint32(cursor,true)!==0x02014b50)throw Error("Invalid document archive.");
      const flags=view.getUint16(cursor+8,true),method=view.getUint16(cursor+10,true),packed=view.getUint32(cursor+20,true),unpacked=view.getUint32(cursor+24,true),nl=view.getUint16(cursor+28,true),xl=view.getUint16(cursor+30,true),cl=view.getUint16(cursor+32,true),local=view.getUint32(cursor+42,true);
      const end=cursor+46+nl+xl+cl;
      if(end>offset+size)throw Error("Invalid archive directory.");
      const name=decoder.decode(bytes.subarray(cursor+46,cursor+46+nl));
      if(!result.has(name))result.set(name,{flags,method,packed,unpacked,local});
      cursor=end;
    }
    return {bytes,view,entries:result};
  }
  async function zipText(zip,name,limit=2*1024*1024){
    const entry=zip.entries.get(name);if(!entry)return null;
    const {view,bytes}=zip,{flags,method,packed,unpacked,local}=entry;
    if((flags&1)||unpacked>limit||packed>MAX_DOC||local+30>bytes.length||view.getUint32(local,true)!==0x04034b50)throw Error("Document text exceeds safe preview limits.");
    const start=local+30+view.getUint16(local+26,true)+view.getUint16(local+28,true),end=start+packed;
    if(end>bytes.length)throw Error("Invalid document archive.");
    let data;
    if(method===0){if(packed!==unpacked)throw Error("Invalid document entry.");data=bytes.subarray(start,end);}
    else if(method===8&&typeof DecompressionStream!=="undefined"){
      const stream=new Blob([bytes.subarray(start,end)]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
      const reader=stream.getReader(),parts=[];let length=0;
      try{while(true){const {done,value}=await reader.read();if(done)break;length+=value.byteLength;if(length>limit||length>unpacked){await reader.cancel();throw Error("Document text exceeds safe preview limits.");}parts.push(value);}}finally{reader.releaseLock();}
      if(length!==unpacked)throw Error("Invalid decompressed entry.");
      data=new Uint8Array(length);let at=0;for(const part of parts){data.set(part,at);at+=part.byteLength;}
    }else throw Error("This browser cannot open this document archive.");
    return new TextDecoder().decode(data);
  }
  function xmlParagraphs(xml,namespace){
    if(!xml||/<!DOCTYPE|<!ENTITY/i.test(xml))throw Error("Unsupported document XML.");
    const doc=new DOMParser().parseFromString(xml,"application/xml");
    if(doc.getElementsByTagName("parsererror").length)throw Error("Invalid document XML.");
    const items=[];
    for(const p of doc.getElementsByTagNameNS(namespace,"p")){
      const text=Array.from(p.getElementsByTagNameNS(namespace,"t"),t=>t.textContent).join("");
      if(text.trim())items.push(text);
      if(items.length>=12000)break;
    }
    return items;
  }
  async function showOffice(s,type) {
    const bytes=new Uint8Array(await s.blob.arrayBuffer());
    if(!current(s))return;
    const zip=zipIndex(bytes);
    const fragment=document.createDocumentFragment();let chars=0,limited=false;
    function appendSection(title,paragraphs){
      const section=node("section","mp-office-section");
      section.append(node("h3",null,title));
      if(!paragraphs.length)section.append(node("p",null,"No readable text in this section."));
      for(const text of paragraphs){
        const remaining=500000-chars;
        if(remaining<=0){limited=true;break;}
        const value=text.slice(0,remaining);chars+=value.length;if(value.length<text.length)limited=true;
        section.append(node("p",null,value));
      }
      fragment.append(section);
    }
    if(type==="docx"){
      const xml=await zipText(zip,"word/document.xml");
      appendSection("Document text",xmlParagraphs(xml,"http://schemas.openxmlformats.org/wordprocessingml/2006/main"));
    }else{
      const slides=[...zip.entries.keys()].filter(name=>/^ppt\/slides\/slide\d+\.xml$/.test(name)).sort((a,b)=>Number(a.match(/slide(\d+)/)[1])-Number(b.match(/slide(\d+)/)[1]));
      if(!slides.length)throw Error("No presentation slides were found.");
      if(slides.length>80)limited=true;
      for(let i=0;i<Math.min(80,slides.length);i++){
        if(!current(s))return;
        const xml=await zipText(zip,slides[i]);
        appendSection("Slide "+(i+1),xmlParagraphs(xml,"http://schemas.openxmlformats.org/drawingml/2006/main"));
        if(chars>=500000){limited=true;break;}
      }
    }
    if(!current(s))return;
    ui.body.replaceChildren(fragment);
    ui.sub.textContent=type==="docx"?"Word document · text preview":"PowerPoint · slide text preview";
    ui.foot.textContent=(limited?"Long document preview is limited. ":"")+"Text-only preview; formatting, images and animations are preserved in the original download.";
    ui.download.hidden=false;
  }
  async function open(item,token,options={}){
    const v=build();
    if(v.dialog.open){dispose();}else{v.dialog.showModal();}
    const s={generation:++generation,item,controller:new AbortController(),blob:null,pdf:null};state=s;
    v.title.textContent=item.title||item.file_name||"Study material";v.sub.textContent="Loading preview…";v.foot.textContent="Files stay private; preview and download use your course access.";
    status(s,"Loading material…");
    // Admin preview calls without watermark options retain their current behavior.
    if(Object.prototype.hasOwnProperty.call(options,"watermark")){
      try{
        if(!options.watermark||!window.EDBContentProtection)throw Error("Student identity unavailable. Refresh or sign in again.");
        s.watermarkCleanup=window.EDBContentProtection.mount(v.viewport,options.watermark,"document");
      }catch(e){status(s,e.message);v.sub.textContent="Preview unavailable";v.foot.textContent="Close and try again.";return;}
    }
    if(item.source==="drive"){showDrive(s);return;}
    try{
      if(!token)throw Error("Please sign in again.");
      const url=privateURL(item);
      const res=await fetch(url,{headers:{Authorization:"Bearer "+token},cache:"no-store",signal:s.controller.signal,credentials:"same-origin"});
      if(!current(s))return;
      if(!res.ok){const detail=await res.json().catch(()=>null);throw Error(detail?.error||"Unable to load this material (HTTP "+res.status+").");}
      const length=Number(res.headers.get("Content-Length")||0);if(length>MAX_DOC)throw Error("This file exceeds the preview size limit.");
      const blob=await res.blob();if(!current(s))return;
      if(!blob.size||blob.size>MAX_DOC)throw Error("This file is empty or exceeds the preview size limit.");
      const mime=String(blob.type||item.mime_type||"").split(";")[0].toLowerCase();
      const allowed=["application/pdf","text/plain","application/vnd.openxmlformats-officedocument.wordprocessingml.document","application/vnd.openxmlformats-officedocument.presentationml.presentation"];
      if(!allowed.includes(mime))throw Error("Unsupported or invalid document type.");
      s.blob=blob.type===mime?blob:new Blob([blob],{type:mime});
      if(mime==="application/pdf"){await showPDF(s);return;}
      if(mime==="text/plain"){
        const text=await s.blob.text();if(!current(s))return;
        v.body.replaceChildren(node("pre","mp-text",text.slice(0,500000)));
        v.sub.textContent="Text notes";
        v.foot.textContent=text.length>500000?"Long text preview is limited. Download for the complete notes.":"Read the notes here or download the original file.";
      }else{
        try{await showOffice(s,mime.includes("wordprocessingml")?"docx":"pptx");}
        catch(e){if(current(s)){status(s,"Text preview is unavailable for this document. You can download the original file.");v.sub.textContent="Document preview";v.foot.textContent="The original file is available to download."}}
      }
      if(current(s))v.download.hidden=false;
    }catch(e){if(current(s)&&e.name!=="AbortError"){status(s,e.message||"Unable to load the material.");v.sub.textContent="Preview unavailable";v.foot.textContent="Close and try again."}}
  }
  window.EDBMaterialPreview=Object.freeze({open});
})();
