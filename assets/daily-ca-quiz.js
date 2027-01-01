(() => {
"use strict";
const $=id=>document.getElementById(id),admin=document.body.dataset.quizPage==="admin",base="/api/"+(admin?"admin/":"")+"current-affairs-quiz";
const token=()=>sessionStorage.getItem("edb_token")||"";
const today=()=>new Date(Date.now()+19800000).toISOString().slice(0,10);
const dateLabel=d=>new Date(d+"T00:00:00Z").toLocaleDateString("en-IN",{day:"numeric",month:"long",year:"numeric",timeZone:"UTC"});
const timeLabel=d=>new Date(d).toLocaleString("en-IN",{dateStyle:"medium",timeStyle:"short",timeZone:"Asia/Kolkata"});
function el(tag,str,cls){const e=document.createElement(tag);if(str!=null)e.textContent=str;if(cls)e.className=cls;return e;}
function btn(str,fn,cls=""){const b=el("button",str,"quiz-btn "+cls);b.type="button";b.addEventListener("click",fn);return b;}
function msg(id,str,error=false){const e=$(id);e.textContent=str;e.classList.toggle("error",error);e.hidden=!str;}
function visible(id,yes){$(id).hidden=!yes;}
async function request(path="",method="GET",body){
 const headers={Accept:"application/json"};if(token())headers.Authorization="Bearer "+token();if(body)headers["Content-Type"]="application/json";
 const r=await fetch(base+path,{method,headers,body:body?JSON.stringify(body):undefined,cache:"no-store"});
 let d;try{d=await r.json()}catch{throw Object.assign(new Error("Server returned an invalid response."),{status:r.status});}
 if(!r.ok||d.success!==true)throw Object.assign(new Error(d.error||"Request failed."),{status:r.status});
 return d;
}
function months(values){const s=$("month"),selected=s.value;s.replaceChildren(new Option("All months",""));for(const v of values)s.add(new Option(dateLabel(v+"-01").replace(/^1 /,""),v));if(values.includes(selected))s.value=selected;}
let page=1,listVersion=0;
async function loadList(){
 const v=++listVersion;msg("listMsg","Loading quizzes…");$("quizList").replaceChildren();visible("pager",false);
 try{
   const p=new URLSearchParams({month:$("month").value,page});if(admin)p.set("status",$("statusFilter").value);
   const d=await request("?"+p);if(v!==listVersion)return;
   months(d.months||[]);msg("listMsg",d.quizzes.length?d.total+" quiz"+(d.total===1?"":"zes"):"No quizzes found.");
   for(const q of d.quizzes){const card=el("article",null,"quiz-card");card.append(el("span",dateLabel(q.date),"quiz-chip"),el("strong",q.title),el("div",q.questionCount+" questions"+(admin?" · "+q.status:""),"muted"),btn(admin?"Edit quiz →":"Open quiz →",()=>admin?loadEditor(q.date):openDate(q.date),"primary"));$("quizList").append(card);}
   $("prev").disabled=page<=1;$("next").disabled=page*d.limit>=d.total;$("pageText").textContent="Page "+page+" of "+Math.max(1,Math.ceil(d.total/d.limit));visible("pager",d.total>d.limit||page>1);
 }catch(e){if(v===listVersion)msg("listMsg",e.status===401?"Please sign in with your admin account.":e.message,true);}
}
$("month").addEventListener("change",()=>{page=1;loadList()});
$("prev").onclick=()=>{if(page>1){page--;loadList()}};
$("next").onclick=()=>{page++;loadList()};
if(admin)$("statusFilter").onchange=()=>{page=1;loadList()};
let activeDate="",quiz=null,revision=0,version=0,attempts=[],sending=false,attemptId="",submittedBody=null,meritVersion=0;
function table(head,rows){const t=el("table",null,"quiz-table"),h=el("thead"),tr=el("tr");head.forEach(x=>tr.append(el("th",x)));h.append(tr);const body=el("tbody");for(const row of rows){const r=el("tr",null,row.you?"you":"");for(const cell of row.cells){const td=el("td");if(cell instanceof Node)td.append(cell);else td.textContent=cell;r.append(td)}body.append(r)}t.append(h,body);return t}
function renderAttempts(){
 $("attemptCount").textContent=String(attempts.length);$("historyTable").replaceChildren();
 msg("historyMsg",attempts.length?"":"No attempts yet. Start today's quiz.");
 if(attempts.length)$("historyTable").append(table(["Attempt","Date / time","Marks","Review"],attempts.map(a=>({cells:[(a.ranked?"#1 · Ranked":"#"+a.attemptNo),timeLabel(a.submittedAt),a.score+"/"+a.total,btn("View",()=>reviewAttempt(a.id))]}))));
 if(quiz){$("start").textContent=attempts.length?"Reattempt quiz":"Start quiz";visible("start",$("take").hidden)}
}
async function loadMerit(v=version){
 const m=++meritVersion,d=activeDate;msg("meritMsg","Loading merit list…");$("meritTable").replaceChildren();visible("myRank",false);$("refreshMerit").disabled=true;
 try{const r=await request("/"+d+"/merit");if(v!==version||m!==meritVersion)return;msg("meritMsg",r.totalParticipants?r.totalParticipants+" participant"+(r.totalParticipants===1?"":"s"):"No attempts yet.");
 if(r.myRank){$("myRank").textContent="Your rank: "+r.myRank.rank+" · "+r.myRank.score+"/"+r.myRank.total;visible("myRank",true)}
 if(r.entries.length)$("meritTable").append(table(["Rank","Student","Marks"],r.entries.map(a=>({you:a.isYou,cells:[a.rank,a.name+(a.isYou?" (You)":""),a.score+"/"+a.total]}))));
 }catch(e){if(v===version&&m===meritVersion)msg("meritMsg",e.message,true)}finally{if(v===version&&m===meritVersion)$("refreshMerit").disabled=false;}
}
async function loadHistory(v=version){
 const d=activeDate;msg("historyMsg","Loading saved attempts…");
 try{const r=await request("/"+d+"/history");if(v!==version)return;attempts=r.attempts;renderAttempts()}catch(e){if(v===version)msg("historyMsg",e.message,true)}
}
function resetDay(){
 quiz=null;attempts=[];submittedBody=null;attemptId="";takeAnswers=[];takeSkipped=[];takeIndex=0;reviewQuestions=[];reviewIndex=0;starting=false;viewSequence++;$("start").disabled=false;$("reattempt").disabled=false;$("dayTitle").textContent="Daily current affairs quiz";$("dayDate").textContent=dateLabel(activeDate);
 for(const id of ["start","login","retryLoad","take","result","records"])visible(id,false);
 $("historyTable").replaceChildren();$("meritTable").replaceChildren();$("review").replaceChildren();$("attemptCount").textContent="";
}
async function openDate(d){
 if(sending)return;const v=++version;activeDate=d;resetDay();visible("archive",false);visible("day",true);$("quizDate").value=d;
 const u=new URL(location.href);u.searchParams.set("date",d);history.replaceState(null,"",u);
 msg("dayMsg","Loading quiz…");
 if(!token()){msg("dayMsg","Sign in with a student account to take the quiz, see your attempts and merit list.");visible("login",true);return}
 let err;
 try{const r=await request("/"+d);if(v!==version)return;quiz=r.quiz;$("dayTitle").textContent=quiz.title;msg("dayMsg",quiz.questionCount+" questions · "+quiz.questionCount+" marks. Only your first attempt counts towards merit.");}
 catch(e){if(v!==version)return;err=e;msg("dayMsg",e.message,true);visible("retryLoad",true);if(e.status===401){visible("login",true);return}if(e.status===403)return;if(e.status!==404)return;}
 visible("records",true);await Promise.all([loadHistory(v),loadMerit(v)]);if(v===version&&quiz&&$("take").hidden&&!starting)visible("start",true);
 if(err&&err.status===404&&attempts.length&&v===version)msg("dayMsg","This quiz is no longer published, but you can review your saved attempts.");
}
function showArchive(){
 if(sending||!leaveAttempt())return;version++;viewSequence++;starting=false;activeDate="";visible("day",false);visible("archive",true);const u=new URL(location.href);u.searchParams.delete("date");history.replaceState(null,"",u);
}
/* One question at a time. Answers live in an attempt array, not in the visible radio controls. */
let takeIndex=0,takeAnswers=[],takeSkipped=[],reviewIndex=0,reviewQuestions=[],starting=false,viewSequence=0;
function setupSteppers(){
 function mount(slot,prefix,withSkip){
  const top=el("div",null,"quiz-stepper-top"),position=el("strong",null,"quiz-step-position");position.id=prefix+"Position";position.setAttribute("aria-live","polite");top.append(position);
  const palette=el("div",null,"quiz-step-palette");palette.id=prefix+"Palette";palette.setAttribute("role","group");palette.setAttribute("aria-label",withSkip?"Jump to question":"Jump to answer review");
  $(slot).before(top,palette);
  const nav=el("div",null,"quiz-step-nav");
  const previous=btn("← Previous",()=>withSkip?goTake(takeIndex-1):goReview(reviewIndex-1));previous.id=prefix+"Previous";nav.append(previous);
  if(withSkip){const skip=btn("Skip →",skipCurrent,"quiz-skip");skip.id="takeSkip";skip.title="Clear this answer and go to the next question";nav.append(skip)}
  const next=btn("Next →",()=>withSkip?goTake(takeIndex+1):goReview(reviewIndex+1),"primary");next.id=prefix+"Next";nav.append(next);
  $(slot).after(nav);
  $(slot).classList.add("quiz-step-slot");
 }
 mount("questions","take",true);mount("review","review",false);
}
function fillPalette(prefix,index,length,stateFor,go){
 const palette=$(prefix+"Palette");palette.replaceChildren();
 for(let i=0;i<length;i++){
  const state=stateFor(i),b=btn(String(i+1),()=>go(i),"quiz-step-number");
  b.dataset.state=state;b.title="Question "+(i+1)+": "+state;b.setAttribute("aria-label","Question "+(i+1)+", "+state);
  if(i===index){b.setAttribute("aria-current","step");b.classList.add("current")}
  b.disabled=prefix==="take"&&sending;palette.append(b);
 }
}
function countAnswered(){
 if(!quiz)return;const n=takeAnswers.filter(x=>x>=0).length;
 $("answered").textContent=n+" / "+quiz.questions.length+" answered";
 $("progress").max=quiz.questions.length;$("progress").value=n;
 $("progress").setAttribute("aria-label",n+" of "+quiz.questions.length+" questions answered");
}
function updateTakeNav(){
 if(!quiz)return;
 const total=quiz.questions.length;
 $("takePosition").textContent="Question "+(takeIndex+1)+" of "+total+(takeSkipped[takeIndex]&&takeAnswers[takeIndex]<0?" · Skipped":"");
 $("takePrevious").disabled=sending||takeIndex===0;
 $("takeNext").disabled=sending||takeIndex===total-1;
 $("takeSkip").disabled=sending||!!submittedBody;
 $("submit").disabled=sending;
 $("cancel").disabled=sending;
 fillPalette("take",takeIndex,total,i=>takeAnswers[i]>=0?"answered":takeSkipped[i]?"skipped":"unanswered",goTake);countAnswered();
}
function focusQuestion(slot){
 const legend=$(slot).querySelector("legend");
 if(legend){legend.tabIndex=-1;legend.focus({preventScroll:true});$(slot).scrollIntoView({block:"nearest",behavior:"auto"})}
}
function renderTake(){
 const q=quiz.questions[takeIndex],i=takeIndex,f=el("fieldset",null,"quiz-question quiz-single-question");
 f.append(el("legend","Question "+(i+1)),el("p",q.text,"quiz-question-text"));
 q.options.forEach((o,j)=>{
  const label=el("label",null,"quiz-option"),radio=el("input");
  radio.type="radio";radio.name="q"+i;radio.value=String(j);radio.checked=takeAnswers[i]===j;radio.disabled=sending||!!submittedBody;
  radio.addEventListener("change",()=>{if(sending||submittedBody||i!==takeIndex)return;takeAnswers[i]=j;takeSkipped[i]=false;updateTakeNav()});
  label.append(radio,el("span",String.fromCharCode(65+j),"quiz-letter"),el("span",o,"quiz-option-text"));f.append(label);
 });
 $("questions").replaceChildren(f);updateTakeNav();
}
function goTake(index){
 if(sending||!quiz||$("take").hidden||index<0||index>=quiz.questions.length||index===takeIndex)return;
 takeIndex=index;renderTake();focusQuestion("questions");
}
function skipCurrent(){
 if(sending||submittedBody||!quiz||$("take").hidden)return;
 takeAnswers[takeIndex]=-1;takeSkipped[takeIndex]=true;
 if(takeIndex<quiz.questions.length-1)goTake(takeIndex+1);
 else{renderTake();$("submit").focus()}
}
function leaveAttempt(){
 if($("take").hidden)return true;
 if(submittedBody)return confirm("The previous submission may have been saved. Leave this attempt and check your history?");
 if(takeAnswers.some(a=>a>=0))return confirm("Discard this unfinished attempt? Your saved results will not be affected.");
 return true;
}
async function startQuiz(){
 if(sending||starting||!quiz||!$("take").hidden)return;
 const v=version,seq=++viewSequence;starting=true;
 $("start").disabled=true;$("reattempt").disabled=true;visible("start",false);msg("dayMsg","Loading questions…");
 try{
  const r=await request("/"+activeDate);if(v!==version||seq!==viewSequence)return;
  quiz=r.quiz;attemptId=crypto.randomUUID();submittedBody=null;
  takeIndex=0;takeAnswers=Array(quiz.questions.length).fill(-1);takeSkipped=Array(quiz.questions.length).fill(false);reviewIndex=0;reviewQuestions=[];
  msg("submitMsg","");msg("dayMsg",attempts.length?"Practice attempt — your first score stays in the merit list.":"Your first attempt will be used for the merit list.");
  visible("retryLoad",false);visible("take",true);visible("result",false);visible("records",false);$("submit").textContent="Submit quiz";
  renderTake();$("take").scrollIntoView({behavior:"smooth",block:"start"});
 }catch(e){if(v===version&&seq===viewSequence){msg("dayMsg",e.message,true);visible("start",!!quiz);visible("retryLoad",true)}}
 finally{if(seq===viewSequence){starting=false;$("start").disabled=false;$("reattempt").disabled=false}}
}
function reviewState(q){return q.selected===-1?"skipped":q.isCorrect?"correct":"incorrect"}
function renderReview(){
 const q=reviewQuestions[reviewIndex];
 if(!q)return;
 const state=reviewState(q),total=reviewQuestions.length;
 $("reviewPosition").textContent="Question "+(reviewIndex+1)+" of "+total;
 $("reviewPrevious").disabled=reviewIndex===0;$("reviewNext").disabled=reviewIndex===total-1;
 fillPalette("review",reviewIndex,total,i=>reviewState(reviewQuestions[i]),goReview);
 const f=el("fieldset",null,"quiz-question quiz-single-question quiz-review-question");
 f.append(el("legend","Question "+(reviewIndex+1)),el("p",q.text,"quiz-question-text"));
 f.append(el("span",state==="correct"?"✓ Correct":state==="skipped"?"— Skipped":"✕ Incorrect","quiz-answer-status "+state));
 q.options.forEach((option,j)=>{
  const selected=q.selected===j,correct=q.correct===j;
  const row=el("div",null,"quiz-review-option"+(correct?" correct-option":selected?" wrong-option":""));
  row.append(el("span",String.fromCharCode(65+j),"quiz-letter"),el("span",option,"quiz-option-text"));
  if(correct||selected){const tags=el("div",null,"quiz-review-tags");
   if(correct)tags.append(el("span","✓ Correct answer","quiz-answer-tag"));
   if(selected)tags.append(el("span","Your answer","quiz-answer-tag selected"));
   row.append(tags);
  }
  f.append(row);
 });
 const answerText=q.selected===-1?"You skipped this question.":"Your answer: "+String.fromCharCode(65+q.selected)+". "+q.options[q.selected];
 f.append(el("div",answerText,"quiz-review-note "+(state==="correct"?"quiz-right":state==="incorrect"?"quiz-wrong":"")));
 if(q.explanation){const explanation=el("div",null,"quiz-explanation");explanation.append(el("strong","Explanation"),el("p",q.explanation,"quiz-review-note"));f.append(explanation)}
 $("review").replaceChildren(f);
}
function goReview(index){
 if(index<0||index>=reviewQuestions.length||index===reviewIndex||$("result").hidden)return;
 reviewIndex=index;renderReview();focusQuestion("review");
}
function showResult(a){
 visible("take",false);visible("result",true);visible("records",true);visible("start",!!quiz);
 $("marks").textContent=a.score+"/"+a.total;$("scoreText").textContent=Math.round(a.score/a.total*100)+"% · Attempt "+a.attemptNo;$("resultTag").textContent=a.ranked?"Ranked attempt":"Practice attempt";$("resultTime").textContent=timeLabel(a.submittedAt);
 for(const id of ["correct","incorrect","skipped"])$(id).textContent=a[id];visible("reattempt",!!quiz);
 reviewQuestions=Array.isArray(a.questions)?a.questions:[];reviewIndex=0;
 $("review").replaceChildren();$("reviewPalette").replaceChildren();
 if(reviewQuestions.length)renderReview();else{$("reviewPosition").textContent="No answer details available";$("reviewPrevious").disabled=$("reviewNext").disabled=true;}
 $("result").scrollIntoView({behavior:"smooth",block:"start"});
}
async function reviewAttempt(id){
 if(sending||starting||!$("take").hidden)return;
 const v=version,seq=++viewSequence;
 try{const r=await request("/"+activeDate+"/history?attempt="+encodeURIComponent(id));if(v===version&&seq===viewSequence)showResult(r.attempt)}
 catch(e){if(v===version&&seq===viewSequence)msg("historyMsg",e.message,true)}
}
async function submitQuiz(e){
 e.preventDefault();if(sending||starting||!quiz||$("take").hidden)return;
 const answers=takeAnswers.slice(),unanswered=answers.filter(x=>x<0).length;
 if(!submittedBody&&!confirm(unanswered?"Submit this quiz with "+unanswered+" unanswered question"+(unanswered===1?"":"s")+"?":"Submit your answers now?"))return;
 const body=submittedBody||{revision:quiz.revision,answers,attemptId};submittedBody=body;
 sending=true;$("back").disabled=true;$("start").disabled=true;$("reattempt").disabled=true;
 // Use exactly the same complete answer array on retry after an uncertain connection.
 $("questions").querySelectorAll("input").forEach(n=>n.disabled=true);updateTakeNav();
 msg("submitMsg","Submitting and saving your marks…");const v=version;
 try{
  const r=await request("/"+activeDate+"/submit","POST",body);if(v!==version)return;
  attempts=r.attempts;submittedBody=null;renderAttempts();showResult(r.attempt);msg("dayMsg","Attempt saved successfully.");await loadMerit(v);
 }catch(e){if(v===version){msg("submitMsg",e.message+" · "+(e.status===409?"Open the saved attempt or reload the quiz.":"Retry submit to check or save the same attempt."),true);$("submit").textContent="Retry submit";}}
 finally{sending=false;$("submit").disabled=false;$("back").disabled=false;$("start").disabled=false;$("reattempt").disabled=false;if(v===version&&!$("take").hidden)updateTakeNav()}
}
let dirty=false,loading=false,saving=false;
/* Bulk import is a local editor operation, not a new API or a Drive upload. */
const BULK_LIMIT=256000, QUIZ_MIN_QUESTIONS=5, QUIZ_MAX_QUESTIONS=30;
const bulkHeaders=["question","option_a","option_b","option_c","option_d","correct","explanation"];
function parseBulkRows(text,delimiter){
 const rows=[];let row=[],field="",quoted=false,closed=false;
 const pushField=()=>{row.push(field);field="";closed=false};
 const pushRow=()=>{pushField();if(row.some(x=>x.trim()!==""))rows.push(row);row=[]};
 text=text.replace(/\r\n?/g,"\n");
 for(let i=0;i<text.length;i++){
  const c=text[i];
  if(quoted){
   if(c==='"'){if(text[i+1]==='"'){field+='"';i++}else{quoted=false;closed=true}}
   else field+=c;
  }else if(c===delimiter)pushField();
  else if(c==="\n")pushRow();
  else if(closed){if(c!==" "&&c!=="\t")throw Error("Invalid CSV: extra text after a closing quote.")}
  else if(c==='"'){
   if(field!=="")throw Error("Invalid CSV: quotes inside an unquoted field. Enclose the entire field in double quotes.");
   quoted=true;
  }else field+=c;
 }
 if(quoted)throw Error("Invalid CSV: a quoted field was not closed.");
 if(field!==""||row.length||closed)pushRow();
 return rows;
}
function parseBulkQuestions(raw){
 if(typeof raw!=="string")throw Error("Choose a file or paste the questions.");
 if(new TextEncoder().encode(raw).length>BULK_LIMIT)throw Error("The input is too large. Maximum 256 KB.");
 const text=raw.replace(/^\uFEFF/,"").replace(/^(?:[ \t]*\r?\n)+/,"");if(!text.trim())throw Error("Choose a file or paste the questions.");
 let source=[],jsonMode=false;
 if(text.trimStart().startsWith("[")||text.trimStart().startsWith("{")){
  jsonMode=true;
  let data;try{data=JSON.parse(text)}catch{throw Error("Invalid JSON. Check brackets, double quotes and commas.")}
  source=Array.isArray(data)?data:data?.questions;
  if(!Array.isArray(source))throw Error("JSON must be an array of question objects or an object with a questions array.");
 }else{
  const first=text.split(/\r?\n/,1)[0],delimiter=first.includes("\t")?"\t":(!first.includes(",")&&first.includes(";")?";":",");
  const rows=parseBulkRows(text,delimiter);if(!rows.length)throw Error("The file has no question rows.");
  const header=rows.shift().map(x=>x.trim().toLowerCase().replace(/[\s-]+/g,"_"));
  const aliases={
   question:["question","text","question_text"],option_a:["option_a","a","option_1","option1"],option_b:["option_b","b","option_2","option2"],option_c:["option_c","c","option_3","option3"],option_d:["option_d","d","option_4","option4"],
   correct:["correct","answer","correct_answer","correct_option"],explanation:["explanation","reason","description"]
  };
  const index={};
  for(const key of bulkHeaders){
   const matches=header.map((h,i)=>aliases[key].includes(h)?i:-1).filter(i=>i>=0);
   if(matches.length>1)throw Error("Duplicate CSV column: "+key+".");
   if(!matches.length&&key!=="explanation")throw Error("Missing CSV column: "+key+". Download the CSV template for the correct header.");
   index[key]=matches[0]??-1;
  }
  // Reject columns like date to prevent users assuming an import spans multiple dates.
  const recognized=new Set(Object.values(index));
  if(header.some((h,i)=>!recognized.has(i)&&!["no","number","serial","sl","s_no"].includes(h)))throw Error("Unexpected CSV column. Use the template for one loaded quiz date.");
  source=rows.map((r,i)=>{
   if(index.explanation===header.length-1&&r.length===header.length-1)r.push("");
   if(r.length!==header.length)throw Error("Question row "+(i+1)+": expected "+header.length+" columns, found "+r.length+". Quote text containing commas.");
   return {text:r[index.question],options:["option_a","option_b","option_c","option_d"].map(k=>r[index[k]]),correct:r[index.correct],explanation:index.explanation<0?"":r[index.explanation]};
  });
 }
 if(source.length<QUIZ_MIN_QUESTIONS||source.length>QUIZ_MAX_QUESTIONS)throw Error("Import "+QUIZ_MIN_QUESTIONS+"–"+QUIZ_MAX_QUESTIONS+" questions for one date. Found "+source.length+".");
 const clean=(value,max,label,required=true)=>{
  if(typeof value==="number"&&Number.isFinite(value))value=String(value);
  if(value==null&&!required)value="";
  if(typeof value!=="string")throw Error(label+" must be text.");
  value=value.trim();if(required&&!value)throw Error(label+" is missing.");
  if(value.length>max)throw Error(label+" exceeds "+max+" characters.");
  return value;
 };
 const questions=source.map((q,i)=>{
  const label="Question "+(i+1)+": ";
  if(!q||typeof q!=="object"||Array.isArray(q))throw Error(label+"invalid question object.");
  const question=clean(q.text??q.question,900,label+"question text");
  const optionsInput=q.options??[q.option_a,q.option_b,q.option_c,q.option_d];
  if(!Array.isArray(optionsInput)||optionsInput.length!==4)throw Error(label+"exactly four options are required.");
  const options=optionsInput.map((v,j)=>clean(v,350,label+"option "+String.fromCharCode(65+j)));
  if(new Set(options.map(v=>v.toLowerCase())).size!==4)throw Error(label+"options must be distinct.");
  const a=q.correct??q.answer??q.correct_answer;let correct=-1;
  if(jsonMode&&typeof a==="number"&&Number.isInteger(a)&&a>=0&&a<=3)correct=a;
  else if(typeof a==="string"){
   const v=a.trim().toUpperCase();
   if(/^[A-D]$/.test(v))correct=v.charCodeAt(0)-65;
   else if(/^[1-4]$/.test(v))correct=Number(v)-1;
  }
  if(correct<0)throw Error(label+"choose correct answer A–D (CSV: 1–4 also works; JSON number: 0–3).");
  return {text:question,options,correct,explanation:clean(q.explanation,1800,label+"explanation",false)};
 });
 if(new Set(questions.map(q=>q.text.toLowerCase())).size!==questions.length)throw Error("Duplicate questions found. Each question must be different.");
 return questions;
}
function bulkMessage(text,error=false){msg("bulkMsg",text,error);$("bulkMsg").classList.toggle("success",!!text&&!error)}
function resetBulk(){if(!$("bulkText"))return;$("bulkFile").value="";$("bulkText").value="";$("bulkDate").textContent=dateLabel(activeDate);bulkMessage("")}
function downloadBulkTemplate(){
 const text="\uFEFF"+bulkHeaders.join(",")+"\r\n"+Array.from({length:QUIZ_MIN_QUESTIONS},()=>",,,,,,").join("\r\n")+"\r\n";
 const url=URL.createObjectURL(new Blob([text],{type:"text/csv;charset=utf-8"}));
 const a=el("a");a.href=url;a.download="daily-quiz-template.csv";document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function fillBulkTemplate(){
 if($("bulkText").value.trim()&&!confirm("Replace the text currently in the bulk input?"))return;
 $("bulkText").value=JSON.stringify(Array.from({length:QUIZ_MIN_QUESTIONS},()=>({question:"",options:["","","",""],correct:"A",explanation:""})),null,2);
 $("bulkFile").value="";bulkMessage("Fill in the JSON template, then click Import questions.");$("bulkText").focus();
}
async function readBulkFile(){
 const file=$("bulkFile").files[0];if(!file)return;
 if(file.size>BULK_LIMIT){$("bulkFile").value="";bulkMessage("Choose a file no larger than 256 KB.",true);return}
 if(!/\.(csv|tsv|json|txt)$/i.test(file.name)){$("bulkFile").value="";bulkMessage("Use CSV (UTF-8), TSV, JSON or TXT. For Excel, export as CSV.",true);return}
 const v=version;try{
  const data=await file.text();if(v!==version||$("bulkFile").files[0]!==file)return;
  if($("bulkText").value.trim()&&!confirm("Replace the text currently in the bulk input with this file?")){$("bulkFile").value="";return}
  $("bulkText").value=data;bulkMessage("File loaded: "+file.name+". Click Import questions to validate and fill the editor.");
 }catch(err){if(v===version)bulkMessage("Could not read the file. Try again or paste its text.",true)}
}
function applyBulkQuestions(){
 if(saving||loading)return;
 if($("editDate").value!==activeDate){bulkMessage("Load the selected quiz date before importing questions.",true);return}
 try{
  const questions=parseBulkQuestions($("bulkText").value);
  const existing=[...$("editQuestions").querySelectorAll(".qText,.qOption,.qCorrect,.qExplanation")].some(x=>x.value.trim()!=="");
  if(existing&&!confirm("Replace the existing question fields for "+dateLabel(activeDate)+"? Changes are not saved until you publish or save the draft."))return;
  // Construct all question elements before modifying the editor. No partial import.
  const fields=questions.map(editorQuestion);
  $("editQuestions").replaceChildren(...fields);updateEditorCount();dirty=true;
  bulkMessage(questions.length+" questions imported into "+dateLabel(activeDate)+". Review them below, then Save draft or Publish quiz.");
  $("saveMsg").textContent="";
 }catch(err){bulkMessage(err.message||"Invalid bulk input.",true)}
}

function editorQuestion(q={}){
 const f=el("fieldset",null,"quiz-question quiz-editor-question");f.append(el("legend","Question"));
 function input(label,tag,cls,value,max){const wrapper=el("label",label);const e=el(tag);e.className=cls;e.value=value||"";e.maxLength=max;if(tag==="textarea")e.rows=2;wrapper.append(e);f.append(wrapper);return e}
 input("Question text","textarea","qText",q.text,900).required=true;
 const g=el("div",null,"quiz-opt-grid");for(let i=0;i<4;i++){const l=el("label","Option "+String.fromCharCode(65+i)),e=el("input");e.className="qOption";e.value=q.options?.[i]||"";e.maxLength=350;e.required=true;l.append(e);g.append(l)}f.append(g);
 const l=el("label","Correct answer"),sel=el("select");sel.className="qCorrect";sel.required=true;sel.add(new Option("Choose correct option",""));for(let i=0;i<4;i++)sel.add(new Option("Option "+String.fromCharCode(65+i),String(i)));sel.value=Number.isInteger(q.correct)?String(q.correct):"";l.append(sel);f.append(l);
 input("Explanation (optional)","textarea","qExplanation",q.explanation,1800);
 f.append(btn("Remove question",()=>{if($("editQuestions").children.length>QUIZ_MIN_QUESTIONS){f.remove();dirty=true;updateEditorCount()}},"quiz-danger"));
 return f;
}
function updateEditorCount(){const rows=[...$("editQuestions").children];rows.forEach((f,i)=>{f.querySelector("legend").textContent="Question "+(i+1);f.querySelector("button").disabled=rows.length<=QUIZ_MIN_QUESTIONS});$("questionCount").textContent=rows.length+" / "+QUIZ_MAX_QUESTIONS+" questions";$("addQuestion").disabled=rows.length>=QUIZ_MAX_QUESTIONS}
function editorSet(q){revision=q?.revision||0;$("editTitle").value=q?.title||"Daily Current Affairs Quiz";$("editStatus").textContent=q?.status==="published"?"Published":"Draft";$("editStatus").classList.toggle("draft",q?.status!=="published");$("editQuestions").replaceChildren();for(const item of q?.questions||Array.from({length:QUIZ_MIN_QUESTIONS},()=>({})))$("editQuestions").append(editorQuestion(item));updateEditorCount();dirty=false;msg("saveMsg","");resetBulk();visible("editor",true);}
async function loadEditor(d){
 if(loading||saving)return;
 if(!/^\d{4}-\d{2}-\d{2}$/.test(d)||d<"2000-01-01"||d>"2100-12-31"){msg("editorMsg","Choose a valid date.",true);return}
 if((dirty||$("bulkText")?.value.trim())&&!confirm("Discard unsaved changes and bulk input?")){$("editDate").value=activeDate;return}
 loading=true;const v=++version;$("editDate").value=d;$("loadDate").disabled=true;visible("editor",false);msg("editorMsg","Loading "+dateLabel(d)+"…");
 try{const r=await request("/"+d);if(v!==version)return;activeDate=d;editorSet(r.quiz);msg("editorMsg","Editing "+dateLabel(d))}
 catch(e){if(v!==version)return;if(e.status===404){activeDate=d;editorSet(null);msg("editorMsg","New quiz for "+dateLabel(d))}else msg("editorMsg",e.message,true);}
 finally{loading=false;$("loadDate").disabled=false;}
}
async function saveEditor(e){
 e.preventDefault();if(saving||loading)return;if($("editDate").value!==activeDate){msg("saveMsg","Load the selected date before saving.",true);return}
 const status=e.submitter?.value==="published"?"published":"draft";
 const questions=[...$("editQuestions").children].map(f=>({text:f.querySelector(".qText").value.trim(),options:[...f.querySelectorAll(".qOption")].map(x=>x.value.trim()),correct:f.querySelector(".qCorrect").value===""?-1:Number(f.querySelector(".qCorrect").value),explanation:f.querySelector(".qExplanation").value.trim()}));
 if(questions.length<QUIZ_MIN_QUESTIONS||questions.length>QUIZ_MAX_QUESTIONS){msg("saveMsg","Add between "+QUIZ_MIN_QUESTIONS+" and "+QUIZ_MAX_QUESTIONS+" questions.",true);return}
 for(let i=0;i<questions.length;i++){const q=questions[i];if(!q.text||q.options.some(x=>!x)||new Set(q.options.map(x=>x.toLowerCase())).size!==4||q.correct<0){msg("saveMsg","Complete question "+(i+1)+" with four distinct options and the correct answer.",true);return}}
 const title=$("editTitle").value.trim();if(!title){msg("saveMsg","Enter a quiz title.",true);return}
 saving=true;const date=activeDate;const controls=[$("editDate"),$("loadDate"),...$("editor").querySelectorAll("button,input,textarea,select")],wasDisabled=controls.map(n=>n.disabled);controls.forEach(n=>n.disabled=true);msg("saveMsg","Saving to Google Drive…");
 try{const r=await request("/"+date,"PUT",{title,status,questions,revision});editorSet(r.quiz);msg("saveMsg",status==="published"?"Published successfully. Students can now attempt this quiz.":"Draft saved. Hidden from the student quiz list.");loadList()}
 catch(err){msg("saveMsg",err.message,true)}
 finally{saving=false;controls.forEach((n,i)=>n.disabled=wasDisabled[i]);updateEditorCount()}
}
if(admin){
 $("editDate").value=today();$("loadDate").onclick=()=>loadEditor($("editDate").value);
 $("editor").addEventListener("input",e=>{if(!e.target.closest("#bulkPanel"))dirty=true});
 if($("bulkPanel")){
  $("bulkTemplate").onclick=downloadBulkTemplate;
  $("bulkExample").onclick=fillBulkTemplate;
  $("bulkFile").onchange=readBulkFile;
  $("bulkImport").onclick=applyBulkQuestions;
  $("bulkClear").onclick=()=>{if($("bulkText").value.trim()&&!confirm("Clear bulk input? The imported question fields will remain unchanged."))return;resetBulk()};
 }
 $("editDate").onchange=()=>{if($("editDate").value!==activeDate)msg("editorMsg","Click Load date to switch the editor.");};
 $("addQuestion").onclick=()=>{if($("editQuestions").children.length<QUIZ_MAX_QUESTIONS){$("editQuestions").append(editorQuestion());dirty=true;updateEditorCount()}};
 $("editor").onsubmit=saveEditor;loadEditor(today());window.addEventListener("beforeunload",e=>{if(dirty||$("bulkText")?.value.trim()){e.preventDefault();e.returnValue=""}});
}else{
 setupSteppers();
 $("quizDate").value=today();$("dateForm").onsubmit=e=>{e.preventDefault();openDate($("quizDate").value)};$("back").onclick=showArchive;
 $("start").onclick=$("reattempt").onclick=startQuiz;$("retryLoad").onclick=()=>openDate(activeDate);$("answerForm").onsubmit=submitQuiz;
 $("cancel").onclick=()=>{if(sending||!leaveAttempt())return;viewSequence++;takeAnswers=[];takeSkipped=[];submittedBody=null;visible("take",false);visible("records",true);visible("start",!!quiz);msg("dayMsg","Attempt closed. Start a new attempt when you are ready.");loadHistory();loadMerit()};
 $("closeResult").onclick=()=>{if(!starting&&!sending)viewSequence++;visible("result",false)};$("refreshMerit").onclick=()=>loadMerit();
 const d=new URLSearchParams(location.search).get("date");if(d&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&d>="2000-01-01"&&d<="2100-12-31")openDate(d);
}
loadList();
})();
