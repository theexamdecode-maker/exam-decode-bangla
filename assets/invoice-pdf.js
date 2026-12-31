/* Client-side fee receipt PDF. No network upload, external renderer or CDN.
   Canvas renders Unicode text with the browser's fonts; the PDF embeds the
   resulting high-resolution page images. The HTML print view remains text. */
(() => {
"use strict";
const W=595,H=842,M=38,R=W-M,TABLE=R-M,INK="#17365d",MUTED="#60758d",BLUE="#2463b4",GREEN="#087a52",PURPLE="#6340a3",LINE="#dce6f0",LIGHT="#f4f8fd";
const FONTS='Arial, "Nirmala UI", "Noto Sans Bengali", sans-serif';
const rupees=new Intl.NumberFormat("en-IN",{style:"currency",currency:"INR",minimumFractionDigits:2,maximumFractionDigits:2});
const money=n=>rupees.format(Number(n)/100);
function date(s){if(!s)return "Date unavailable";const only=/^\d{4}-\d{2}-\d{2}$/.test(s),d=new Date(only?s+"T00:00:00Z":s);return Number.isNaN(d.getTime())?String(s):d.toLocaleDateString("en-IN",{day:"2-digit",month:"short",year:"numeric",timeZone:only?"UTC":"Asia/Kolkata"});}
function setFont(c,size=11,weight=400){c.font=(weight>=600?"bold":"normal")+" "+size+"px "+FONTS;c.textBaseline="top";}
function text(c,value,x,y,{size=11,weight=400,color=INK,align="left",maxWidth}={}){
 setFont(c,size,weight);c.fillStyle=color;c.textAlign=align;
 if(maxWidth&&c.measureText(String(value)).width>maxWidth){let n=size;while(n>6&&c.measureText(String(value)).width>maxWidth){n-=.4;setFont(c,n,weight);}}
 c.fillText(String(value),x,y);
}
function wrap(c,value,width,size=11,weight=400){
 setFont(c,size,weight);const out=[];
 // Split long names/references at grapheme boundaries, preserving Bangla text.
 const graphemes=s=>typeof Intl.Segmenter==="function"?Array.from(new Intl.Segmenter("bn",{granularity:"grapheme"}).segment(s),x=>x.segment):Array.from(s);
 for(const paragraph of String(value??"").split(/\r?\n/)){
  let line="";
  for(const word of paragraph.split(/\s+/).filter(Boolean)){
   const joined=line?line+" "+word:word;
   if(c.measureText(joined).width<=width){line=joined;continue;}
   if(line){out.push(line);line="";}
   if(c.measureText(word).width<=width){line=word;continue;}
   for(const g of graphemes(word)){if(line&&c.measureText(line+g).width>width){out.push(line);line=g;}else line+=g;}
  }
  if(line||!paragraph)out.push(line);
 }
 return out.length?out:[""];
}
function lines(c,arr,x,y,{size=11,weight=400,color=INK,leading=15}={}){for(const line of arr){text(c,line,x,y,{size,weight,color});y+=leading;}return y;}
function box(c,x,y,w,h,color=LIGHT){c.fillStyle=color;c.fillRect(x,y,w,h);}
function rule(c,x,y,w,color=LINE){box(c,x,y,w,.8,color);}
function makePage(){
 const canvas=document.createElement("canvas");canvas.width=W*2;canvas.height=H*2;
 const c=canvas.getContext("2d");if(!c)throw Error("PDF canvas is unavailable in this browser.");
 c.scale(2,2);box(c,0,0,W,H,"#ffffff");return {canvas,c,y:0};
}
function statusText(s){return s==="paid"?"PAYMENT VERIFIED":s==="partially_refunded"?"PARTIAL REFUND RECORDED":"REFUND RECORDED";}
function header(page,invoice,logo,first){
 const c=page.c;let bx=M;
 if(logo?.naturalWidth&&logo?.naturalHeight){try{const scale=Math.min(46/logo.naturalWidth,46/logo.naturalHeight);c.drawImage(logo,M,35,logo.naturalWidth*scale,logo.naturalHeight*scale);bx=M+56;}catch{}}
 text(c,"EXAM DECODE BANGLA",bx,40,{size:15,weight:750,maxWidth:268});
 text(c,"examdecodebangla.online",bx,60,{size:10,color:MUTED});
 text(c,"theexamdecode@gmail.com",bx,73,{size:9,color:MUTED});
 text(c,"FEE INVOICE",R,37,{size:19,weight:750,align:"right",maxWidth:180});
 text(c,"Payment receipt · INR",R,61,{size:10,color:MUTED,align:"right"});
 box(c,M,92,TABLE,2.5,BLUE);
 const status=statusText(invoice.status),statusColor=invoice.status==="paid"?GREEN:PURPLE;
 text(c,status,R,102,{size:10,weight:750,color:statusColor,align:"right",maxWidth:245});
 if(first){
  const bw=(TABLE-12)/2,inner=bw-22;
  const name=wrap(c,invoice.student.name,inner,12,700),email=wrap(c,invoice.student.email||"",inner,10,400);
  const number=wrap(c,invoice.number,inner,10.5,700);
  const detailH=Math.max(68,24+name.length*15+(invoice.student.email?email.length*13+4:0)+10,24+number.length*14+16+12);
  const top=123;box(c,M,top,bw,detailH);box(c,M+bw+12,top,bw,detailH);
  text(c,"ISSUED TO",M+11,top+10,{size:9,weight:700,color:MUTED});
  let ny=lines(c,name,M+11,top+24,{size:12,weight:700,leading:15});
  if(invoice.student.email)lines(c,email,M+11,ny+4,{size:10,color:MUTED,leading:13});
  text(c,"RECEIPT REFERENCE",M+bw+23,top+10,{size:9,weight:700,color:MUTED});
  const ry=lines(c,number,M+bw+23,top+24,{size:10.5,weight:700,leading:14});
  text(c,"Generated: "+date(invoice.generated_at),M+bw+23,ry+4,{size:10,color:MUTED,maxWidth:inner});
  page.y=top+detailH+20;
 }else{
  const ref=wrap(c,invoice.number,TABLE,10,650);
  text(c,"RECEIPT REFERENCE",M,104,{size:9,weight:700,color:MUTED});
  page.y=lines(c,ref,M,118,{size:10,weight:650,leading:14})+14;
 }
}
const cols=[M+10,M+238,M+336,M+426,R-10];
function tableHeader(page){const c=page.c,y=page.y;box(c,M,y,TABLE,28,INK);text(c,"COURSE / DETAILS",cols[0],y+9,{size:9,weight:700,color:"#fff"});text(c,"FEE (₹)",cols[2]-8,y+9,{size:9,weight:700,color:"#fff",align:"right"});text(c,"DISCOUNT",cols[3]-8,y+9,{size:9,weight:700,color:"#fff",align:"right"});text(c,"NET (₹)",cols[4],y+9,{size:9,weight:700,color:"#fff",align:"right"});page.y+=28;}
function rowLayout(c,row){
 const width=218,name=wrap(c,row.course_name||"Course",width,11.2,700),detail=wrap(c,date(row.date)+" · "+row.method,width,9.5),
 reference=wrap(c,row.reference_type+": "+row.reference,width,9);
 return {name,detail,reference,height:Math.max(59,13+name.length*14+detail.length*12+reference.length*11+14+8)};
}
function tableRow(page,row,layout,index){
 const c=page.c,y=page.y,h=layout.height;if(index%2===1)box(c,M,y,TABLE,h,"#f8fafd");
 rule(c,M,y+h,TABLE);let at=lines(c,layout.name,cols[0],y+8,{size:11.2,weight:700,leading:14});
 at=lines(c,layout.detail,cols[0],at+2,{size:9.5,color:MUTED,leading:12});
 at=lines(c,layout.reference,cols[0],at+1,{size:9,color:MUTED,leading:11});
 text(c,row.status==="refunded"?"Refund recorded":"Paid / approved",cols[0],at+2,{size:9,weight:700,color:row.status==="refunded"?PURPLE:GREEN});
 text(c,money(row.gross_paise),cols[2]-8,y+10,{size:11,weight:650,align:"right",maxWidth:87});
 text(c,money(row.discount_paise),cols[3]-8,y+10,{size:10.5,weight:650,color:GREEN,align:"right",maxWidth:81});
 text(c,money(row.net_paise),cols[4],y+10,{size:11,weight:700,align:"right",maxWidth:80});
 page.y+=h;
}
function summaryLayout(c,invoice){
 const notes=["This receipt reflects the verified course-payment ledger. Amounts are recorded payment values, not the current advertised course price. This is a fee receipt, not a GST tax invoice."];
 if(invoice.excluded_count)notes.push(invoice.excluded_count+" pending or failed payment(s) in the same batch are not included in this receipt.");
 if(invoice.refund_recorded_paise)notes.push("A refund status is an administrative ledger record and does not independently confirm transfer of money.");
 const arr=notes.map(s=>wrap(c,s,TABLE-24,9.5));
 return {arr,h:(invoice.refund_recorded_paise?145:123)+15+13+arr.reduce((s,x)=>s+x.length*13+4,0)+20};
}
function totals(page,invoice,layout){
 const c=page.c,y=page.y+15,w=299,x=R-w;
 box(c,x,y,w,invoice.refund_recorded_paise?145:123,LIGHT);
 let at=y+12;
 for(const [label,value,color] of [["Recorded fee",invoice.subtotal_paise,INK],["Discount",invoice.discount_paise,GREEN],["Recorded payment",invoice.recorded_payment_paise,INK],...(invoice.refund_recorded_paise?[["Refund recorded",invoice.refund_recorded_paise,PURPLE]]:[])]){
  text(c,label,x+13,at,{size:10.5,color:MUTED});text(c,money(value),R-13,at,{size:11,weight:700,align:"right",color,maxWidth:145});at+=22;
 }
 rule(c,x+13,at-2,w-26);
 text(c,"CURRENTLY PAID",x+13,at+9,{size:10.5,weight:750});text(c,money(invoice.paid_paise),R-13,at+6,{size:17,weight:750,color:BLUE,align:"right",maxWidth:146});
 const noteY=y+(invoice.refund_recorded_paise?145:123)+13;
 const noteH=layout.arr.reduce((s,a)=>s+a.length*13+4,0)+20;box(c,M,noteY,TABLE,noteH,"#f6f9fc");
 let ny=noteY+10;for(const a of layout.arr)ny=lines(c,a,M+12,ny,{size:9.5,color:MUTED,leading:13})+4;
 page.y=noteY+noteH;
}
function footer(page,num,total){
 const c=page.c;rule(c,M,H-44,TABLE);
 text(c,"Exam Decode Bangla · Computer-generated receipt",M,H-35,{size:9,weight:650,color:MUTED,maxWidth:405});
 text(c,num+" / "+total,R,H-35,{size:9,color:MUTED,align:"right"});
 text(c,"Support: examdecodebangla.online/contact",M,H-22,{size:8.5,color:MUTED});
}
async function imageReady(img){
 if(!img)return null;if(img.complete&&img.naturalWidth)return img;
 try{await Promise.race([img.decode(),new Promise(r=>setTimeout(r,1600))]);}catch{}
 return img.naturalWidth?img:null;
}
function jpeg(canvas){return new Promise((resolve,reject)=>canvas.toBlob(async blob=>{try{if(!blob)throw Error("PDF image rendering failed.");resolve({bytes:new Uint8Array(await blob.arrayBuffer()),width:canvas.width,height:canvas.height});}catch(e){reject(e);}},"image/jpeg",.95));}
// Minimal standards-based PDF 1.4 container for JPEG page images. Offsets
// are counted in bytes, not characters; each image is its own page XObject.
function pdfFromJpegs(pages){
 const enc=new TextEncoder(),parts=[],offsets=[0];let length=0;
 const append=x=>{const b=typeof x==="string"?enc.encode(x):x;parts.push(b);length+=b.byteLength;};
 function object(id,...body){offsets[id]=length;append(id+" 0 obj\n");for(const p of body)append(p);append("\nendobj\n");}
 append("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");
 object(1,"<< /Type /Catalog /Pages 2 0 R >>");
 object(2,"<< /Type /Pages /Count "+pages.length+" /Kids ["+pages.map((_,i)=>(3+i*3)+" 0 R").join(" ")+"] >>");
 pages.forEach((p,i)=>{
  const page=3+i*3,img=page+1,content=page+2;
  object(page,"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im0 "+img+" 0 R >> >> /Contents "+content+" 0 R >>");
  object(img,"<< /Type /XObject /Subtype /Image /Width "+p.width+" /Height "+p.height+" /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length "+p.bytes.byteLength+" >>\nstream\n",p.bytes,"\nendstream");
  const draw="q\n595 0 0 842 0 0 cm\n/Im0 Do\nQ\n";
  object(content,"<< /Length "+enc.encode(draw).byteLength+" >>\nstream\n",draw,"endstream");
 });
 const start=length,total=offsets.length;append("xref\n0 "+total+"\n0000000000 65535 f \n");
 for(let i=1;i<total;i++)append(String(offsets[i]).padStart(10,"0")+" 00000 n \n");
 append("trailer\n<< /Size "+total+" /Root 1 0 R >>\nstartxref\n"+start+"\n%%EOF\n");
 return new Blob(parts,{type:"application/pdf"});
}
async function build(invoice,img){
 if(!invoice||!Array.isArray(invoice.items)||!invoice.items.length||invoice.items.length>10)throw Error("Invoice details unavailable.");
 if(document.fonts?.ready)try{await Promise.race([document.fonts.ready,new Promise(r=>setTimeout(r,1500))]);}catch{}
 const logo=await imageReady(img),pages=[];let page=makePage();pages.push(page);header(page,invoice,logo,true);tableHeader(page);
 for(let i=0;i<invoice.items.length;i++){
  const row=invoice.items[i],layout=rowLayout(page.c,row);
  if(page.y+layout.height>H-57){page=makePage();pages.push(page);header(page,invoice,logo,false);tableHeader(page);}
  if(page.y+layout.height>H-57)throw Error("A course description is too long for PDF export. Use Print / Save as PDF.");
  tableRow(page,row,layout,i);
 }
 const layout=summaryLayout(page.c,invoice);
 if(page.y+layout.h>H-57){page=makePage();pages.push(page);header(page,invoice,logo,false);}
 totals(page,invoice,layout);
 pages.forEach((p,i)=>footer(p,i+1,pages.length));
 const images=[];for(const p of pages)images.push(await jpeg(p.canvas));return pdfFromJpegs(images);
}
async function download(invoice,img){
 const blob=await build(invoice,img),url=URL.createObjectURL(blob),a=document.createElement("a");
 a.href=url;a.download=String(invoice.number||"EDB-fee-receipt").replace(/[^A-Za-z0-9_-]/g,"-")+".pdf";document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);
}
window.EDBInvoicePDF=Object.freeze({build,download});
})();
