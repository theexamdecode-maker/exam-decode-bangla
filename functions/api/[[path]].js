// Cloudflare Pages Functions catch-all API. Bind a D1 database as DB.
// This starter deliberately does not create an insecure default admin or bypass email verification.
export async function onRequest({request, env}) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api/, "");
  const headers = {"content-type":"application/json; charset=utf-8","cache-control":"no-store"};
  const json = (data,status=200)=>new Response(JSON.stringify(data),{status,headers});
  if (request.method==="OPTIONS") return new Response(null,{status:204,headers:{
    "access-control-allow-origin":url.origin,"access-control-allow-methods":"GET,POST,OPTIONS",
    "access-control-allow-headers":"content-type,authorization"}});
  if (path==="/health" && request.method==="GET") {
    try { const row=await env.DB.prepare("SELECT COUNT(*) AS n FROM users").first(); return json({success:true,database:"Connected",users:row.n}); }
    catch(e){
  return json({
    success:false,
    hasDB:!!env.DB,
    error:String(e?.message || e)
  },500);
}
  }
  // Auth routes must be completed with OTP issuance, expiry, attempt limits,
  // secure password hashing, session rotation and login verification checks before production.
  if (["/register","/login","/verify-email","/resend-otp","/forgot-password"].includes(path))
    return json({error:"Authentication API is not enabled yet. Complete the secure OTP and session setup before accepting registrations."},501);
  return json({error:"API route not found"},404);
}
