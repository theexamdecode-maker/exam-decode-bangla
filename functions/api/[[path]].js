// =====================================================
// EXAM DECODE BANGLA - AUTHENTICATION + ADMIN WORKSPACE API
// Cloudflare Pages Functions + D1 + Brevo
//
// Replace the source of your current Cloudflare Pages catch-all API file (keep its existing path).
// Uses your existing D1 DB and creates four additive edb_workspace_* tables automatically.
// Back up D1 and test against your actual schema before production deployment.
// New teachers use the teacher role, or marked academic_staff accounts on older role-constrained schemas.
// Admin-created students complete the existing registration + email OTP flow before login.
// DELETE on a user/manual payment archives the record; settled payments are retained.
// Refund status is a ledger update only, not a bank transfer or payment gateway.
// New workspace lists use display-case status; ?legacy=1 returns old student/payment list format.
// Required bindings:
// DB             : D1 Database (exam-decode-lms)
// BREVO_API_KEY  : Secret
// OTP_SECRET     : Secret (minimum 32 characters)
// =====================================================

const HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store"
};

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: HEADERS
  });

function randomHex(length = 32) {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);

  return [...bytes]
    .map(x => x.toString(16).padStart(2, "0"))
    .join("");
}

function randomOTP() {
  const bytes = new Uint32Array(1);
  crypto.getRandomValues(bytes);

  return String(bytes[0] % 1000000).padStart(6, "0");
}

function toBase64(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// SHA-256
async function sha256(value) {
  const result = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value)
  );

  return toBase64(result);
}

// OTP HMAC
async function otpHash(code, secret) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    {
      name: "HMAC",
      hash: "SHA-256"
    },
    false,
    ["sign"]
  );

  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(code)
  );

  return toBase64(signature);
}

// =====================================================
// PASSWORD HASHING - PBKDF2 100000 ITERATIONS
// =====================================================

async function hashPassword(password, salt = randomHex(16)) {
  const iterations = 100000;

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );

  const bits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      salt: new TextEncoder().encode(salt),
      iterations,
      hash: "SHA-256"
    },
    key,
    256
  );

  return `pbkdf2$${iterations}$${salt}$${toBase64(bits)}`;
}

// Verify password using stored iteration count
async function verifyPassword(password, stored) {
  try {
    const parts = stored.split("$");

    if (parts.length !== 4 || parts[0] !== "pbkdf2") {
      return false;
    }

    const iterations = Number(parts[1]);
    const salt = parts[2];
    const expected = parts[3];

    if (
      !Number.isInteger(iterations) ||
      iterations < 1 ||
      iterations > 100000
    ) {
      return false;
    }

    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(password),
      "PBKDF2",
      false,
      ["deriveBits"]
    );

    const bits = await crypto.subtle.deriveBits(
      {
        name: "PBKDF2",
        salt: new TextEncoder().encode(salt),
        iterations,
        hash: "SHA-256"
      },
      key,
      256
    );

    const actual = toBase64(bits);

    if (actual.length !== expected.length) return false;

    let difference = 0;

    for (let i = 0; i < actual.length; i++) {
      difference |= actual.charCodeAt(i) ^ expected.charCodeAt(i);
    }

    return difference === 0;

  } catch {
    return false;
  }
}

// =====================================================
// LOGIN LOCKOUT - GEOMETRIC PROGRESSION (5 * 2^k MIN)
// =====================================================

const BASE_LOCK_MS = 5 * 60 * 1000;
const MAX_LOCK_MS = 24 * 60 * 60 * 1000;

function computeLockDurationMs(failedCount) {
  if (failedCount <= 3) return 0;
  const exponent = failedCount - 4; // 4th fail -> 5m, 5th -> 10m, 6th -> 20m
  return Math.min(BASE_LOCK_MS * Math.pow(2, exponent), MAX_LOCK_MS);
}

// =====================================================
// BREVO EMAIL SERVICE
// =====================================================

async function sendOTP(env, email, code) {
  if (!env.BREVO_API_KEY) {
    throw new Error("Brevo API key is not configured.");
  }

  const response = await fetch(
    "https://api.brevo.com/v3/smtp/email",
    {
      method: "POST",

      headers: {
        "accept": "application/json",
        "content-type": "application/json",
        "api-key": env.BREVO_API_KEY
      },

      body: JSON.stringify({
        sender: {
          name: "Exam Decode Bangla",
          email: "theexamdecode@gmail.com"
        },

        to: [{ email }],

        subject: "Your Exam Decode Bangla Verification Code",

        htmlContent: `
          <div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;padding:25px;color:#172554">

            <h2>Verify Your Email Address</h2>

            <p>Thank you for registering with Exam Decode Bangla.</p>

            <p>Your 6-digit verification code is:</p>

            <div style="font-size:32px;font-weight:bold;letter-spacing:8px;color:#168bd2;padding:15px 0">
              ${escapeHtml(code)}
            </div>

            <p>This verification code expires in 10 minutes.</p>

            <p>If you did not request this code, please ignore this email.</p>

            <p>Exam Decode Bangla</p>

          </div>
        `
      })
    }
  );

  if (!response.ok) {
    const details = await response.text();

    console.error(
      "Brevo email error:",
      response.status,
      details.slice(0, 500)
    );

    throw new Error(
      `Email service rejected the request (HTTP ${response.status}).`
    );
  }
}

// =====================================================
// CREATE AND SEND OTP
// =====================================================

async function createOTP(env, user, claim = null) {
  const code = randomOTP();

  const now = new Date();

  const expires = new Date(
    now.getTime() + 10 * 60 * 1000
  );

  const codeHash = await otpHash(
    code,
    env.OTP_SECRET
  );

  // Send email before storing a usable OTP.
  await sendOTP(env, user.email, code);

  const codeId = randomHex(16);
  const codeInsert = env.DB.prepare(`
    INSERT INTO email_verification_codes
    (
      id,
      user_id,
      code_hash,
      expires_at,
      attempts,
      last_sent_at
    )
    VALUES (?, ?, ?, ?, 0, ?)
  `).bind(
    codeId,
    user.id,
    codeHash,
    expires.toISOString(),
    now.toISOString()
  );
  if (claim) {
    const result = await env.DB.batch([
      codeInsert,
      env.DB.prepare(`UPDATE edb_workspace_users
        SET pending_password_hash=?,pending_phone=?,pending_code_id=?
        WHERE user_id=? AND claimable=1 AND disabled=0 AND hidden=0
          AND EXISTS (SELECT 1 FROM users WHERE id=? AND email_verified=0)`)
        .bind(claim.passwordHash,claim.phone,codeId,user.id,user.id)
    ]);
    if (!result[1]?.meta?.changes) throw new Error("Student registration is unavailable.");
  } else {
    await codeInsert.run();
  }
}

// =====================================================
// REGISTRATION
// =====================================================

async function handleRegister(request, env) {
  const data = await request.json();

  const name = String(data.name || "").trim();

  const email = String(data.email || "")
    .trim()
    .toLowerCase();

  const phone = String(data.phone || "").trim();

  const password = String(data.password || "");

  if (!name || name.length > 100) {
    return json({
      error: "Please enter a valid full name."
    }, 400);
  }

  if (
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
    email.length > 254
  ) {
    return json({
      error: "Please enter a valid email address."
    }, 400);
  }

  if (!/^\+?[0-9]{10,15}$/.test(phone)) {
    return json({
      error: "Please enter a valid mobile number."
    }, 400);
  }

  if (password.length < 8 || password.length > 128) {
    return json({
      error: "Password must be between 8 and 128 characters."
    }, 400);
  }

  if (!env.OTP_SECRET || env.OTP_SECRET.length < 32) {
    return json({
      error: "OTP security is not configured."
    }, 500);
  }

  const existing = await env.DB.prepare(`
    SELECT id,name,email,phone,role,status,email_verified
    FROM users
    WHERE lower(email) = ? OR phone = ?
    ORDER BY CASE WHEN lower(email)=? THEN 0 ELSE 1 END
    LIMIT 1
  `).bind(email, phone, email).first();

  if (existing) {
    const profile = await workspaceUserMeta(env, existing.id);
    if (profile?.claimable === 1 && profile.disabled === 0 && profile.hidden === 0 &&
        existing.role === "student" && existing.email_verified === 0 &&
        String(existing.email).toLowerCase() === email &&
        (existing.phone === phone || !workspaceDisplayPhone(existing.phone))) {
      await workspaceEmailAvailable(env,email,phone,existing.id);
      const latest=await env.DB.prepare("SELECT last_sent_at FROM email_verification_codes WHERE user_id=? ORDER BY created_at DESC LIMIT 1").bind(existing.id).first();
      if(latest && Date.now()-Date.parse(latest.last_sent_at)<60000)
        return json({error:"Please wait 60 seconds before requesting another code."},429);
      try {
        await createOTP(env,existing,{passwordHash:await hashPassword(password),phone});
        return json({success:true,email,message:"Your student account is ready. Check your email for the verification code."},201);
      } catch(error) {
        console.error("Student activation OTP failed:",error.message);
        return json({success:false,error:"Unable to send activation code. Please try again later."},502);
      }
    }
    return json({
      error: "An account with this email or mobile number already exists."
    }, 409);
  }

  const user = {
    id: randomHex(16),
    name,
    email,
    phone,
    password_hash: await hashPassword(password)
  };

  await env.DB.prepare(`
    INSERT INTO users
    (
      id,
      name,
      email,
      phone,
      password_hash,
      role,
      status,
      email_verified
    )
    VALUES (?, ?, ?, ?, ?, 'student', 'pending', 0)
  `).bind(
    user.id,
    user.name,
    user.email,
    user.phone,
    user.password_hash
  ).run();

  try {
    await createOTP(env, user);

    return json({
      success: true,
      email: user.email,
      message: "Registration successful. Please check your email for the verification code."
    }, 201);

  } catch (error) {
    console.error("OTP creation or delivery failed:", error.message);

    return json({
      success: true,
      email: user.email,
      message: "Account created, but email delivery failed. Please try Resend OTP."
    }, 201);
  }
}

// =====================================================
// EMAIL VERIFICATION
// =====================================================

async function handleVerify(request, env) {
  const data = await request.json();

  const email = String(data.email || "")
    .trim()
    .toLowerCase();

  const code = String(data.code || "").trim();

  if (!email || !/^\d{6}$/.test(code)) {
    return json({
      error: "Enter your email and the 6-digit verification code."
    }, 400);
  }

  const user = await env.DB.prepare(`
    SELECT id, email_verified, status
    FROM users
    WHERE email = ?
  `).bind(email).first();

  if (!user) {
    return json({
      error: "Invalid verification request."
    }, 400);
  }

  if (user.email_verified === 1) {
    return json({
      success: true,
      message: "Email is already verified. Please sign in."
    });
  }

  const profile=await workspaceUserMeta(env,user.id);
  if(profile?.disabled||profile?.hidden)
    return json({error:"This account is not active. Please contact the administrator."},403);

  const record = await env.DB.prepare(`
    SELECT id, code_hash, expires_at, attempts
    FROM email_verification_codes
    WHERE user_id = ?
      AND verified_at IS NULL
    ORDER BY created_at DESC
    LIMIT 1
  `).bind(user.id).first();

  if (!record) {
    return json({
      error: "No verification code found. Please request a new one."
    }, 400);
  }

  if (record.attempts >= 5) {
    return json({
      error: "Too many incorrect attempts. Please request a new code."
    }, 429);
  }

  if (Date.now() > Date.parse(record.expires_at)) {
    return json({
      error: "Verification code has expired. Please request a new one."
    }, 400);
  }

  const submittedHash = await otpHash(
    code,
    env.OTP_SECRET
  );

  if (submittedHash !== record.code_hash) {
    await env.DB.prepare(`
      UPDATE email_verification_codes
      SET attempts = attempts + 1
      WHERE id = ?
    `).bind(record.id).run();

    return json({
      error: "Incorrect verification code."
    }, 400);
  }

  if(profile?.claimable===1) {
    if(profile.pending_code_id!==record.id||!profile.pending_password_hash||!profile.pending_phone)
      return json({error:"Register with the assigned email before verifying your account."},409);
    await workspaceEmailAvailable(env,email,profile.pending_phone,user.id);
    const now=new Date().toISOString();
    const result=await env.DB.batch([
      env.DB.prepare(`UPDATE users SET password_hash=?,phone=?,email_verified=1,status='active'
        WHERE id=? AND email_verified=0 AND EXISTS
        (SELECT 1 FROM edb_workspace_users WHERE user_id=? AND claimable=1 AND disabled=0 AND hidden=0 AND pending_code_id=?)
        AND EXISTS (SELECT 1 FROM email_verification_codes WHERE id=? AND verified_at IS NULL AND attempts<5 AND expires_at>?)`)
        .bind(profile.pending_password_hash,profile.pending_phone,user.id,user.id,record.id,record.id,now),
      env.DB.prepare(`UPDATE email_verification_codes SET verified_at=? WHERE id=? AND verified_at IS NULL
        AND EXISTS (SELECT 1 FROM users WHERE id=? AND email_verified=1)`).bind(now,record.id,user.id),
      env.DB.prepare(`UPDATE edb_workspace_users SET claimable=0,pending_password_hash=NULL,pending_phone=NULL,pending_code_id=NULL
        WHERE user_id=? AND pending_code_id=? AND EXISTS (SELECT 1 FROM users WHERE id=? AND email_verified=1)`).bind(user.id,record.id,user.id)
    ]);
    if(!result[0]?.meta?.changes)return json({error:"Verification request expired or changed. Please try again."},409);
  } else {
    await ensureWorkspaceSchema(env);
    const now=new Date().toISOString();
    const result=await env.DB.batch([
      env.DB.prepare(`UPDATE users SET email_verified=1,status='active'
        WHERE id=? AND email_verified=0 AND EXISTS
        (SELECT 1 FROM email_verification_codes WHERE id=? AND verified_at IS NULL AND attempts<5 AND expires_at>?)
        AND NOT EXISTS (SELECT 1 FROM edb_workspace_users WHERE user_id=users.id AND (disabled=1 OR hidden=1 OR claimable=1))`)
        .bind(user.id,record.id,now),
      env.DB.prepare(`UPDATE email_verification_codes SET verified_at=? WHERE id=? AND verified_at IS NULL
        AND EXISTS (SELECT 1 FROM users WHERE id=? AND email_verified=1)`).bind(now,record.id,user.id)
    ]);
    if(!result[0]?.meta?.changes)return json({error:"Verification request expired or changed. Please try again."},409);
  }

  return json({
    success: true,
    message: "Email verified successfully. You can now sign in."
  });
}

// =====================================================
// RESEND OTP
// =====================================================

async function handleResend(request, env) {
  const data = await request.json();

  const email = String(data.email || "")
    .trim()
    .toLowerCase();

  if (!email) {
    return json({
      error: "Email address is required."
    }, 400);
  }

  const user = await env.DB.prepare(`
    SELECT id, email, status, email_verified
    FROM users
    WHERE email = ?
  `).bind(email).first();

  if (!user) {
    return json({
      error: "Account not found."
    }, 404);
  }

  if (user.email_verified === 1) {
    return json({
      error: "This email is already verified. Please sign in."
    }, 400);
  }

  const profile=await workspaceUserMeta(env,user.id);
  if(profile?.disabled||profile?.hidden)
    return json({error:"This account is not active. Please contact the administrator."},403);
  if(profile?.claimable===1 && (!profile.pending_password_hash || !profile.pending_phone))
    return json({error:"Register with the assigned email before requesting a verification code."},409);
  const latest = await env.DB.prepare(`
    SELECT last_sent_at
    FROM email_verification_codes
    WHERE user_id = ?
    ORDER BY created_at DESC
    LIMIT 1
  `).bind(user.id).first();

  if (
    latest &&
    Date.now() - Date.parse(latest.last_sent_at) < 60000
  ) {
    return json({
      error: "Please wait 60 seconds before requesting another code."
    }, 429);
  }

  try {
    await createOTP(env,user,profile?.claimable===1?{passwordHash:profile.pending_password_hash,phone:profile.pending_phone}:null);

    return json({
      success: true,
      message: "A new verification code has been sent."
    });

  } catch (error) {
    console.error("Resend OTP failed:", error.message);

    return json({
      error: "Unable to send email. Please try again later."
    }, 502);
  }
}

// =====================================================
// LOGIN (WITH 3-STRIKE + 5m GEOMETRIC LOCKOUT)
// =====================================================

async function handleLogin(request, env) {
  const data = await request.json();

  const identifier = String(data.identifier || "").trim();

  const password = String(data.password || "");

  if (!identifier || !password) {
    return json({
      error: "Enter your email/mobile number and password."
    }, 400);
  }

  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  const attemptKey = `login:${ip}:${identifier.toLowerCase()}`;
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  let attempt = null;
  try {
    attempt = await env.DB.prepare(
      "SELECT failed_count, locked_until FROM login_attempts WHERE key_id = ?"
    ).bind(attemptKey).first();
  } catch (e) {
    console.warn("login_attempts lookup skipped:", e?.message || e);
  }

  if (attempt?.locked_until && Date.parse(attempt.locked_until) > nowMs) {
    const remainingSec = Math.ceil((Date.parse(attempt.locked_until) - nowMs) / 1000);
    return json({
      error: `Too many failed login attempts. Try again in ${Math.ceil(remainingSec / 60)} minute(s).`,
      retry_after_seconds: remainingSec
    }, 429);
  }

  const user = await env.DB.prepare(`
    SELECT
      id,
      name,
      email,
      phone,
      password_hash,
      role,
      status,
      email_verified
    FROM users
    WHERE lower(email) = lower(?) OR phone = ?
    LIMIT 1
  `).bind(
    identifier,
    identifier
  ).first();

  if (
    !user ||
    !(await verifyPassword(password, user.password_hash))
  ) {
    const nextCount = (attempt?.failed_count || 0) + 1;
    const lockMs = computeLockDurationMs(nextCount);
    const lockedUntil = lockMs > 0 ? new Date(nowMs + lockMs).toISOString() : null;

    try {
      await env.DB.prepare(`
        INSERT INTO login_attempts (key_id, failed_count, locked_until, last_failed_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(key_id) DO UPDATE SET
          failed_count = excluded.failed_count,
          locked_until = excluded.locked_until,
          last_failed_at = excluded.last_failed_at
      `).bind(attemptKey, nextCount, lockedUntil, nowIso).run();
    } catch (e) {
      console.warn("login_attempts update skipped:", e?.message || e);
    }

    if (lockMs > 0) {
      const mins = Math.round(lockMs / 60000);
      return json({
        error: `Invalid login credentials. Account temporarily locked for ${mins} minutes.`,
        retry_after_seconds: Math.ceil(lockMs / 1000)
      }, 429);
    }

    return json({
      error: "Invalid login credentials."
    }, 401);
  }

  if (
    user.email_verified !== 1 ||
    user.status !== "active"
  ) {
    return json({
      error: "Please verify your email address before signing in."
    }, 403);
  }

  try {
    await env.DB.prepare("DELETE FROM login_attempts WHERE key_id = ?").bind(attemptKey).run();
  } catch {}

  const token = randomHex(32);

  const tokenHash = await sha256(token);

  const expires = new Date(
    nowMs + 30 * 24 * 60 * 60 * 1000
  ).toISOString();

  // Login history is independent of short-lived/deleted session rows.
  // A successful response is issued only after session and event commit together.
  const role = await workspaceEffectiveRole(env,user),sessionId=randomHex(16);
  const loggedInAt=new Date().toISOString();
  const device=loginDevice(request.headers.get("User-Agent")||"");
  await ensureLoginActivitySchema(env);
  await env.DB.batch([
    env.DB.prepare("INSERT INTO sessions (id,user_id,token_hash,expires_at) VALUES (?,?,?,?)")
      .bind(sessionId,user.id,tokenHash,expires),
    env.DB.prepare(`INSERT INTO edb_login_activity
      (session_id,user_id,account_role,logged_in_at,expires_at,device,browser,source)
      VALUES (?,?,?,?,?,?,?,'recorded')`)
      .bind(sessionId,user.id,role,loggedInAt,expires,device.device,device.browser)
  ]);

  return json({
    success: true,
    token,

    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      role
    },

    message: "Login successful."
  });
}


// =====================================================
// ADMIN LOGIN ACTIVITY - durable successful-login events
// No password, token, IP address or raw user agent is copied into this log.
// =====================================================
const loginActivitySchemas=new WeakMap();
async function ensureLoginActivitySchema(env){
  const db=env.DB;let task=loginActivitySchemas.get(db);
  if(!task){
    task=db.batch([
      db.prepare(`CREATE TABLE IF NOT EXISTS edb_login_activity (
        session_id TEXT PRIMARY KEY,user_id TEXT NOT NULL,account_role TEXT NOT NULL,
        logged_in_at TEXT NOT NULL,expires_at TEXT NOT NULL,
        device TEXT NOT NULL DEFAULT 'Unknown',browser TEXT NOT NULL DEFAULT 'Unknown',
        source TEXT NOT NULL DEFAULT 'recorded',logged_out_at TEXT)`),
      db.prepare("CREATE INDEX IF NOT EXISTS idx_edb_login_activity_time ON edb_login_activity(logged_in_at DESC)"),
      db.prepare("CREATE INDEX IF NOT EXISTS idx_edb_login_activity_user ON edb_login_activity(user_id,logged_in_at DESC)"),
      db.prepare("CREATE TABLE IF NOT EXISTS edb_login_activity_meta (key TEXT PRIMARY KEY)"),
      // One-time additive backfill. Only sessions still present can be recovered.
      // A normalized UTC ISO timestamp permits consistent IST date filtering.
      db.prepare(`INSERT OR IGNORE INTO edb_login_activity
        (session_id,user_id,account_role,logged_in_at,expires_at,source)
        SELECT s.id,s.user_id,COALESCE(u.role,'unknown'),
          strftime('%Y-%m-%dT%H:%M:%fZ',s.created_at),s.expires_at,'existing_session'
        FROM sessions s LEFT JOIN users u ON u.id=s.user_id
        WHERE strftime('%Y-%m-%dT%H:%M:%fZ',s.created_at) IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM edb_login_activity_meta WHERE key='initial-backfill-v1')`),
      db.prepare("INSERT OR IGNORE INTO edb_login_activity_meta(key) VALUES ('initial-backfill-v1')")
    ]).catch(e=>{loginActivitySchemas.delete(db);throw e;});
    loginActivitySchemas.set(db,task);
  }
  await task;
}
function loginDevice(raw){
  const ua=String(raw).slice(0,512);
  let device="Unknown",browser="Unknown";
  if(/iPhone|iPod/i.test(ua))device="iPhone";
  else if(/iPad/i.test(ua)||/Macintosh.*Mobile/i.test(ua))device="iPad";
  else if(/Android/i.test(ua))device=/Mobile/i.test(ua)?"Android phone":"Android tablet";
  else if(/Windows/i.test(ua))device="Windows";
  else if(/Macintosh|Mac OS X/i.test(ua))device="Mac";
  else if(/CrOS/i.test(ua))device="ChromeOS";
  else if(/Linux/i.test(ua))device="Linux";
  if(/Edg(?:A|iOS)?\//i.test(ua))browser="Edge";
  else if(/OPR\/|Opera/i.test(ua))browser="Opera";
  else if(/SamsungBrowser\//i.test(ua))browser="Samsung Internet";
  else if(/Firefox\/|FxiOS\//i.test(ua))browser="Firefox";
  else if(/Chrome\/|CriOS\//i.test(ua))browser="Chrome";
  else if(/Safari\//i.test(ua))browser="Safari";
  return {device,browser};
}
function loginActivityDate(value,label){
  if(!value)return null;
  if(!/^\d{4}-\d{2}-\d{2}$/.test(value))workspaceFail("Invalid "+label+".");
  const d=new Date(value+"T00:00:00Z");
  if(!Number.isFinite(d.getTime())||d.toISOString().slice(0,10)!==value)workspaceFail("Invalid "+label+".");
  return new Date(value+"T00:00:00+05:30").getTime();
}
async function handleAdminLoginActivity(request,env){
  const auth=await requireStudentAdmin(request,env);
  if(auth.error)return auth.error;
  if(request.method!=="GET")return json({success:false,error:"Method not allowed."},405);
  try{
    const params=new URL(request.url).searchParams;
    const q=(params.get("q")||"").trim().toLowerCase();
    if(q.length>150)workspaceFail("Search must be at most 150 characters.");
    const role=params.get("role")||"";
    if(role&&!["student","teacher","admin","super_admin","academic_staff","content_manager","support_staff","unknown"].includes(role))workspaceFail("Invalid account role.");
    const from=loginActivityDate(params.get("from"),"start date"),to=loginActivityDate(params.get("to"),"end date");
    if(from!==null&&to!==null&&from>to)workspaceFail("Start date must be before the end date.");
    const page=Number(params.get("page")||1),limit=25;
    if(!Number.isSafeInteger(page)||page<1||page>100000)workspaceFail("Invalid page.");
    await ensureLoginActivitySchema(env);
    const where=`FROM edb_login_activity a LEFT JOIN users u ON u.id=a.user_id
      LEFT JOIN sessions s ON s.id=a.session_id AND s.user_id=a.user_id
      WHERE (?='' OR a.account_role=?) AND (?='' OR a.logged_in_at>=?)
        AND (?='' OR a.logged_in_at<?)
        AND (?='' OR instr(lower(COALESCE(u.name,'')),?)>0 OR instr(lower(COALESCE(u.email,'')),?)>0
          OR instr(lower(CASE WHEN u.phone LIKE 'edb-unassigned:%' THEN '' ELSE COALESCE(u.phone,'') END),?)>0
          OR instr(lower(a.user_id),?)>0)`;
    const start=from===null?"":new Date(from).toISOString(),end=to===null?"":new Date(to+86400000).toISOString();
    const args=[role,role,start,start,end,end,q,q,q,q,q],now=new Date().toISOString();
    const [summary,rows]=await Promise.all([
      env.DB.prepare(`SELECT COUNT(*) AS total,COUNT(DISTINCT a.user_id) AS accounts,
        COALESCE(SUM(CASE WHEN a.logged_out_at IS NULL AND s.id IS NOT NULL AND s.expires_at>? AND u.status='active' AND u.email_verified=1 THEN 1 ELSE 0 END),0) AS valid_sessions
        ${where}`).bind(now,...args).first(),
      env.DB.prepare(`SELECT a.user_id,a.account_role,a.logged_in_at,a.expires_at,a.device,a.browser,a.source,a.logged_out_at,
        u.name,u.email,u.phone,
        CASE WHEN a.logged_out_at IS NOT NULL THEN 'logged_out' WHEN s.id IS NOT NULL AND s.expires_at>? AND u.status='active' AND u.email_verified=1 THEN 'valid'
          WHEN a.expires_at<=? THEN 'expired' ELSE 'ended' END AS session_status
        ${where} ORDER BY a.logged_in_at DESC,a.session_id DESC LIMIT ? OFFSET ?`)
        .bind(now,now,...args,limit,(page-1)*limit).all()
    ]);
    return json({success:true,page,limit,total:Number(summary?.total||0),accounts:Number(summary?.accounts||0),
      valid_sessions:Number(summary?.valid_sessions||0),entries:(rows.results||[]).map(r=>({
        user_id:r.user_id,name:r.name||"Unknown account",email:r.email||"",phone:workspaceDisplayPhone(r.phone),
        role:r.account_role,logged_in_at:r.logged_in_at,expires_at:r.expires_at,device:r.device,browser:r.browser,
        source:r.source,logged_out_at:r.logged_out_at,session_status:r.session_status
      }))});
  }catch(e){
    if(e.workspaceStatus)return json({success:false,error:e.message},e.workspaceStatus);
    console.error("Login activity unavailable:",e.message);
    return json({success:false,error:"Unable to load login activity. Please try again."},500);
  }
}
async function logoutWithActivity(env,token){
  const hash=await sha256(token);
  try{
    await ensureLoginActivitySchema(env);
    await env.DB.batch([
      env.DB.prepare(`UPDATE edb_login_activity SET logged_out_at=COALESCE(logged_out_at,?)
        WHERE session_id IN (SELECT id FROM sessions WHERE token_hash=?)`).bind(new Date().toISOString(),hash),
      env.DB.prepare("DELETE FROM sessions WHERE token_hash=?").bind(hash)
    ]);
  }catch(e){
    // Never block logout solely because optional history archival failed.
    console.warn("Login history logout update skipped:",e.message);
    await env.DB.prepare("DELETE FROM sessions WHERE token_hash=?").bind(hash).run();
  }
}

// =====================================================
// AUTHENTICATE STUDENT SESSION
// =====================================================

async function authenticateUser(request, env) {
  const authorization = request.headers.get("Authorization") || "";

  const tokenMatch = authorization.match(/^Bearer\s+([a-f0-9]{64})$/i);
  const token = tokenMatch?.[1];

  if (!token) {
    return null;
  }

  const tokenHash = await sha256(token);

  const user = await env.DB.prepare(`
    SELECT
      users.id,
      users.name,
      users.email,
      users.phone,
      users.role,
      users.status,
      users.email_verified
    FROM sessions
    JOIN users ON users.id = sessions.user_id
    WHERE sessions.token_hash = ?
      AND sessions.expires_at > ?
    LIMIT 1
  `).bind(
    tokenHash,
    new Date().toISOString()
  ).first();

  if (
    !user ||
    user.status !== "active" ||
    user.email_verified !== 1
  ) {
    return null;
  }

  return user;
}

async function requireStudentAdmin(request, env) {
  const user = await authenticateUser(request, env);
  if (!user) return { error: json({ success: false, error: "Please login again." }, 401) };
  if (!["super_admin", "admin"].includes(user.role)) {
    return { error: json({ success: false, error: "Administrator permission required." }, 403) };
  }
  return { user };
}

async function requireSuperAdmin(request, env) {
  const user = await authenticateUser(request, env);
  if (!user) return { error: json({ success: false, error: "Please login again." }, 401) };
  if (user.role !== "super_admin") return { error: json({ success: false, error: "Super Admin permission required." }, 403) };
  return { user };
}

// =====================================================
// CREATE COURSE - ADMIN ONLY
// =====================================================

async function handleCreateCourse(request, env) {
  const user = await authenticateUser(request, env);

  if (!user) {
    return json({
      success: false,
      error: "Unauthorized. Please login again."
    }, 401);
  }

  if (!["super_admin", "admin"].includes(user.role)) {
    return json({
      success: false,
      error: "Administrator permission required."
    }, 403);
  }

  const data = await request.json();

  const name = String(data.name || "").trim();
  const description = String(data.description || "").trim();
  const fee = Number(data.fee);
  const thumbnailUrl = String(data.thumbnail_url || "").trim();
  const status = String(data.status || "draft").trim();

  if (!name) {
    return json({
      success: false,
      error: "Course name is required."
    }, 400);
  }

  if (
    !Number.isSafeInteger(fee) ||
    fee < 0
  ) {
    return json({
      success: false,
      error: "Enter a valid course fee."
    }, 400);
  }

  if (!["draft", "published"].includes(status)) {
    return json({
      success: false,
      error: "Invalid course status."
    }, 400);
  }

  if (thumbnailUrl) {
    try {
      const parsedUrl = new URL(thumbnailUrl);

      if (!["http:", "https:"].includes(parsedUrl.protocol)) {
        throw new Error("Invalid URL");
      }
    } catch {
      return json({
        success: false,
        error: "Enter a valid thumbnail URL."
      }, 400);
    }
  }

  const courseId = randomHex(16);

  await env.DB.prepare(`
    INSERT INTO courses (
      id,
      name,
      description,
      fee,
      thumbnail_url,
      status
    )
    VALUES (?, ?, ?, ?, ?, ?)
  `).bind(
    courseId,
    name,
    description || null,
    fee,
    thumbnailUrl || null,
    status
  ).run();

  return json({
    success: true,
    message: "Course created successfully.",
    course: {
      id: courseId,
      name,
      fee,
      status
    }
  }, 201);
}

async function handleGetCourses(request, env) {
  const user = await authenticateUser(request, env);

  if (!user) {
    return json({
      success: false,
      error: "Unauthorized. Please login again."
    }, 401);
  }

  if (!["super_admin", "admin"].includes(user.role)) {
    return json({
      success: false,
      error: "Administrator permission required."
    }, 403);
  }

  const result = await env.DB.prepare(`
    SELECT
      id,
      name,
      description,
      fee,
      thumbnail_url,
      qr_image_url,
      status,
      created_at
    FROM courses
    ORDER BY created_at DESC
  `).all();

  return json({
    success: true,
    courses: result.results || []
  });
}

// =====================================================
// UPLOAD COURSE PAYMENT QR TO GOOGLE DRIVE
// =====================================================
async function handleUploadCourseQR(request, env, courseId) {
  const user = await authenticateUser(request, env);
  if (!user) return json({ success: false, error: "Unauthorized. Please login again." }, 401);
  if (!["super_admin", "admin"].includes(user.role)) {
    return json({ success: false, error: "Administrator permission required." }, 403);
  }
  if (!env.GOOGLE_QR_UPLOAD_URL || !env.GOOGLE_QR_UPLOAD_SECRET) {
    return json({ success: false, error: "Google Drive QR upload is not configured in Cloudflare." }, 500);
  }
  const course = await env.DB.prepare("SELECT id, fee FROM courses WHERE id = ?").bind(courseId).first();
  if (!course) return json({ success: false, error: "Course not found." }, 404);
  if (Number(course.fee) <= 0) return json({ success: false, error: "Free courses do not require a payment QR." }, 400);

  let data;
  try { data = await request.json(); }
  catch { return json({ success: false, error: "Invalid upload request." }, 400); }

  const fileName = String(data.fileName || "").trim().slice(0, 100);
  const mimeType = String(data.mimeType || "").trim().toLowerCase();
  const base64 = String(data.base64 || "").trim();
  if (!fileName || !base64 || !["image/png", "image/jpeg", "image/webp"].includes(mimeType)) {
    return json({ success: false, error: "Choose a PNG, JPG or WebP QR image." }, 400);
  }
  if (base64.length > 7_000_000) return json({ success: false, error: "QR image is too large. Maximum size is 5 MB." }, 413);

  let driveResponse;
  try {
    driveResponse = await fetch(env.GOOGLE_QR_UPLOAD_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        secret: env.GOOGLE_QR_UPLOAD_SECRET,
        fileName: `course-${courseId}-${fileName}`,
        mimeType,
        base64
      })
    });
  } catch (error) {
    console.error("Google Drive upload request failed:", error?.message || error);
    return json({ success: false, error: "Could not connect to Google Drive. Please try again." }, 502);
  }

  let driveResult;
  try { driveResult = await driveResponse.json(); }
  catch { driveResult = null; }
  if (!driveResponse.ok || !driveResult?.success || !driveResult?.accessUrl) {
    console.error("Google Drive upload rejected:", driveResponse.status, driveResult?.error || "Unknown response");
    return json({ success: false, error: driveResult?.error || "Google Drive upload failed." }, 502);
  }

  let accessUrl;
  try {
    accessUrl = new URL(driveResult.accessUrl);
    if (accessUrl.hostname !== "drive.google.com" || accessUrl.protocol !== "https:") throw new Error("Invalid Drive URL");
  } catch {
    return json({ success: false, error: "Google Drive returned an invalid access link." }, 502);
  }

  await env.DB.prepare("UPDATE courses SET qr_image_url = ? WHERE id = ?")
    .bind(accessUrl.toString(), courseId).run();

  return json({ success: true, message: "Payment QR uploaded successfully.", qr_image_url: accessUrl.toString() });
}

// =====================================================
// UPDATE COURSE - ADMIN ONLY
// =====================================================

async function handleUpdateCourse(request, env, courseId) {
  const user = await authenticateUser(request, env);

  if (!user) {
    return json({
      success: false,
      error: "Unauthorized. Please login again."
    }, 401);
  }

  if (!["super_admin", "admin"].includes(user.role)) {
    return json({
      success: false,
      error: "Administrator permission required."
    }, 403);
  }

  const existing = await env.DB.prepare(
    "SELECT id FROM courses WHERE id = ?"
  ).bind(courseId).first();

  if (!existing) {
    return json({
      success: false,
      error: "Course not found."
    }, 404);
  }

  const data = await request.json();

  const name = String(data.name || "").trim();
  const description = String(data.description || "").trim();
  const fee = Number(data.fee);
  const thumbnailUrl = String(data.thumbnail_url || "").trim();
  const status = String(data.status || "").trim();

  if (!name) {
    return json({
      success: false,
      error: "Course name is required."
    }, 400);
  }

  if (!Number.isSafeInteger(fee) || fee < 0) {
    return json({
      success: false,
      error: "Enter a valid course fee."
    }, 400);
  }

  if (!["draft", "published"].includes(status)) {
    return json({
      success: false,
      error: "Invalid course status."
    }, 400);
  }

  if (thumbnailUrl) {
    try {
      const parsedUrl = new URL(thumbnailUrl);

      if (!["http:", "https:"].includes(parsedUrl.protocol)) {
        throw new Error("Invalid URL");
      }
    } catch {
      return json({
        success: false,
        error: "Enter a valid thumbnail URL."
      }, 400);
    }
  }

  await env.DB.prepare(`
    UPDATE courses
    SET
      name = ?,
      description = ?,
      fee = ?,
      thumbnail_url = ?,
      status = ?
    WHERE id = ?
  `).bind(
    name,
    description || null,
    fee,
    thumbnailUrl || null,
    status,
    courseId
  ).run();

  const metaTable = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='edb_workspace_courses'").first();
  if(metaTable) await env.DB.prepare("UPDATE edb_workspace_courses SET archived=0 WHERE course_id=?").bind(courseId).run();
  return json({
    success: true,
    message: "Course updated successfully."
  });
}

// =====================================================
// DELETE COURSE - ADMIN ONLY
// =====================================================

async function handleDeleteCourse(request, env, courseId) {
  const user = await authenticateUser(request, env);

  if (!user) {
    return json({
      success: false,
      error: "Unauthorized. Please login again."
    }, 401);
  }

  if (!["super_admin", "admin"].includes(user.role)) {
    return json({
      success: false,
      error: "Administrator permission required."
    }, 403);
  }

  const course = await env.DB.prepare(
    "SELECT id FROM courses WHERE id = ?"
  ).bind(courseId).first();

  if (!course) {
    return json({
      success: false,
      error: "Course not found."
    }, 404);
  }

  await ensureWorkspaceSchema(env);
  return await workspaceDeleteCourse(env,user,courseId);
}

// =====================================================
// MOCK TEST API - STUDENT + ADMIN
// =====================================================

async function handleGetMockTests(request, env) {
  const user = await authenticateUser(request, env);
  if (!user) return json({ success: false, error: "Please login to view mock tests." }, 401);
  const result = await env.DB.prepare(`
    SELECT mt.id, mt.title, mt.duration_minutes, mt.total_marks,
           COUNT(q.id) AS question_count
    FROM mock_tests mt LEFT JOIN questions q ON q.test_id = mt.id
    WHERE mt.status = 'published'
    GROUP BY mt.id, mt.title, mt.duration_minutes, mt.total_marks
    ORDER BY mt.rowid DESC
  `).all();
  const topics = await env.DB.prepare(`
    SELECT topic, COUNT(*) AS question_count
    FROM questions WHERE test_id IN (SELECT id FROM mock_tests WHERE status='published')
      AND topic IS NOT NULL AND topic <> '' GROUP BY topic ORDER BY topic
  `).all();
  return json({ success: true, tests: result.results || [], topics: topics.results || [] });
}

async function handleStartMockTest(request, env, testId) {
  const user = await authenticateUser(request, env);
  if (!user) return json({ success: false, error: "Please login to start the test." }, 401);
  const test = await env.DB.prepare(`SELECT id, title, duration_minutes, total_marks FROM mock_tests WHERE id=? AND status='published'`).bind(testId).first();
  if (!test) return json({ success:false, error:"Mock test not found or not published." },404);
  let body={}; try { body=await request.json(); } catch {}
  const topics=Array.isArray(body.topics) ? [...new Set(body.topics.map(x=>String(x)))] : [];
  let sql=`SELECT id, question, option_a, option_b, option_c, option_d, marks, sort_order, topic FROM questions WHERE test_id = ?`;
  const binds=[testId];
  if (topics.length) { sql += ` AND topic IN (${topics.map(()=>'?').join(',')})`; binds.push(...topics); }
  sql += ` ORDER BY sort_order ASC, id ASC`;
  const qr=await env.DB.prepare(sql).bind(...binds).all();
  const bank=qr.results||[];
  if(!bank.length) return json({success:false,error:"No questions found for the selected topic(s)."},409);
  const durationSeconds=Math.max(1,Math.round((bank.length/100)*Number(test.duration_minutes||60)*60));
  const totalMarks=bank.reduce((n,q)=>n+Number(q.marks||1),0);
  const attemptId=randomHex(16), ids=bank.map(q=>q.id);
  await env.DB.prepare(`INSERT INTO test_attempts (id,student_id,test_id,status,selected_question_ids,duration_seconds) VALUES (?,?,?,'in_progress',?,?)`)
    .bind(attemptId,user.id,testId,JSON.stringify(ids),durationSeconds).run();
  return json({success:true,attempt:{id:attemptId,test_id:testId},test:{id:test.id,title:test.title,duration_minutes:Math.ceil(durationSeconds/60),duration_seconds:durationSeconds,total_marks:totalMarks,question_count:bank.length,topics},questions:bank.map(q=>({id:q.id,question:q.question,options:[q.option_a,q.option_b,q.option_c,q.option_d],marks:Number(q.marks||1),topic:q.topic}))});
}

async function sendMockTestResultEmail(env, user, test, result, review) {
  if (!env.BREVO_API_KEY || !user.email) return false;

  const rows = review.map((q, i) => `
    <section style="padding:12px 0;border-bottom:1px solid #e2e8f0">
      <p><b>Q${i + 1}. ${escapeHtml(q.question)}</b></p>
      <p>Your answer: ${escapeHtml(q.selected_answer || "Not answered")}</p>
      <p style="color:#15803d"><b>Correct answer: ${escapeHtml(q.correct_answer)}</b></p>
      <p>Explanation: ${escapeHtml(q.explanation || "No explanation available.")}</p>
    </section>
  `).join("");

  const response = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: {
      "accept": "application/json",
      "content-type": "application/json",
      "api-key": env.BREVO_API_KEY
    },
    body: JSON.stringify({
      sender: { name: "Exam Decode Bangla", email: "theexamdecode@gmail.com" },
      to: [{ email: user.email, name: user.name }],
      subject: `Mock Test Result: ${test.title}`,
      htmlContent: `
        <div style="font-family:Arial,sans-serif;max-width:700px;margin:auto;color:#0f172a">
          <h2>Exam Decode Bangla</h2>
          <h3>${escapeHtml(test.title)}</h3>
          <p>Dear ${escapeHtml(user.name)}, your test result is ready.</p>
          <p><b>Score:</b> ${escapeHtml(result.marks_obtained)} / ${escapeHtml(result.total_marks)}</p>
          <p><b>Correct:</b> ${escapeHtml(result.correct_count)} &nbsp; <b>Wrong:</b> ${escapeHtml(result.wrong_count)} &nbsp; <b>Skipped:</b> ${escapeHtml(result.skipped_count)}</p>
          <h3>Answer Key & Explanations</h3>
          ${rows}
        </div>`
    })
  });
  return response.ok;
}

async function handleSubmitMockTest(request, env, attemptId) {
  const user = await authenticateUser(request, env);
  if (!user) return json({ success:false, error:"Please login to submit the test." },401);
  const attempt=await env.DB.prepare(`SELECT a.id,a.student_id,a.test_id,a.status,a.selected_question_ids,a.duration_seconds,mt.title FROM test_attempts a JOIN mock_tests mt ON mt.id=a.test_id WHERE a.id=? AND a.student_id=?`).bind(attemptId,user.id).first();
  if(!attempt) return json({success:false,error:"Test attempt not found."},404);
  if(attempt.status!=='in_progress') return json({success:false,error:"This attempt has already been submitted."},409);
  let body={}; try{body=await request.json()}catch{}
  const answers=body.answers&&typeof body.answers==='object'?body.answers:{};
  let ids=[]; try{ids=JSON.parse(attempt.selected_question_ids||'[]')}catch{}
  if(!Array.isArray(ids)||!ids.length) return json({success:false,error:"Attempt question selection is missing."},409);
  const placeholders=ids.map(()=>'?').join(',');
  const br=await env.DB.prepare(`SELECT id,question,option_a,option_b,option_c,option_d,correct_answer,explanation,marks FROM questions WHERE test_id=? AND id IN (${placeholders}) ORDER BY sort_order ASC,id ASC`).bind(attempt.test_id,...ids).all();
  const bank=br.results||[]; if(bank.length!==ids.length) return json({success:false,error:"Some selected questions are no longer available."},409);
  let correct=0,wrong=0,skipped=0,score=0,totalMarks=0; const review=[],statements=[];
  for(const q of bank){const raw=answers[q.id],selected=raw==null||raw===''?null:String(raw).toUpperCase(),key=String(q.correct_answer).toUpperCase(),marks=Number(q.marks||1);totalMarks+=marks;let status='skipped';if(!selected)skipped++;else if(selected===key){correct++;score+=marks;status='correct'}else{wrong++;score-=marks*.25;status='wrong'}
    statements.push(env.DB.prepare(`INSERT INTO test_answers (id,attempt_id,question_id,selected_answer) VALUES (?,?,?,?)`).bind(randomHex(16),attemptId,q.id,selected));
    const options={A:q.option_a,B:q.option_b,C:q.option_c,D:q.option_d};review.push({id:q.id,question:q.question,options,selected_answer:selected,selected_text:selected?options[selected]:null,correct_answer:key,correct_text:options[key]||key,explanation:q.explanation||'',status,marks});}
  score=Number(score.toFixed(2));const resultId=randomHex(16);
  statements.push(env.DB.prepare(`UPDATE test_attempts SET status='submitted',submitted_at=CURRENT_TIMESTAMP WHERE id=? AND student_id=? AND status='in_progress'`).bind(attemptId,user.id));
  statements.push(env.DB.prepare(`INSERT INTO results (id,attempt_id,student_id,test_id,marks_obtained,total_marks,correct_count,wrong_count) VALUES (?,?,?,?,?,?,?,?)`).bind(resultId,attemptId,user.id,attempt.test_id,score,totalMarks,correct,wrong));
  await env.DB.batch(statements);
  const result={id:resultId,marks_obtained:score,total_marks:totalMarks,correct_count:correct,wrong_count:wrong,skipped_count:skipped,accuracy:correct+wrong?Number((correct/(correct+wrong)*100).toFixed(2)):0};
  let emailSent=false;try{emailSent=await sendMockTestResultEmail(env,user,attempt,result,review)}catch(error){console.error('Mock test result email failed:',error?.message||error)}
  return json({success:true,test:{id:attempt.test_id,title:attempt.title},result,review,email_sent:emailSent});
}

// =====================================================
// VIDEO COURSE API - ADMIN + ENROLLED STUDENTS
// =====================================================

function getYouTubeVideoId(input) {
  const raw = String(input || "").trim();
  if (!raw || raw.length > 2048) return null;
  if (/^[A-Za-z0-9_-]{11}$/.test(raw)) return raw;
  if (/^drive:[A-Za-z0-9_-]{10,128}$/.test(raw)) return raw;

  try {
    const url = new URL(raw);
    const host = url.hostname.toLowerCase().replace(/^www\./, "");
    if (["drive.google.com", "docs.google.com"].includes(host)) {
      const match = url.pathname.match(/\/file\/d\/([A-Za-z0-9_-]+)/);
      const driveId = match ? match[1] : (url.searchParams.get("id") || "");
      return /^[A-Za-z0-9_-]{10,}$/.test(driveId) ? "drive:" + driveId : null;
    }
    let id = "";
    if (host === "youtu.be") id = url.pathname.split("/").filter(Boolean)[0] || "";
    else if (["youtube.com", "m.youtube.com", "youtube-nocookie.com"].includes(host)) {
      if (url.pathname === "/watch") id = url.searchParams.get("v") || "";
      else {
        const parts = url.pathname.split("/").filter(Boolean);
        if (["embed", "shorts", "live"].includes(parts[0])) id = parts[1] || "";
      }
    }
    return /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

function getLessonEmbedUrl(videoId) {
  const value = String(videoId || "");
  if (value.startsWith("drive:")) {
    const id = value.slice(6);
    return "https://drive.google.com/file/d/" + encodeURIComponent(id) + "/preview";
  }
  return "https://www.youtube-nocookie.com/embed/" + encodeURIComponent(value) + "?rel=0";
}

async function requireVideoAdmin(request, env) {
  const user = await authenticateUser(request, env);
  if (!user) return { error: json({ success: false, error: "Please login again." }, 401) };
  if (!["super_admin", "admin"].includes(user.role)) {
    return { error: json({ success: false, error: "Administrator permission required." }, 403) };
  }
  return { user };
}

// Course library: existing modules are folders and lessons remain the source
// of truth for videos/progress. New uploaded binaries live in private Google Drive.
const courseAssetSchema = new WeakMap();
async function ensureCourseAssetSchema(env) {
  let task=courseAssetSchema.get(env.DB);
  if(!task){
    task=env.DB.batch([
      env.DB.prepare(`CREATE TABLE IF NOT EXISTS edb_course_assets (
        id TEXT PRIMARY KEY, course_id TEXT NOT NULL, module_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN ('video','material')),
        source TEXT NOT NULL CHECK(source IN ('r2','drive')),
        title TEXT NOT NULL, file_name TEXT NOT NULL DEFAULT '', mime_type TEXT NOT NULL DEFAULT '',
        size_bytes INTEGER NOT NULL DEFAULT 0, storage_key TEXT, external_url TEXT,
        status TEXT NOT NULL CHECK(status IN ('draft','published')),
        sort_order INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL,
        FOREIGN KEY(module_id) REFERENCES modules(id) ON DELETE RESTRICT, FOREIGN KEY(course_id) REFERENCES courses(id) ON DELETE RESTRICT
      )`),
      env.DB.prepare("CREATE INDEX IF NOT EXISTS idx_edb_course_assets_module ON edb_course_assets(module_id,kind,status)")
    ]).catch(e=>{courseAssetSchema.delete(env.DB);throw e;});
    courseAssetSchema.set(env.DB,task);
  }
  await task;
}
// Scheduled content is stored as small UTC timestamps, never as copies of media.
// Both asset kinds use the same logical ID as the student-facing content.
const courseScheduleSchema=new WeakMap();
async function ensureCourseScheduleSchema(env){
  let task=courseScheduleSchema.get(env.DB);
  if(!task){
    task=env.DB.prepare(`CREATE TABLE IF NOT EXISTS edb_course_content_schedule (
      kind TEXT NOT NULL CHECK(kind IN ('video','material')),
      content_id TEXT NOT NULL,
      publish_at INTEGER NOT NULL CHECK(publish_at>0),
      PRIMARY KEY(kind,content_id)
    )`).run().catch(e=>{courseScheduleSchema.delete(env.DB);throw e});
    courseScheduleSchema.set(env.DB,task);
  }
  await task;
}
function courseReleasePlan(rawStatus,publishAt){
  const status=String(rawStatus||"draft").trim();
  if(status==="scheduled"){
    if(typeof publishAt!=="string"||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(publishAt))
      courseFileError("Choose a valid publish date and time (IST).");
    const ms=Date.parse(publishAt);
    if(!Number.isSafeInteger(ms)||new Date(ms).toISOString()!==publishAt.replace(/Z$/,publishAt.includes(".")?"Z":".000Z")||
       ms<=Date.now()||ms>=Date.UTC(2101,0,1))
      courseFileError("Choose a future publish date and time (IST), up to 2100.");
    // Keep the original row draft as a fail-closed sentinel. The schedule
    // overrides visibility only in this updated backend; rolling back to an
    // older API cannot prematurely expose a newly scheduled item.
    return {status:"draft",publish_at:ms};
  }
  if(!["draft","published"].includes(status))courseFileError("Select draft, publish now or schedule.");
  if(publishAt!==undefined&&publishAt!==null&&publishAt!=="")courseFileError("Use Schedule to set a publish time.");
  // A legacy admin client that omits the new field must NOT accidentally
  // release an existing scheduled item. Explicit null means publish now.
  return {status,publish_at:status==="published"&&publishAt===undefined?undefined:null};
}
function courseScheduleStatement(env,kind,id,publishAt){
  if(publishAt===undefined)return null;
  if(publishAt===null)return env.DB.prepare("DELETE FROM edb_course_content_schedule WHERE kind=? AND content_id=?").bind(kind,id);
  return env.DB.prepare(`INSERT INTO edb_course_content_schedule(kind,content_id,publish_at) VALUES (?,?,?)
    ON CONFLICT(kind,content_id) DO UPDATE SET publish_at=excluded.publish_at`).bind(kind,id,publishAt);
}
function courseScheduleInfo(row,now=Date.now()){
  const ms=row.publish_at==null?null:Number(row.publish_at);
  return {publish_at:ms===null?null:new Date(ms).toISOString(),release_state:ms!==null?(ms>now?"scheduled":"published"):row.status==="published"?"published":"draft"};
}
function courseFileError(message,status=400){const e=Error(message);e.courseStatus=status;throw e;}
function courseFileTitle(value){const title=String(value||"").trim();if(!title||title.length>200)courseFileError("Enter a title (1–200 characters).");return title;}
function courseFileOrder(value){const n=Number(value||0);if(!Number.isSafeInteger(n)||n<0||n>1000000)courseFileError("Enter a valid display order.");return n;}
function courseDriveFile(value){
  try{const url=new URL(String(value||"").trim());if(url.protocol!=="https:"||url.hostname!=="drive.google.com"||url.username||url.password)return null;
    const id=url.pathname.match(/^\/file\/d\/([A-Za-z0-9_-]{10,128})(?:\/|$)/)?.[1]||url.searchParams.get("id");
    return /^[A-Za-z0-9_-]{10,128}$/.test(id||"")?"https://drive.google.com/file/d/"+encodeURIComponent(id)+"/view":null;
  }catch{return null;}
}
function courseAssetPublic(asset,admin=false){const privateDrive=!!driveStoredId(asset);return {id:asset.id,module_id:asset.module_id,title:asset.title,source:privateDrive?"drive_private":asset.source,file_name:asset.file_name,
  mime_type:asset.mime_type,size_bytes:Number(asset.size_bytes)||0,status:admin?asset.status:"published",sort_order:asset.sort_order,
  ...(admin?courseScheduleInfo(asset):{}),url:asset.source==="drive"&&!privateDrive?asset.external_url:"/api/course-media/file/"+encodeURIComponent(asset.id)};}
async function getCourseFolder(env,moduleId){const m=await env.DB.prepare("SELECT id,course_id,title FROM modules WHERE id=?").bind(moduleId).first();
  if(!m)courseFileError("Folder not found.",404);return m;}
function courseFileReply(error){if(error.courseStatus||error.workspaceStatus)return json({success:false,error:error.message},error.courseStatus||error.workspaceStatus);
  console.error("Course library error:",error.message);return json({success:false,error:"Could not complete the course library operation."},500);}
async function handleAdminCourseLibrary(request,env,courseId){
  const auth=await requireVideoAdmin(request,env);if(auth.error)return auth.error;
  if(request.method!=="GET")return json({success:false,error:"Method not allowed."},405);
  try{
    await ensureCourseAssetSchema(env);await ensureCourseScheduleSchema(env);
    const course=await env.DB.prepare("SELECT id,name,status,description,fee FROM courses WHERE id=?").bind(courseId).first();
    if(!course)courseFileError("Course not found.",404);
    const [folders,lessons,files]=await Promise.all([
      env.DB.prepare("SELECT id,course_id,title,sort_order FROM modules WHERE course_id=? ORDER BY sort_order,rowid").bind(courseId).all(),
      env.DB.prepare("SELECT l.*,s.publish_at FROM lessons l JOIN modules m ON m.id=l.module_id LEFT JOIN edb_course_content_schedule s ON s.kind='video' AND s.content_id=l.id WHERE m.course_id=? ORDER BY l.sort_order,l.rowid").bind(courseId).all(),
      env.DB.prepare("SELECT a.*,s.publish_at FROM edb_course_assets a LEFT JOIN edb_course_content_schedule s ON s.kind='material' AND s.content_id=a.id WHERE a.course_id=? AND a.kind='material' ORDER BY a.sort_order,a.created_at,a.id").bind(courseId).all()
    ]);
    const byId=new Map((folders.results||[]).map(m=>[m.id,{...m,lessons:[],materials:[]}]));
    for(const l of lessons.results||[])byId.get(l.module_id)?.lessons.push({id:l.id,module_id:l.module_id,title:l.title,youtube_video_id:l.youtube_video_id,duration:l.duration,sort_order:l.sort_order,status:l.status,...courseScheduleInfo(l)});
    for(const a of files.results||[])byId.get(a.module_id)?.materials.push(courseAssetPublic(a,true));
    return json({success:true,course,schedule_api_version:"2027-01-02.2",upload_enabled:courseDriveConfigured(env),upload_provider:"google_drive",modules:[...byId.values()]});
  }catch(e){return courseFileReply(e);}
}
const COURSE_FILE_TYPES={
  mp4:{mime:"video/mp4",kind:"video"},webm:{mime:"video/webm",kind:"video"},
  pdf:{mime:"application/pdf",kind:"material"},txt:{mime:"text/plain",kind:"material"},
  docx:{mime:"application/vnd.openxmlformats-officedocument.wordprocessingml.document",kind:"material"},
  pptx:{mime:"application/vnd.openxmlformats-officedocument.presentationml.presentation",kind:"material"}
};
// Private course uploads use the owner's Google Drive via a server-side,
// per-file OAuth grant. QR upload continues to use its existing integration.
// A dedicated Apps Script project supplies a short-lived per-file access
// token to this backend only, authenticated with signed one-time requests.
// No Cloud Console OAuth client or refresh token is required.
let courseDriveTokenCache=null;
const DRIVE_API="https://www.googleapis.com/drive/v3";
const EDB_DRIVE_BRIDGE_VERSION="edb-drive-v1";
function courseDriveBridgeURL(env){
  try{const u=new URL(String(env.GOOGLE_COURSE_DRIVE_SCRIPT_URL||""));
    if(u.protocol==="https:"&&u.hostname==="script.google.com"&&!u.username&&!u.password&&!u.port&&!u.search&&!u.hash&&/^\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(u.pathname))return u.toString();
  }catch{}
  return null;
}
function courseDriveConfigured(env){return !!(courseDriveBridgeURL(env)&&/^[a-f0-9]{64}$/.test(String(env.GOOGLE_COURSE_DRIVE_SCRIPT_SECRET||"")));}
function validDriveId(id){return typeof id==="string"&&/^[A-Za-z0-9_-]{10,128}$/.test(id);}
function privateCourseVideo(marker){return /^(?:r2|gdrive):[a-f0-9]+$/i.test(String(marker||""));}
function driveStoredId(asset){const key=String(asset.storage_key||"");return key.startsWith("gdrive:")&&validDriveId(key.slice(7))?key.slice(7):null;}
function forgetCourseDriveToken(){courseDriveTokenCache=null;}
function driveDiagnosticFailure(code,message,status=502){
  const e=Error(message);e.courseStatus=status;e.driveCode=code;throw e;
}
async function courseDriveToken(env){
  if(!courseDriveBridgeURL(env))driveDiagnosticFailure("DRIVE-01","GOOGLE_COURSE_DRIVE_SCRIPT_URL must be the original https://script.google.com/macros/s/.../exec deployment URL, not the redirected googleusercontent URL.",503);
  if(!/^[a-f0-9]{64}$/.test(String(env.GOOGLE_COURSE_DRIVE_SCRIPT_SECRET||"")))driveDiagnosticFailure("DRIVE-02","GOOGLE_COURSE_DRIVE_SCRIPT_SECRET must contain the 64-character value from Apps Script Script Properties (COURSE_DRIVE_BRIDGE_SECRET), not the property name.",503);
  const url=courseDriveBridgeURL(env),secret=String(env.GOOGLE_COURSE_DRIVE_SCRIPT_SECRET);
  const config=url+"\n"+secret;
  if(courseDriveTokenCache?.config===config&&courseDriveTokenCache.expires>Date.now()+5000)return courseDriveTokenCache.token;
  const timestamp=Math.floor(Date.now()/1000),nonce=randomHex(16),encoder=new TextEncoder();
  const key=await crypto.subtle.importKey("raw",encoder.encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  const mac=await crypto.subtle.sign("HMAC",key,encoder.encode(EDB_DRIVE_BRIDGE_VERSION+"\n"+timestamp+"\n"+nonce));
  const signature=Array.from(new Uint8Array(mac),b=>b.toString(16).padStart(2,"0")).join("");
  let res;
  try{
    res=await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:"authorize",version:EDB_DRIVE_BRIDGE_VERSION,timestamp,nonce,signature}),redirect:"manual"});
  }catch{driveDiagnosticFailure("DRIVE-03","Cloudflare could not reach the Apps Script Web App POST endpoint. Check the original /exec URL and redeploy.");}
  // Apps Script ContentService uses a one-time content URL. Cloudflare
  // projects with older compatibility dates do not support redirect:"error"
  // unless the fetch_redirect_error flag is enabled. Use validated manual
  // redirects for BOTH requests; do not require any runtime flag change.
  let currentURL=url;
  for(let hop=0;[301,302,303,307,308].includes(res.status);hop++){
    if(hop>=5)driveDiagnosticFailure("DRIVE-04","Apps Script returned too many redirects.");
    const location=res.headers.get("Location");
    let next;
    try{if(!location)throw Error("Missing redirect");next=new URL(location,currentURL);}
    catch{driveDiagnosticFailure("DRIVE-04","Apps Script returned an invalid redirect.");}
    if(next.hostname==="accounts.google.com")driveDiagnosticFailure("DRIVE-05","Apps Script requires sign-in. Deploy as Me, Who has access: Anyone, and use the /exec URL.");
    if((hop===0&&![301,302,303].includes(res.status))||next.protocol!=="https:"||next.hostname!=="script.googleusercontent.com"||next.username||next.password||next.port)driveDiagnosticFailure("DRIVE-04","Apps Script returned an unexpected redirect. Verify the deployed Web App URL and access settings.");
    // A GET only: never forward the signed POST body, authentication,
    // cookies, or credentials to the one-time content host.
    currentURL=next.toString();
    try{res=await fetch(currentURL,{method:"GET",redirect:"manual",headers:{"Accept":"application/json","Cache-Control":"no-store"}});}
    catch{driveDiagnosticFailure("DRIVE-06","Cloudflare could not retrieve the Apps Script response with validated manual redirects (hop "+(hop+1)+").");}
  }
  if(!res.ok)driveDiagnosticFailure("DRIVE-07","Apps Script returned HTTP "+res.status+". Check Apps Script > Executions for a failed doPost execution.");
  const data=await res.json().catch(()=>null);
  if(!data)driveDiagnosticFailure("DRIVE-08","Apps Script returned a non-JSON page. Check the deployed Apps Script URL and authorization.");
  if(!data.success){
    if(data.error==="Unauthorized connector request.")driveDiagnosticFailure("DRIVE-09","Apps Script rejected the signed request. Re-copy the COURSE_DRIVE_BRIDGE_SECRET value from the SAME Apps Script project to the Cloudflare Production secret, then redeploy.");
    if(data.error==="Connector busy. Retry shortly.")driveDiagnosticFailure("DRIVE-10","Apps Script connector is busy. Retry in a few seconds.");
    driveDiagnosticFailure("DRIVE-11","Apps Script could not issue Drive authorization. Run setupCourseDrive in the same project, verify permissions, then update the Web App deployment.");
  }
  if(data.nonce!==nonce||typeof data.access_token!=="string"||data.access_token.length<20||data.access_token.length>4096||/[\x00-\x20\x7f]/.test(data.access_token))driveDiagnosticFailure("DRIVE-12","Apps Script returned an unexpected authorization response. Make sure the matching connector Code.gs was deployed.");
  courseDriveTokenCache={config,token:data.access_token,expires:Date.now()+Math.min(90,Math.max(10,Number(data.cache_seconds)||60))*1000};
  return data.access_token;
}
async function courseDriveRequest(env,url,options={}){
  const target=new URL(url);
  if(target.protocol!=="https:"||target.hostname!=="www.googleapis.com"||target.username||target.password)courseFileError("Invalid Drive API destination.",502);
  let token=await courseDriveToken(env),res;
  try{res=await fetch(target.toString(),{...options,headers:{Authorization:"Bearer "+token,...(options.headers||{})},redirect:"manual"});}catch{courseFileError("Could not connect to Google Drive. Try again.",502);}
  if(res.status===401){
    forgetCourseDriveToken();
    // Only repeat safe reads. A write may have already started.
    if(!options.method||options.method==="GET"||options.method==="HEAD"){
      token=await courseDriveToken(env);
      try{res=await fetch(target.toString(),{...options,headers:{Authorization:"Bearer "+token,...(options.headers||{})},redirect:"manual"});}catch{courseFileError("Could not connect to Google Drive. Try again.",502);}
    }
  }
  return res;
}
async function courseDriveJSON(env,url,options={}){
  const res=await courseDriveRequest(env,url,options),data=await res.json().catch(()=>null);
  if(!res.ok||!data){
    const reason=String(data?.error?.errors?.[0]?.reason||"");
    if(res.status===403&&["accessNotConfigured","serviceDisabled"].includes(reason))driveDiagnosticFailure("DRIVE-13","Drive API is not enabled for the Apps Script project. Verify the Drive v3 Advanced Service in appsscript.json, keep the default project, run setupCourseDrive, and update deployment.");
    if(res.status===403&&["insufficientPermissions","insufficientFilePermissions","forbidden"].includes(reason))driveDiagnosticFailure("DRIVE-14","Drive permission was denied. Confirm the drive.file scope and rerun setupCourseDrive with the owner account.");
    if(res.status===401)driveDiagnosticFailure("DRIVE-15","Drive rejected the temporary authorization token. Update the Apps Script deployment and reauthorize setupCourseDrive.");
    if(res.status===403)driveDiagnosticFailure("DRIVE-16","Google Drive denied the request (403). Check permission, API activation and account limits.");
    if(res.status===429)driveDiagnosticFailure("DRIVE-17","Google Drive request quota reached. Retry later.");
    driveDiagnosticFailure("DRIVE-18","Google Drive API returned HTTP "+res.status+".");
  }
  return data;
}
async function courseDriveEnsureFolder(env,key,name,parent=null){
  // Keys consist only of constants and D1-generated hexadecimal IDs.
  if(!/^[A-Za-z0-9:_-]{1,128}$/.test(key)||parent&&!validDriveId(parent))courseFileError("Invalid Drive folder reference.",500);
  const query="trashed = false and mimeType = 'application/vnd.google-apps.folder' and appProperties has { key='edbFolderKey' and value='"+key+"' }"+(parent?" and '"+parent+"' in parents":" and 'root' in parents");
  const url=DRIVE_API+"/files?"+new URLSearchParams({q:query,spaces:"drive",fields:"files(id,name)",pageSize:"1"});
  const list=await courseDriveJSON(env,url);
  if(validDriveId(list.files?.[0]?.id))return list.files[0].id;
  const metadata={name:String(name).slice(0,180),mimeType:"application/vnd.google-apps.folder",appProperties:{edbFolderKey:key},...(parent?{parents:[parent]}:{parents:["root"]})};
  const folder=await courseDriveJSON(env,DRIVE_API+"/files?fields=id",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(metadata)});
  if(!validDriveId(folder.id))courseFileError("Drive did not return a valid folder.",502);
  return folder.id;
}
async function courseDriveFolderForModule(env,module){
  const course=await env.DB.prepare("SELECT id,name FROM courses WHERE id=?").bind(module.course_id).first();
  if(!course)courseFileError("Course not found.",404);
  const root=await courseDriveEnsureFolder(env,"root","Exam Decode Bangla - Course Content");
  const parent=await courseDriveEnsureFolder(env,"course:"+course.id,course.name+" ["+course.id.slice(0,8)+"]",root);
  return courseDriveEnsureFolder(env,"module:"+module.id,module.title+" ["+module.id.slice(0,8)+"]",parent);
}
async function handleCourseDriveCheck(request,env){
  const auth=await requireVideoAdmin(request,env);if(auth.error)return auth.error;
  if(request.method!=="GET")return json({success:false,error:"Method not allowed."},405);
  try{
    // Always validate a fresh authorization for an explicit connection test.
    forgetCourseDriveToken();
    await courseDriveJSON(env,DRIVE_API+"/files?"+new URLSearchParams({pageSize:"1",fields:"files(id)",q:"trashed = false",spaces:"drive"}));
    return json({success:true,message:"Google Drive connection verified. New uploads remain private.",diagnostic:"DRIVE-OK"});
  }catch(e){
    const code=e.driveCode||"DRIVE-19";
    const message=e.driveCode?e.message:"Backend could not complete the Drive connection check. Check Cloudflare Functions logs.";
    console.warn("Course Drive diagnostic:",code);
    // A diagnostic outcome is not an infrastructure error: send 200 with
    // success:false so a gateway cannot replace the actionable JSON with
    // an opaque 502 HTML page. Authentication still returns 401/403 normally.
    return json({success:false,error:code+" — "+message,diagnostic:code});
  }
}
async function courseDriveUpload(env,request,folderId,filename,type,size,assetId){
  const url="https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,size,mimeType";
  const init=await courseDriveRequest(env,url,{method:"POST",headers:{"Content-Type":"application/json","X-Upload-Content-Type":type.mime,"X-Upload-Content-Length":String(size)},body:JSON.stringify({name:filename,parents:[folderId],mimeType:type.mime,appProperties:{edbAssetId:assetId}})});
  if(!init.ok)courseFileError(init.status===403?"Google Drive refused the upload. Check Drive storage and permissions.":"Unable to start Google Drive upload ("+init.status+").",502);
  let session;try{session=new URL(init.headers.get("Location")||"");}catch{courseFileError("Google Drive did not return an upload session.",502);}
  if(session.protocol!=="https:"||session.hostname!=="www.googleapis.com"||session.username||session.password||!session.pathname.startsWith("/upload/drive/v3/files")||!session.searchParams.has("upload_id"))courseFileError("Invalid Google Drive upload session.",502);
  let response;
  if(typeof FixedLengthStream!=="undefined"){
    const fixed=new FixedLengthStream(size);
    [response]=await Promise.all([courseDriveRequest(env,session.toString(),{method:"PUT",headers:{"Content-Type":type.mime},body:fixed.readable}),request.body.pipeTo(fixed.writable)]);
  }else{
    // Node/local testing fallback; production Workers use FixedLengthStream.
    const bytes=await request.arrayBuffer();if(bytes.byteLength!==size)courseFileError("File size does not match the upload.");
    response=await courseDriveRequest(env,session.toString(),{method:"PUT",headers:{"Content-Type":type.mime},body:bytes});
  }
  const data=await response.json().catch(()=>null);
  if(!response.ok||!validDriveId(data?.id)||Number(data.size)!==size||data.mimeType!==type.mime)courseFileError("Google Drive could not confirm the uploaded file. Check your Drive before retrying.",502);
  return data.id;
}

async function handleAdminCourseFileUpload(request,env,moduleId){
  const auth=await requireVideoAdmin(request,env);if(auth.error)return auth.error;
  if(request.method!=="POST")return json({success:false,error:"Method not allowed."},405);
  if(!courseDriveConfigured(env))return json({success:false,error:"Google Drive connection is not configured. Add the Apps Script connector URL and secret, or use a Drive link."},503);
  try{
    await ensureCourseAssetSchema(env);await ensureCourseScheduleSchema(env);
    const module=await getCourseFolder(env,moduleId),params=new URL(request.url).searchParams;
    const title=courseFileTitle(params.get("title")),release=courseReleasePlan(params.get("status"),params.get("publish_at")),status=release.status,order=courseFileOrder(params.get("sort_order"));
    const filename=String(params.get("filename")||"").replace(/[\x00-\x1f\x7f\\/]/g,"_").trim();
    if(!filename||filename.length>180)courseFileError("Choose a valid file name.");
    const ext=filename.split(".").pop().toLowerCase(),type=Object.hasOwn(COURSE_FILE_TYPES,ext)?COURSE_FILE_TYPES[ext]:null;
    if(!type)courseFileError("Use MP4, WebM, PDF, TXT, DOCX or PPTX.");
    const limit=(type.kind==="video"?80:20)*1024*1024;
    const size=Number(params.get("size")),length=request.headers.get("Content-Length");
    if(!Number.isSafeInteger(size)||size<1||size>limit||!request.body)courseFileError(type.kind==="video"?"Video limit is 80 MB. Use a Drive/YouTube link for larger files.":"Document limit is 20 MB.",413);
    if(length!==null&&Number(length)!==size)courseFileError("File size does not match the upload.");
    const id=randomHex(16),now=new Date().toISOString(),duration=String(params.get("duration")||"").trim().slice(0,60);
    const folderId=await courseDriveFolderForModule(env,module);
    const fileId=await courseDriveUpload(env,request,folderId,filename,type,size,id);
    const key="gdrive:"+fileId;
    const statements=[env.DB.prepare(`INSERT INTO edb_course_assets (id,course_id,module_id,kind,source,title,file_name,mime_type,size_bytes,storage_key,status,sort_order,created_at)
      VALUES (?,?,?,?,'drive',?,?,?,?,?,?,?,?)`).bind(id,module.course_id,module.id,type.kind,title,filename,type.mime,size,key,status,order,now)];
    if(type.kind==="video")statements.push(env.DB.prepare("INSERT INTO lessons (id,module_id,title,youtube_video_id,duration,sort_order,status) VALUES (?,?,?,?,?,?,?)")
      .bind(id,module.id,title,"gdrive:"+id,duration||null,order,status));
    const schedule=courseScheduleStatement(env,type.kind,id,release.publish_at);
    if(schedule)statements.push(schedule);
    try{await env.DB.batch(statements);}catch(error){
      // Keep the uploaded file in the owner's Drive even if the D1 save fails.
      // Never remove a file from personal Drive on an ambiguous write result.
      console.error("Course Drive metadata save failed.");
      courseFileError("File reached Google Drive but the course save could not be confirmed. Check Drive and refresh the course before retrying.",502);
    }
    return json({success:true,id,kind:type.kind,...courseScheduleInfo(release),message:release.publish_at?"File uploaded privately to Google Drive. Publication scheduled.":"File uploaded privately to Google Drive and saved to this course."},201);
  }catch(e){return courseFileReply(e);}
}
async function handleAdminDriveMaterial(request,env,moduleId){
  const auth=await requireVideoAdmin(request,env);if(auth.error)return auth.error;
  if(request.method!=="POST")return json({success:false,error:"Method not allowed."},405);
  try{
    await ensureCourseAssetSchema(env);await ensureCourseScheduleSchema(env);
    const module=await getCourseFolder(env,moduleId),data=await workspaceBody(request);
    const title=courseFileTitle(data.title),release=courseReleasePlan(data.status,data.publish_at),status=release.status,order=courseFileOrder(data.sort_order),url=courseDriveFile(data.url);
    if(!url)courseFileError("Enter a valid Google Drive file share link (not a folder).");
    const id=randomHex(16);
    const statements=[env.DB.prepare(`INSERT INTO edb_course_assets (id,course_id,module_id,kind,source,title,external_url,status,sort_order,created_at)
      VALUES (?,?,?,'material','drive',?,?,?,?,?)`).bind(id,module.course_id,module.id,title,url,status,order,new Date().toISOString())];
    const schedule=courseScheduleStatement(env,"material",id,release.publish_at);
    if(schedule)statements.push(schedule);
    await env.DB.batch(statements);
    return json({success:true,id,...courseScheduleInfo(release),message:release.publish_at?"Material publication scheduled.":"Drive material added."},201);
  }catch(e){return courseFileReply(e);}
}
async function handleAdminCourseMaterial(request,env,id){
  const auth=await requireVideoAdmin(request,env);if(auth.error)return auth.error;
  if(!["PUT","DELETE"].includes(request.method))return json({success:false,error:"Method not allowed."},405);
  try{
    await ensureCourseAssetSchema(env);await ensureCourseScheduleSchema(env);
    const a=await env.DB.prepare("SELECT * FROM edb_course_assets WHERE id=? AND kind='material'").bind(id).first();
    if(!a)courseFileError("Material not found.",404);
    if(request.method==="PUT"){
      const d=await workspaceBody(request);
      const title=courseFileTitle(d.title),release=courseReleasePlan(d.status,d.publish_at),status=release.status,order=courseFileOrder(d.sort_order);
      const linked=a.source==="drive"&&!driveStoredId(a);
      const url=linked?courseDriveFile(d.url||a.external_url):null;
      if(linked&&!url)courseFileError("Enter a valid Google Drive file link.");
      const statements=[env.DB.prepare(`UPDATE edb_course_assets SET title=?,status=CASE WHEN ?=1 AND EXISTS
        (SELECT 1 FROM edb_course_content_schedule s WHERE s.kind='material' AND s.content_id=edb_course_assets.id) THEN 'draft' ELSE ? END,
        sort_order=?,external_url=? WHERE id=? AND kind='material'`).bind(title,release.publish_at===undefined?1:0,status,order,url,id)];
      const schedule=courseScheduleStatement(env,"material",id,release.publish_at);
      if(schedule)statements.push(schedule);
      await env.DB.batch(statements);
      return json({success:true,message:release.publish_at?"Material publication scheduled.":"Material updated."});
    }
    await env.DB.batch([env.DB.prepare("DELETE FROM edb_course_assets WHERE id=? AND kind='material'").bind(id),courseScheduleStatement(env,"material",id,null)]);
    if(driveStoredId(a))return json({success:true,message:"Material removed from the course. The original Google Drive file was kept."});
    let retained=false;if(a.storage_key){try{if(!env.COURSE_MEDIA)throw Error("Missing bucket");await env.COURSE_MEDIA.delete(a.storage_key);}catch{retained=true;}}
    return json({success:true,message:retained?"Material removed from course; its private storage object may need cleanup.":"Material removed."});
  }catch(e){return courseFileReply(e);}
}
// Media uses an HttpOnly, Secure, narrowly scoped session cookie so native
// <video> can request byte ranges without exposing the bearer in the URL.
// Every request still checks the original active session and enrollment.
async function handleCourseMediaSession(request,env){
  if(request.method!=="POST")return json({success:false,error:"Method not allowed."},405);
  const auth=await authenticateUser(request,env);
  if(!auth)return json({success:false,error:"Please login again."},401);
  const token=(request.headers.get("Authorization")||"").match(/^Bearer\s+([a-f0-9]{64})$/i)?.[1];
  if(!token)return json({success:false,error:"Please login again."},401);
  const headers=new Headers(HEADERS);
  headers.set("Set-Cookie","edb_course_media="+token+"; Path=/api/course-media/; Secure; HttpOnly; SameSite=Strict; Max-Age=14400");
  return new Response(JSON.stringify({success:true}),{status:200,headers});
}
function parseCourseMediaRange(value,size){
  if(!value)return null;
  const m=/^bytes=(\d*)-(\d*)$/.exec(value);
  if(!m||(!m[1]&&!m[2]))return false;
  let start,end;
  if(m[1]){start=Number(m[1]);end=m[2]?Math.min(Number(m[2]),size-1):size-1;}
  else{const suffix=Number(m[2]);if(!Number.isSafeInteger(suffix)||suffix<=0)return false;start=Math.max(0,size-suffix);end=size-1;}
  if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||start>=size||end<start)return false;
  return {offset:start,length:end-start+1,end};
}
async function handleCourseMediaFile(request,env,id){
  if(!["GET","HEAD"].includes(request.method))return json({success:false,error:"Method not allowed."},405);
  try{
    let user=await authenticateUser(request,env);
    if(!user){
      const token=(request.headers.get("Cookie")||"").match(/(?:^|;\s*)edb_course_media=([a-f0-9]{64})(?:;|$)/i)?.[1];
      if(token)user=await authenticateUser(new Request(request.url,{headers:{Authorization:"Bearer "+token}}),env);
    }
    if(!user)return json({success:false,error:"Please login again."},401);
    await ensureCourseAssetSchema(env);await ensureCourseScheduleSchema(env);
    const a=await env.DB.prepare(`SELECT a.*,c.status AS course_status,l.status AS lesson_status,s.publish_at
       FROM edb_course_assets a JOIN modules m ON m.id=a.module_id AND m.course_id=a.course_id
       JOIN courses c ON c.id=a.course_id LEFT JOIN lessons l ON l.id=a.id AND l.module_id=a.module_id
       LEFT JOIN edb_course_content_schedule s ON s.kind=a.kind AND s.content_id=a.id
       WHERE a.id=? AND (a.source='r2' OR (a.source='drive' AND a.storage_key LIKE 'gdrive:%'))`).bind(id).first();
    if(!a)courseFileError("File not found.",404);
    if(!["admin","super_admin"].includes(user.role)){
      const released=a.publish_at!=null?Number(a.publish_at)<=Date.now():(a.kind==="video"?a.lesson_status:a.status)==="published";
      if(user.role!=="student"||a.course_status!=="published"||
        (a.kind==="video"&&!a.lesson_status)||!released)courseFileError("Course access required.",403);
      const granted=await env.DB.prepare("SELECT id FROM enrollments WHERE course_id=? AND student_id=? AND status='active' LIMIT 1").bind(a.course_id,user.id).first();
      if(!granted)courseFileError("Course access required.",403);
    }
    const driveId=driveStoredId(a);let size;
    if(driveId){
      // Confirm the original still exists and has not changed size in Drive.
      const file=await courseDriveJSON(env,DRIVE_API+"/files/"+encodeURIComponent(driveId)+"?fields=id,size,trashed,mimeType");
      if(file.trashed||file.mimeType!==a.mime_type)courseFileError("Stored file is unavailable or was changed in Drive.",404);
      size=Number(file.size);
      if(size!==Number(a.size_bytes))courseFileError("Stored file was changed. Upload it again from Course Content.",409);
    }else{
      // Legacy compatibility only: no new files are written to R2.
      if(a.source!=="r2"||!env.COURSE_MEDIA)courseFileError("Legacy stored file is unavailable.",503);
      const object=await env.COURSE_MEDIA.head(a.storage_key);
      if(!object)courseFileError("Stored file not found.",404);
      size=Number(object.size);
    }
    if(!Number.isSafeInteger(size)||size<1)courseFileError("Stored file size is invalid.",502);
    const range=parseCourseMediaRange(request.headers.get("Range"),size);
    if(range===false)return new Response(null,{status:416,headers:{"Content-Range":"bytes */"+size,"Cache-Control":"private, no-store"}});
    const headers=new Headers({"Content-Type":a.mime_type,"Cache-Control":"private, no-store","Accept-Ranges":"bytes",
      "X-Content-Type-Options":"nosniff","Cross-Origin-Resource-Policy":"same-origin",
      "Content-Disposition":(a.kind==="video"?"inline":"attachment")+"; filename*=UTF-8''"+encodeURIComponent(a.file_name).replace(/['()*]/g,c=>"%"+c.charCodeAt(0).toString(16)),
      "Content-Length":String(range?range.length:size)});
    if(range)headers.set("Content-Range","bytes "+range.offset+"-"+range.end+"/"+size);
    if(request.method==="HEAD")return new Response(null,{status:range?206:200,headers});
    if(driveId){
      const res=await courseDriveRequest(env,DRIVE_API+"/files/"+encodeURIComponent(driveId)+"?alt=media",{headers:range?{Range:"bytes="+range.offset+"-"+range.end}:{}});
      const expected=range?206:200;
      if(res.status!==expected||!res.body||(range&&res.headers.get("Content-Range")!=="bytes "+range.offset+"-"+range.end+"/"+size)){
        if(res.body)await res.body.cancel().catch(()=>{});
        courseFileError("Google Drive did not return the requested file data.",502);
      }
      const length=res.headers.get("Content-Length");
      if(length!==null&&Number(length)!==(range?range.length:size)){await res.body.cancel().catch(()=>{});courseFileError("Google Drive returned an unexpected file size.",502);}
      return new Response(res.body,{status:expected,headers});
    }
    const file=await env.COURSE_MEDIA.get(a.storage_key,range?{range:{offset:range.offset,length:range.length}}:{});
    if(!file||!file.body)courseFileError("Stored file not found.",404);
    return new Response(file.body,{status:range?206:200,headers});
  }catch(e){return courseFileReply(e);}
}

async function handleAdminGetModules(request, env, courseId) {
  const auth = await requireVideoAdmin(request, env);
  if (auth.error) return auth.error;
  const course = await env.DB.prepare("SELECT id, name FROM courses WHERE id = ?").bind(courseId).first();
  if (!course) return json({ success: false, error: "Course not found." }, 404);
  const result = await env.DB.prepare(
    "SELECT id, course_id, title, sort_order FROM modules WHERE course_id = ? ORDER BY sort_order, rowid"
  ).bind(courseId).all();
  return json({ success: true, course, modules: result.results || [] });
}

async function handleAdminCreateModule(request, env, courseId) {
  const auth = await requireVideoAdmin(request, env);
  if (auth.error) return auth.error;
  const course = await env.DB.prepare("SELECT id FROM courses WHERE id = ?").bind(courseId).first();
  if (!course) return json({ success: false, error: "Course not found." }, 404);
  const data = await request.json();
  const title = String(data.title || "").trim();
  const sortOrder = Number.isInteger(Number(data.sort_order)) ? Number(data.sort_order) : 0;
  if (!title || title.length > 180) return json({ success: false, error: "Enter a module title (1–180 characters)." }, 400);
  const id = randomHex(16);
  await env.DB.prepare("INSERT INTO modules (id, course_id, title, sort_order) VALUES (?, ?, ?, ?)")
    .bind(id, courseId, title, sortOrder).run();
  return json({ success: true, module: { id, course_id: courseId, title, sort_order: sortOrder } }, 201);
}

async function handleAdminUpdateModule(request, env, moduleId) {
  const auth = await requireVideoAdmin(request, env);
  if (auth.error) return auth.error;
  const existing = await env.DB.prepare("SELECT id FROM modules WHERE id = ?").bind(moduleId).first();
  if (!existing) return json({ success: false, error: "Module not found." }, 404);
  const data = await request.json();
  const title = String(data.title || "").trim();
  const sortOrder = Number.isInteger(Number(data.sort_order)) ? Number(data.sort_order) : 0;
  if (!title || title.length > 180) return json({ success: false, error: "Enter a valid module title." }, 400);
  await env.DB.prepare("UPDATE modules SET title = ?, sort_order = ? WHERE id = ?")
    .bind(title, sortOrder, moduleId).run();
  return json({ success: true, message: "Module updated." });
}

async function handleAdminDeleteModule(request, env, moduleId) {
  const auth = await requireVideoAdmin(request, env);
  if (auth.error) return auth.error;
  await ensureCourseAssetSchema(env);
  const existing=await env.DB.prepare("SELECT id FROM modules WHERE id=?").bind(moduleId).first();
  if(!existing)return json({success:false,error:"Folder not found."},404);
  const result=await env.DB.prepare(`DELETE FROM modules WHERE id=? AND NOT EXISTS (SELECT 1 FROM lessons WHERE module_id=?)
    AND NOT EXISTS (SELECT 1 FROM edb_course_assets WHERE module_id=?)`).bind(moduleId,moduleId,moduleId).run();
  if(!result.meta?.changes)return json({success:false,error:"Folder is not empty. Remove its content first."},409);
  return json({success:true,message:"Empty folder deleted."});
}

async function handleAdminGetLessons(request, env, moduleId) {
  const auth = await requireVideoAdmin(request, env);
  if (auth.error) return auth.error;
  try{
    await ensureCourseScheduleSchema(env);
    const module = await env.DB.prepare("SELECT id, course_id, title FROM modules WHERE id = ?").bind(moduleId).first();
    if (!module) return json({ success: false, error: "Module not found." }, 404);
    const result = await env.DB.prepare(
      "SELECT l.id,l.module_id,l.title,l.youtube_video_id,l.duration,l.sort_order,l.status,s.publish_at FROM lessons l LEFT JOIN edb_course_content_schedule s ON s.kind='video' AND s.content_id=l.id WHERE l.module_id=? ORDER BY l.sort_order,l.rowid"
    ).bind(moduleId).all();
    return json({ success: true, module, lessons: (result.results||[]).map(l=>({...l,...courseScheduleInfo(l)})) });
  }catch(e){return courseFileReply(e)}
}

async function handleAdminCreateLesson(request, env, moduleId) {
  const auth = await requireVideoAdmin(request, env);
  if (auth.error) return auth.error;
  try{
    await ensureCourseScheduleSchema(env);
    const module = await env.DB.prepare("SELECT id FROM modules WHERE id = ?").bind(moduleId).first();
    if (!module) return json({ success: false, error: "Module not found." }, 404);
    const data = await workspaceBody(request);
    const title = courseFileTitle(data.title),videoId = getYouTubeVideoId(data.youtube_url || data.youtube_video_id);
    const duration = String(data.duration || "").trim().slice(0,60);
    const release=courseReleasePlan(data.status,data.publish_at),status=release.status;
    const sortOrder = courseFileOrder(data.sort_order);
    if (!videoId) courseFileError("Enter a valid YouTube video URL or Google Drive video link.");
    const id = randomHex(16);
    const statements=[env.DB.prepare("INSERT INTO lessons (id,module_id,title,youtube_video_id,duration,sort_order,status) VALUES (?,?,?,?,?,?,?)")
      .bind(id,moduleId,title,videoId,duration||null,sortOrder,status)];
    const schedule=courseScheduleStatement(env,"video",id,release.publish_at);
    if(schedule)statements.push(schedule);
    await env.DB.batch(statements);
    return json({success:true,lesson:{id,module_id:moduleId,title,youtube_video_id:videoId,duration:duration||null,sort_order:sortOrder,status,...courseScheduleInfo(release)},
      message:release.publish_at?"Video publication scheduled.":"Lesson added."},201);
  }catch(e){return courseFileReply(e)}
}

async function handleAdminUpdateLesson(request, env, lessonId) {
  const auth=await requireVideoAdmin(request,env);if(auth.error)return auth.error;
  try{
    await ensureCourseScheduleSchema(env);
    const existing=await env.DB.prepare("SELECT id,youtube_video_id FROM lessons WHERE id=?").bind(lessonId).first();
    if(!existing)return json({success:false,error:"Lesson not found."},404);
    const data=await workspaceBody(request),title=courseFileTitle(data.title);
    const videoId=privateCourseVideo(existing.youtube_video_id)?existing.youtube_video_id:getYouTubeVideoId(data.youtube_url||data.youtube_video_id);
    if(!videoId)courseFileError("Enter a valid YouTube video URL or Google Drive video link.");
    const duration=String(data.duration||"").trim().slice(0,60),sortOrder=courseFileOrder(data.sort_order);
    const release=courseReleasePlan(data.status,data.publish_at),status=release.status;
    const statements=[env.DB.prepare(`UPDATE lessons SET title=?,youtube_video_id=?,duration=?,sort_order=?,
      status=CASE WHEN ?=1 AND EXISTS (SELECT 1 FROM edb_course_content_schedule s WHERE s.kind='video' AND s.content_id=lessons.id) THEN 'draft' ELSE ? END WHERE id=?`)
      .bind(title,videoId,duration||null,sortOrder,release.publish_at===undefined?1:0,status,lessonId)];
    const schedule=courseScheduleStatement(env,"video",lessonId,release.publish_at);
    if(schedule)statements.push(schedule);
    await env.DB.batch(statements);
    return json({success:true,message:release.publish_at?"Video publication scheduled.":"Lesson updated."});
  }catch(e){return courseFileReply(e)}
}

async function handleAdminDeleteLesson(request, env, lessonId) {
  const auth=await requireVideoAdmin(request,env);if(auth.error)return auth.error;
  const existing=await env.DB.prepare("SELECT id,youtube_video_id FROM lessons WHERE id=?").bind(lessonId).first();
  if(!existing)return json({success:false,error:"Lesson not found."},404);
  await ensureCourseScheduleSchema(env);
  if(privateCourseVideo(existing.youtube_video_id)){
    await ensureCourseAssetSchema(env);
    const asset=await env.DB.prepare("SELECT storage_key FROM edb_course_assets WHERE id=? AND kind='video'").bind(lessonId).first();
    await env.DB.batch([env.DB.prepare("DELETE FROM lessons WHERE id=?").bind(lessonId),env.DB.prepare("DELETE FROM edb_course_assets WHERE id=? AND kind='video'").bind(lessonId),courseScheduleStatement(env,"video",lessonId,null)]);
    if(asset&&driveStoredId(asset))return json({success:true,message:"Lesson removed from the course. The original Google Drive file was kept."});
    if(asset?.storage_key){try{if(!env.COURSE_MEDIA)throw Error("Missing bucket");await env.COURSE_MEDIA.delete(asset.storage_key);}catch{return json({success:true,message:"Lesson removed; private storage object may need cleanup."});}}
  }else await env.DB.batch([env.DB.prepare("DELETE FROM lessons WHERE id=?").bind(lessonId),courseScheduleStatement(env,"video",lessonId,null)]);
  return json({success:true,message:"Lesson deleted."});
}

// =====================================================
// STUDENT LEARNING PROGRESS
// Only small completion records are stored in D1; course media stays in Drive/YouTube.
// A completion is explicitly marked by the student, not inferred from opening a video.
// =====================================================
const studentProgressSchemaReady = new WeakSet();
async function ensureStudentProgressSchema(env) {
  const db=env.DB;
  if(studentProgressSchemaReady.has(db)) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS edb_lesson_progress (
      student_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      lesson_id TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
      completed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (student_id, lesson_id)
    ) WITHOUT ROWID`),
    db.prepare("CREATE INDEX IF NOT EXISTS idx_edb_lesson_progress_lesson ON edb_lesson_progress(lesson_id)")
  ]);
  studentProgressSchemaReady.add(db);
}

async function requireProgressStudent(request,env){
  const user=await authenticateUser(request,env);
  if(!user)return {error:json({success:false,error:"Please login again."},401)};
  if(user.role!=="student")return {error:json({success:false,error:"Student account required."},403)};
  return {user};
}

async function handleStudentProgress(request,env){
  const auth=await requireProgressStudent(request,env);
  if(auth.error)return auth.error;
  const studentId=auth.user.id;
  await ensureStudentProgressSchema(env);await ensureCourseScheduleSchema(env);
  const now=Date.now();
  const [courseRows,testStats,latest]=await Promise.all([
    env.DB.prepare(`
      SELECT c.id AS course_id,COUNT(l.id) AS total_lessons,
        COUNT(p.lesson_id) AS completed_lessons
      FROM enrollments e JOIN courses c ON c.id=e.course_id
      LEFT JOIN modules m ON m.course_id=c.id
      LEFT JOIN lessons l ON l.module_id=m.id
        AND COALESCE((SELECT s.publish_at<=? FROM edb_course_content_schedule s WHERE s.kind='video' AND s.content_id=l.id),l.status='published')
      LEFT JOIN edb_lesson_progress p ON p.lesson_id=l.id AND p.student_id=e.student_id
      WHERE e.student_id=? AND e.status='active' AND c.status='published'
      GROUP BY c.id
    `).bind(now,studentId).all(),
    env.DB.prepare(`
      SELECT COUNT(a.id) AS tests_completed,
        AVG(CASE WHEN r.total_marks>0 THEN 100.0*r.marks_obtained/r.total_marks END) AS average_score_percent
      FROM test_attempts a LEFT JOIN results r ON r.attempt_id=a.id AND r.student_id=a.student_id
      WHERE a.student_id=? AND a.status='submitted'
    `).bind(studentId).first(),
    env.DB.prepare(`
      SELECT mt.title,r.marks_obtained,r.total_marks,a.submitted_at
      FROM results r JOIN test_attempts a ON a.id=r.attempt_id AND a.student_id=r.student_id
      JOIN mock_tests mt ON mt.id=r.test_id
      WHERE r.student_id=? AND a.status='submitted'
      ORDER BY a.submitted_at DESC,r.id DESC LIMIT 1
    `).bind(studentId).first()
  ]);
  const courses=courseRows.results||[];
  return json({success:true,courses,
    summary:{courses_enrolled:courses.length,
      total_lessons:courses.reduce((n,c)=>n+Number(c.total_lessons||0),0),
      completed_lessons:courses.reduce((n,c)=>n+Number(c.completed_lessons||0),0),
      tests_completed:Number(testStats?.tests_completed||0),
      average_score_percent:testStats?.average_score_percent??null},
    latest_result:latest||null
  });
}

async function handleStudentCourseProgress(request,env,courseId){
  const auth=await requireProgressStudent(request,env);
  if(auth.error)return auth.error;
  const studentId=auth.user.id;
  const access=await env.DB.prepare(`
    SELECT c.id FROM courses c JOIN enrollments e ON e.course_id=c.id
    WHERE c.id=? AND c.status='published' AND e.student_id=? AND e.status='active' LIMIT 1
  `).bind(courseId,studentId).first();
  if(!access)return json({success:false,error:"You do not have active access to this course."},403);
  await ensureStudentProgressSchema(env);await ensureCourseScheduleSchema(env);
  const rows=await env.DB.prepare(`
    SELECT l.id AS lesson_id,CASE WHEN p.lesson_id IS NULL THEN 0 ELSE 1 END AS completed
    FROM modules m JOIN lessons l ON l.module_id=m.id
    LEFT JOIN edb_lesson_progress p ON p.lesson_id=l.id AND p.student_id=?
    WHERE m.course_id=? AND COALESCE((SELECT s.publish_at<=? FROM edb_course_content_schedule s
      WHERE s.kind='video' AND s.content_id=l.id),l.status='published')
  `).bind(studentId,courseId,Date.now()).all();
  const lessons=rows.results||[];
  return json({success:true,completed_lesson_ids:lessons.filter(l=>Number(l.completed)===1).map(l=>l.lesson_id),total_lessons:lessons.length});
}

async function handleStudentMarkLesson(request,env,courseId,lessonId){
  const auth=await requireProgressStudent(request,env);
  if(auth.error)return auth.error;
  let data;
  try{data=await request.json()}catch{return json({success:false,error:"Invalid request."},400)}
  if(typeof data?.completed!=="boolean")return json({success:false,error:"completed must be true or false."},400);
  const studentId=auth.user.id;
  await ensureCourseScheduleSchema(env);
  const now=Date.now();
  // Only an actively enrolled student can change their own released lesson completion.
  const accessibleLesson=`
    SELECT l.id FROM lessons l JOIN modules m ON m.id=l.module_id
    JOIN courses c ON c.id=m.course_id JOIN enrollments e ON e.course_id=c.id
    WHERE l.id=? AND c.id=? AND e.student_id=? AND e.status='active'
      AND c.status='published'
      AND COALESCE((SELECT s.publish_at<=? FROM edb_course_content_schedule s WHERE s.kind='video' AND s.content_id=l.id),l.status='published')
  `;
  const lesson=await env.DB.prepare(accessibleLesson).bind(lessonId,courseId,studentId,now).first();
  if(!lesson)return json({success:false,error:"Lesson is not available for your course."},403);
  await ensureStudentProgressSchema(env);
  if(data.completed){
    await env.DB.prepare(`
      INSERT INTO edb_lesson_progress (student_id,lesson_id)
      SELECT ?,accessible.id FROM (${accessibleLesson}) accessible WHERE 1=1
      ON CONFLICT(student_id,lesson_id) DO NOTHING
    `).bind(studentId,lessonId,courseId,studentId,now).run();
  }else{
    await env.DB.prepare(`
      DELETE FROM edb_lesson_progress WHERE student_id=? AND lesson_id=? AND EXISTS (${accessibleLesson})
    `).bind(studentId,lessonId,lessonId,courseId,studentId,now).run();
  }
  const row=await env.DB.prepare("SELECT 1 AS completed FROM edb_lesson_progress WHERE student_id=? AND lesson_id=?").bind(studentId,lessonId).first();
  return json({success:true,lesson_id:lessonId,completed:Boolean(row)});
}

async function handleGetStudentCourses(request, env) {
  const user = await authenticateUser(request, env);
  if (!user) return json({ success: false, error: "Please login to view enrolled courses." }, 401);
  const result = await env.DB.prepare(`
    SELECT c.id, c.name, c.description, c.thumbnail_url,
           e.access_type, e.approved_at
    FROM enrollments e
    JOIN courses c ON c.id = e.course_id
    WHERE e.student_id = ?
      AND e.status = 'active'
      AND c.status = 'published'
    ORDER BY e.approved_at DESC
  `).bind(user.id).all();
  return json({ success: true, courses: result.results || [] });
}

// Course discussions: server-authorised membership, additive private tables.
const communitySchemas=new WeakMap();
async function ensureCommunitySchema(env){
  const db=env.DB;let task=communitySchemas.get(db);
  if(!task){
    task=db.batch([
      db.prepare(`CREATE TABLE IF NOT EXISTS edb_course_community_settings (
        course_id TEXT PRIMARY KEY REFERENCES courses(id) ON DELETE CASCADE,
        enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)))`),
      db.prepare(`CREATE TABLE IF NOT EXISTS edb_course_community_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT, course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
        author_id TEXT NOT NULL, author_name TEXT NOT NULL, author_role TEXT NOT NULL CHECK(author_role IN ('student','teacher','admin')),
        message TEXT NOT NULL CHECK(length(message) BETWEEN 1 AND 2000), created_at TEXT NOT NULL)`),
      db.prepare("CREATE INDEX IF NOT EXISTS idx_edb_community_course ON edb_course_community_messages(course_id,id DESC)"),
      db.prepare("CREATE INDEX IF NOT EXISTS idx_edb_community_author ON edb_course_community_messages(author_id,created_at)")
    ]).catch(e=>{communitySchemas.delete(db);throw e;});
    communitySchemas.set(db,task);
  }
  await task;
}
async function communityAccess(request,env,courseId){
  const user=await authenticateUser(request,env);if(!user)workspaceFail("Sign in to use the course community.",401);
  await ensureWorkspaceSchema(env);
  const role=await workspaceEffectiveRole(env,user),isAdmin=["admin","super_admin"].includes(role);
  const course=await env.DB.prepare(`SELECT c.id,c.name,c.status,w.teacher_id,COALESCE(w.archived,0) AS archived
    FROM courses c LEFT JOIN edb_workspace_courses w ON w.course_id=c.id WHERE c.id=?`).bind(courseId).first();
  if(!course)workspaceFail("Course unavailable.",404);
  if(!isAdmin){
    const memberMeta=await workspaceUserMeta(env,user.id);
    if(memberMeta?.disabled||memberMeta?.hidden)workspaceFail("Course access is unavailable for this account.",403);
    if(course.archived)workspaceFail("Course unavailable.",403);
    if(role==="teacher"){
      if(course.teacher_id!==user.id)workspaceFail("This discussion is for assigned course members only.",403);
    }else if(role==="student"){
      if(course.status!=="published")workspaceFail("Course unavailable.",403);
      const enrolled=await env.DB.prepare("SELECT 1 AS active FROM enrollments WHERE course_id=? AND student_id=? AND status='active' LIMIT 1").bind(courseId,user.id).first();
      if(!enrolled)workspaceFail("You need an active enrollment in this course.",403);
    }else workspaceFail("This discussion is for course members only.",403);
  }
  await ensureCommunitySchema(env);
  const settings=await env.DB.prepare("SELECT enabled FROM edb_course_community_settings WHERE course_id=?").bind(courseId).first();
  return {user,course,role:isAdmin?"admin":role,isAdmin,moderator:isAdmin||role==="teacher",enabled:settings?.enabled!==0};
}
function communityCursor(value){
  if(value==null)return null;
  if(!/^\d{1,16}$/.test(value)||!Number.isSafeInteger(Number(value))||Number(value)<1)workspaceFail("Invalid message reference.");
  return Number(value);
}
// Course-only unread state and privacy-preserving Web Push, using native WebCrypto.
const communityNoticeSchemas=new WeakMap();
async function ensureCommunityNoticeSchema(env){
  await ensureCommunitySchema(env);
  const db=env.DB;let task=communityNoticeSchemas.get(db);
  if(!task){
    task=db.batch([
      db.prepare(`CREATE TABLE IF NOT EXISTS edb_community_reads (
        user_id TEXT NOT NULL,course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
        last_read_id INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(user_id,course_id))`),
      db.prepare(`CREATE TABLE IF NOT EXISTS edb_community_push_subscriptions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,endpoint TEXT NOT NULL UNIQUE,user_id TEXT NOT NULL,
        session_hash TEXT NOT NULL,p256dh TEXT NOT NULL,auth TEXT NOT NULL,vapid_public TEXT NOT NULL,registered_at TEXT NOT NULL)`),
      db.prepare("CREATE INDEX IF NOT EXISTS idx_edb_community_push_user ON edb_community_push_subscriptions(user_id)"),
      db.prepare(`CREATE TABLE IF NOT EXISTS edb_community_push_jobs (
        message_id INTEGER PRIMARY KEY REFERENCES edb_course_community_messages(id) ON DELETE CASCADE,
        cursor INTEGER NOT NULL DEFAULT 0,lease_until TEXT NOT NULL DEFAULT '',expires_at TEXT NOT NULL,
        lease_token TEXT NOT NULL DEFAULT '')`),
      db.prepare(`CREATE TRIGGER IF NOT EXISTS edb_community_queue_push AFTER INSERT ON edb_course_community_messages
        WHEN EXISTS(SELECT 1 FROM edb_community_push_subscriptions)
        BEGIN INSERT OR IGNORE INTO edb_community_push_jobs(message_id,expires_at)
          VALUES (NEW.id,strftime('%Y-%m-%dT%H:%M:%fZ',NEW.created_at,'+2 hours')); END`)
    ]).catch(e=>{communityNoticeSchemas.delete(db);throw e;});
    communityNoticeSchemas.set(db,task);
  }
  await task;
}
const pushEncoder=new TextEncoder();
function pushB64(bytes){return btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");}
function pushUnB64(value,n){
  if(typeof value!=="string"||value.length>200||!/^[A-Za-z0-9_-]+$/.test(value))throw Error("Invalid push key.");
  const chars=atob(value.replace(/-/g,"+").replace(/_/g,"/")+"=".repeat((4-value.length%4)%4));
  const bytes=Uint8Array.from(chars,c=>c.charCodeAt(0));if(bytes.length!==n||pushB64(bytes)!==value)throw Error("Invalid push key.");return bytes;
}
function pushConcat(...parts){const out=new Uint8Array(parts.reduce((a,b)=>a+b.length,0));let pos=0;for(const p of parts){out.set(p,pos);pos+=p.length;}return out;}
function pushEndpoint(value){
  try{
    if(typeof value!=="string"||value.length>2048)return null;
    const u=new URL(value),host=u.hostname;
    if(u.protocol!=="https:"||u.username||u.password||u.port||u.hash)return null;
    if((host==="fcm.googleapis.com"&&/^\/(?:fcm\/send|wp)\/[A-Za-z0-9:_-]+$/.test(u.pathname))||
      (host==="updates.push.services.mozilla.com"&&/^\/wpush\/v[12]\/[^/]+$/.test(u.pathname))||
      ((host==="web.push.apple.com"||host.endsWith(".push.apple.com"))&&u.pathname.length>1)||
      (host.endsWith(".notify.windows.com")&&u.pathname.length>1)){
        return u.href;
      }
  }catch{}
  return null;
}
let vapidCache=null;
async function communityVapid(env){
  const source=String(env.COMMUNITY_PUSH_VAPID_JWK||"");if(!source)return null;
  if(vapidCache?.source===source)return vapidCache.value;
  const value=(async()=>{
    try{
      const j=JSON.parse(source);if(j.kty!=="EC"||j.crv!=="P-256")return null;
      const pub=pushB64(pushConcat(new Uint8Array([4]),pushUnB64(j.x,32),pushUnB64(j.y,32)));pushUnB64(j.d,32);
      const key=await crypto.subtle.importKey("jwk",{kty:"EC",crv:"P-256",x:j.x,y:j.y,d:j.d,ext:true},{name:"ECDSA",namedCurve:"P-256"},false,["sign"]);
      return {key,publicKey:pub};
    }catch{return null;}
  })();
  vapidCache={source,value};return value;
}
async function pushHmac(key,data){const k=await crypto.subtle.importKey("raw",key,{name:"HMAC",hash:"SHA-256"},false,["sign"]);return new Uint8Array(await crypto.subtle.sign("HMAC",k,data));}
async function pushEncrypt(sub,payload){
  const uaPublic=pushUnB64(sub.p256dh,65),auth=pushUnB64(sub.auth,16);
  const uaKey=await crypto.subtle.importKey("raw",uaPublic,{name:"ECDH",namedCurve:"P-256"},false,[]);
  const pair=await crypto.subtle.generateKey({name:"ECDH",namedCurve:"P-256"},true,["deriveBits"]);
  const asPublic=new Uint8Array(await crypto.subtle.exportKey("raw",pair.publicKey));
  const shared=new Uint8Array(await crypto.subtle.deriveBits({name:"ECDH",public:uaKey},pair.privateKey,256));
  const salt=crypto.getRandomValues(new Uint8Array(16)),one=new Uint8Array([1]);
  const prkKey=await pushHmac(auth,shared);
  const ikm=await pushHmac(prkKey,pushConcat(pushEncoder.encode("WebPush: info\0"),uaPublic,asPublic,one));
  const prk=await pushHmac(salt,ikm);
  const cek=(await pushHmac(prk,pushConcat(pushEncoder.encode("Content-Encoding: aes128gcm\0"),one))).slice(0,16);
  const nonce=(await pushHmac(prk,pushConcat(pushEncoder.encode("Content-Encoding: nonce\0"),one))).slice(0,12);
  const aes=await crypto.subtle.importKey("raw",cek,"AES-GCM",false,["encrypt"]);
  const ciphertext=new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv:nonce},aes,pushConcat(payload,new Uint8Array([2]))));
  const header=new Uint8Array(5);new DataView(header.buffer).setUint32(0,4096);header[4]=asPublic.length;
  return pushConcat(salt,header,asPublic,ciphertext);
}
async function pushAuthorization(vapid,endpoint){
  const jwtHead=pushB64(pushEncoder.encode(JSON.stringify({typ:"JWT",alg:"ES256"})));
  const jwtBody=pushB64(pushEncoder.encode(JSON.stringify({aud:new URL(endpoint).origin,exp:Math.floor(Date.now()/1000)+14400,sub:"https://examdecodebangla.online/contact.html"})));
  const input=jwtHead+"."+jwtBody,signature=new Uint8Array(await crypto.subtle.sign({name:"ECDSA",hash:"SHA-256"},vapid.key,pushEncoder.encode(input)));
  return "vapid t="+input+"."+pushB64(signature)+", k="+vapid.publicKey;
}
async function pushSend(vapid,sub,type="community"){
  const endpoint=pushEndpoint(sub.endpoint);if(!endpoint)return 410;
  // Never place message text, names, course titles, or authentication tokens on a lock screen.
  const payload=await pushEncrypt(sub,pushEncoder.encode(JSON.stringify({type})));
  const auth=await pushAuthorization(vapid,endpoint);
  const r=await fetch(endpoint,{method:"POST",redirect:"manual",headers:{"Content-Type":"application/octet-stream","Content-Encoding":"aes128gcm","Authorization":auth,"TTL":"3600","Urgency":"normal","Topic":type==="admin-message"?"edb-admin-msg":"edb-community"},body:payload,signal:AbortSignal.timeout(6000)});
  return r.status;
}
function communityRecipientSQL(){
  return `c.id=m.course_id AND COALESCE(w.archived,0)=0 AND COALESCE(cs.enabled,1)=1
    AND u.status='active' AND u.email_verified=1 AND COALESCE(wu.disabled,0)=0 AND COALESCE(wu.hidden,0)=0
    AND (u.role IN ('admin','super_admin')
      OR ((u.role='teacher' OR (u.role='academic_staff' AND COALESCE(wu.subject,'')<>'')) AND w.teacher_id=u.id)
      OR (u.role='student' AND c.status='published' AND EXISTS(SELECT 1 FROM enrollments e WHERE e.course_id=c.id AND e.student_id=u.id AND e.status='active')))`;
}
async function drainCommunityPush(env){
  const vapid=await communityVapid(env);if(!vapid)return;
  await ensureWorkspaceSchema(env);await ensureCommunityNoticeSchema(env);
  const db=env.DB,now=new Date().toISOString(),until=new Date(Date.now()+25000).toISOString(),lease=randomHex(16);
  // Bounded, leased jobs leave additional recipients queued for the next active request or optional cron.
  await db.prepare("DELETE FROM edb_community_push_jobs WHERE expires_at<=?").bind(now).run();
  const job=await db.prepare(`UPDATE edb_community_push_jobs SET lease_until=?,lease_token=?
    WHERE message_id=(SELECT message_id FROM edb_community_push_jobs WHERE expires_at>? AND lease_until<? ORDER BY message_id LIMIT 1)
    RETURNING message_id,cursor`).bind(until,lease,now,now).first();
  if(!job)return;
  try{
    const res=await db.prepare(`SELECT DISTINCT s.id,s.endpoint,s.p256dh,s.auth,s.session_hash FROM edb_community_push_jobs j
      JOIN edb_course_community_messages m ON m.id=j.message_id JOIN courses c ON c.id=m.course_id
      JOIN edb_community_push_subscriptions s ON s.id>j.cursor AND s.user_id<>m.author_id AND s.vapid_public=? AND s.registered_at<=m.created_at
      JOIN users u ON u.id=s.user_id
      LEFT JOIN edb_workspace_users wu ON wu.user_id=u.id LEFT JOIN edb_workspace_courses w ON w.course_id=c.id
      LEFT JOIN edb_course_community_settings cs ON cs.course_id=c.id
      LEFT JOIN edb_community_reads rd ON rd.course_id=c.id AND rd.user_id=u.id
      WHERE j.message_id=? AND j.lease_token=? AND ${communityRecipientSQL()} AND COALESCE(rd.last_read_id,0)<m.id
      AND EXISTS(SELECT 1 FROM sessions se WHERE se.user_id=s.user_id AND se.token_hash=s.session_hash AND se.expires_at>?)
      ORDER BY s.id LIMIT 13`).bind(vapid.publicKey,job.message_id,lease,now).all();
    const candidates=res.results||[],batch=candidates.slice(0,12);
    const deliveries=await Promise.allSettled(batch.map(async s=>({s,status:await pushSend(vapid,s)})));
    // Expired/invalid device subscriptions are removed; never log endpoint URLs or keys.
    const gone=deliveries.filter(x=>x.status==="fulfilled"&&[404,410].includes(x.value.status)).map(x=>x.value.s);
    if(gone.length)await db.batch(gone.map(s=>db.prepare("DELETE FROM edb_community_push_subscriptions WHERE id=? AND session_hash=?").bind(s.id,s.session_hash)));
    if(candidates.length>12)await db.prepare("UPDATE edb_community_push_jobs SET cursor=?,lease_until='',lease_token='' WHERE message_id=? AND lease_token=?").bind(batch.at(-1).id,job.message_id,lease).run();
    else await db.prepare("DELETE FROM edb_community_push_jobs WHERE message_id=? AND lease_token=?").bind(job.message_id,lease).run();
  }catch(e){await db.prepare("UPDATE edb_community_push_jobs SET lease_until='',lease_token='' WHERE message_id=? AND lease_token=?").bind(job.message_id,lease).run().catch(()=>{});throw e;}
}
function kickCommunityPush(env,waitUntil){
  if(!env.COMMUNITY_PUSH_VAPID_JWK||typeof waitUntil!=="function")return;
  waitUntil(drainCommunityPush(env).catch(()=>console.warn("Community push delivery deferred.")));
}
async function handleCommunityRead(request,env,id){
  if(request.method!=="PUT")return json({success:false,error:"Method not allowed."},405);
  const a=await communityAccess(request,env,id);if(!a.enabled)workspaceFail("This community is paused.",403);
  await ensureCommunityNoticeSchema(env);
  let raw;try{const body=await request.text();if(body.length>1024)workspaceFail("Invalid read receipt.");raw=JSON.parse(body);}catch{workspaceFail("Invalid read receipt.");}
  const through=communityCursor(String(raw?.through_id||""));
  if(!through)workspaceFail("Invalid read receipt.");
  const row=await env.DB.prepare("SELECT MAX(id) AS id FROM edb_course_community_messages WHERE course_id=? AND id<=?").bind(id,through).first();
  if(row?.id)await env.DB.prepare(`INSERT INTO edb_community_reads(user_id,course_id,last_read_id) VALUES (?,?,?)
    ON CONFLICT(user_id,course_id) DO UPDATE SET last_read_id=MAX(last_read_id,excluded.last_read_id)`).bind(a.user.id,id,row.id).run();
  return json({success:true});
}
// Private Admin inbox. A broadcast uses one message and a snapshot of its recipients.
const adminMessageSchemas=new WeakMap();
async function ensureAdminMessageSchema(env){
  const db=env.DB;let job=adminMessageSchemas.get(db);
  if(!job){
    job=db.batch([
      db.prepare(`CREATE TABLE IF NOT EXISTS edb_admin_messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,request_id TEXT NOT NULL,sender_id TEXT NOT NULL,
        sender_name TEXT NOT NULL,sender_role TEXT NOT NULL,kind TEXT NOT NULL CHECK(kind IN ('direct','broadcast','inbound')),
        participant_id TEXT,audience TEXT,body TEXT NOT NULL,created_at TEXT NOT NULL,admin_read_at TEXT,
        UNIQUE(sender_id,request_id))`),
      db.prepare("CREATE INDEX IF NOT EXISTS idx_edb_admin_messages_thread ON edb_admin_messages(participant_id,id DESC)"),
      db.prepare("CREATE INDEX IF NOT EXISTS idx_edb_admin_messages_kind ON edb_admin_messages(kind,id DESC)"),
      db.prepare("CREATE INDEX IF NOT EXISTS idx_edb_admin_messages_rate ON edb_admin_messages(sender_id,created_at)"),
      db.prepare(`CREATE TABLE IF NOT EXISTS edb_admin_message_recipients (
        message_id INTEGER NOT NULL REFERENCES edb_admin_messages(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL,read_at TEXT,PRIMARY KEY(message_id,user_id))`),
      db.prepare("CREATE INDEX IF NOT EXISTS idx_edb_admin_message_recipients_inbox ON edb_admin_message_recipients(user_id,message_id DESC)"),
      db.prepare(`CREATE TABLE IF NOT EXISTS edb_admin_message_push_jobs (
        message_id INTEGER PRIMARY KEY REFERENCES edb_admin_messages(id) ON DELETE CASCADE,
        cursor INTEGER NOT NULL DEFAULT 0,lease_until TEXT NOT NULL DEFAULT '',expires_at TEXT NOT NULL,lease_token TEXT NOT NULL DEFAULT '')`)
    ]).catch(e=>{adminMessageSchemas.delete(db);throw e;});
    adminMessageSchemas.set(db,job);
  }
  await job;
}
function adminMessageRoleSQL(){
  return "CASE WHEN u.role='academic_staff' AND COALESCE(wu.subject,'')<>'' THEN 'teacher' ELSE u.role END";
}
function adminMessageActiveSQL(){
  return "u.status='active' AND u.email_verified=1 AND COALESCE(wu.disabled,0)=0 AND COALESCE(wu.hidden,0)=0";
}
async function adminMessageAuth(request,env){
  const user=await authenticateUser(request,env);if(!user)workspaceFail("Please sign in to use Messages.",401);
  await ensureWorkspaceSchema(env);
  const role=await workspaceEffectiveRole(env,user),meta=await workspaceUserMeta(env,user.id);
  if(!["admin","super_admin","student","teacher"].includes(role)||meta?.hidden||meta?.disabled)workspaceFail("Message access unavailable.",403);
  const admin=["super_admin","admin"].includes(role);
  await ensureAdminMessageSchema(env);
  return {user,role,admin};
}
function adminMessageAccount(row){
  return {id:row.id,name:row.name||"Unknown account",email:row.email||"",phone:workspaceDisplayPhone(row.phone),
    role:row.effective_role||row.role,can_message:Number(row.can_message)===1};
}
async function adminMessagePeer(env,id){
  if(typeof id!=="string"||! /^[A-Za-z0-9_-]{1,128}$/.test(id))workspaceFail("Choose a valid recipient.");
  const row=await env.DB.prepare(`SELECT u.id,u.name,u.email,u.phone,${adminMessageRoleSQL()} AS effective_role,
      CASE WHEN ${adminMessageActiveSQL()} AND ${adminMessageRoleSQL()} IN ('student','teacher') THEN 1 ELSE 0 END AS can_message
      FROM users u LEFT JOIN edb_workspace_users wu ON wu.user_id=u.id WHERE u.id=?`).bind(id).first();
  if(!row){
    // Archived/deleted account history can still be inspected by authorized admins.
    const old=await env.DB.prepare("SELECT sender_name,sender_role FROM edb_admin_messages WHERE participant_id=? AND kind='inbound' ORDER BY id DESC LIMIT 1").bind(id).first();
    const any=await env.DB.prepare("SELECT 1 AS found FROM edb_admin_messages WHERE participant_id=? LIMIT 1").bind(id).first();
    if(!any)workspaceFail("Account not found.",404);
    return {id,name:old?.sender_name||"Removed account",email:"",phone:"",role:old?.sender_role||"unknown",can_message:false};
  }
  if(!["student","teacher"].includes(row.effective_role)){
    const any=await env.DB.prepare("SELECT 1 AS found FROM edb_admin_messages WHERE participant_id=? LIMIT 1").bind(id).first();
    if(!any)workspaceFail("Choose a student or teacher.",404);
  }
  return adminMessageAccount(row);
}
async function adminMessageUnread(env,userId,isAdmin){
  await ensureAdminMessageSchema(env);
  const row=isAdmin?
    await env.DB.prepare("SELECT COUNT(*) AS n FROM edb_admin_messages WHERE kind='inbound' AND admin_read_at IS NULL").first():
    await env.DB.prepare(`SELECT COUNT(*) AS n FROM edb_admin_message_recipients r JOIN edb_admin_messages m ON m.id=r.message_id
      WHERE r.user_id=? AND r.read_at IS NULL AND m.kind IN ('direct','broadcast')`).bind(userId).first();
  return Number(row?.n||0);
}
function adminMessageRow(r,auth){
  return {id:Number(r.id),kind:r.kind,body:r.body,created_at:r.created_at,sender:r.sender_name||"Admin",
    sender_role:r.sender_role,mine:auth.admin?r.kind!=="inbound":r.kind==="inbound",
    audience:r.kind==="broadcast"?r.audience:null,read_at:r.kind==="inbound"?(r.admin_read_at||null):(r.recipient_read_at||null)};
}
function adminMessagePage(params){
  const p=Number(params.get("page")||1);if(!Number.isSafeInteger(p)||p<1||p>100000)workspaceFail("Invalid page.");
  return p;
}
function adminMessageSearch(params){
  const value=(params.get("q")||"").trim().toLowerCase();
  if(value.length>150)workspaceFail("Search is too long.");
  return value;
}
async function handleAdminMessages(request,env,waitUntil){
  const a=await adminMessageAuth(request,env),db=env.DB;
  if(request.method==="GET"){
    const p=new URL(request.url).searchParams,view=p.get("view")||(a.admin?"inbox":"thread");
    if(view==="unread"){
      kickAdminMessagePush(env,waitUntil);
      return json({success:true,role:a.admin?"admin":a.role,unread:await adminMessageUnread(env,a.user.id,a.admin)});
    }
    if(view==="thread"){
      const supplied=p.get("peer");
      if(!a.admin&&supplied!==null)workspaceFail("You can only access your own conversation.",403);
      const peer=a.admin?await adminMessagePeer(env,supplied):null;
      const id=peer?.id||a.user.id,before=communityCursor(p.get("before"));
      // Broadcasts are visible only when the participant was a recipient at send time.
      // Direct/inbound conversations use the authenticated participant id, never a caller-provided id for members.
      const result=await db.prepare(`SELECT m.id,m.kind,m.sender_name,m.sender_role,m.body,m.created_at,m.admin_read_at,m.audience,r.read_at AS recipient_read_at
        FROM edb_admin_messages m LEFT JOIN edb_admin_message_recipients r ON r.message_id=m.id AND r.user_id=?
        WHERE ((m.participant_id=? AND m.kind='inbound') OR (m.participant_id=? AND m.kind='direct' AND r.user_id IS NOT NULL) OR (m.kind='broadcast' AND r.user_id IS NOT NULL))
        AND (? IS NULL OR m.id<?) ORDER BY m.id DESC LIMIT 41`).bind(id,id,id,before,before).all();
      const rows=result.results||[];
      kickAdminMessagePush(env,waitUntil);
      return json({success:true,role:a.admin?"admin":a.role,peer,unread:await adminMessageUnread(env,a.user.id,a.admin),
        has_older:rows.length>40,messages:rows.slice(0,40).reverse().map(r=>adminMessageRow(r,a))});
    }
    if(!a.admin)workspaceFail("Administrator permission required.",403);
    const page=adminMessagePage(p),limit=25,offset=(page-1)*limit,q=adminMessageSearch(p);
    if(view==="audience"){
      const counts=await db.prepare(`SELECT COALESCE(SUM(CASE WHEN ${adminMessageRoleSQL()}='student' THEN 1 ELSE 0 END),0) AS students,
          COALESCE(SUM(CASE WHEN ${adminMessageRoleSQL()}='teacher' THEN 1 ELSE 0 END),0) AS teachers
          FROM users u LEFT JOIN edb_workspace_users wu ON wu.user_id=u.id WHERE ${adminMessageActiveSQL()}`).first();
      return json({success:true,students:Number(counts?.students||0),teachers:Number(counts?.teachers||0)});
    }
    if(view==="people"){
      if(q.length<2)return json({success:true,people:[],page,limit,total:0});
      const where=`FROM users u LEFT JOIN edb_workspace_users wu ON wu.user_id=u.id WHERE ${adminMessageActiveSQL()}
        AND ${adminMessageRoleSQL()} IN ('student','teacher')
        AND (instr(lower(COALESCE(u.name,'')),?)>0 OR instr(lower(COALESCE(u.email,'')),?)>0 OR instr(CASE WHEN u.phone LIKE 'edb-unassigned:%' THEN '' ELSE COALESCE(u.phone,'') END,?)>0 OR instr(lower(u.id),?)>0)`;
      const args=[q,q,q,q],counts=await db.prepare("SELECT COUNT(*) AS n "+where).bind(...args).first();
      const rows=await db.prepare(`SELECT u.id,u.name,u.email,u.phone,${adminMessageRoleSQL()} AS effective_role,1 AS can_message ${where} ORDER BY u.name COLLATE NOCASE,u.id LIMIT ? OFFSET ?`).bind(...args,limit,offset).all();
      return json({success:true,people:(rows.results||[]).map(adminMessageAccount),page,limit,total:Number(counts?.n||0)});
    }
    if(view==="inbox"){
      // Shared admin inbox includes prior direct conversations but does not fill up with broadcast-only recipients.
      const query=`FROM (SELECT participant_id AS peer,MAX(id) AS last_id,
          SUM(CASE WHEN kind='inbound' AND admin_read_at IS NULL THEN 1 ELSE 0 END) AS unread
          FROM edb_admin_messages WHERE participant_id IS NOT NULL AND kind IN ('direct','inbound')
          GROUP BY participant_id) t JOIN edb_admin_messages m ON m.id=t.last_id
          LEFT JOIN users u ON u.id=t.peer LEFT JOIN edb_workspace_users wu ON wu.user_id=u.id
          WHERE (?='' OR instr(lower(COALESCE(u.name,'')),?)>0 OR instr(lower(COALESCE(u.email,'')),?)>0 OR instr(CASE WHEN u.phone LIKE 'edb-unassigned:%' THEN '' ELSE COALESCE(u.phone,'') END,?)>0 OR instr(lower(t.peer),?)>0)`;
      const args=[q,q,q,q,q],counts=await db.prepare("SELECT COUNT(*) AS n "+query).bind(...args).first();
      const rows=await db.prepare(`SELECT t.peer AS id,COALESCE(u.name,CASE WHEN m.kind='inbound' THEN m.sender_name ELSE 'Removed account' END) AS name,
        u.email,u.phone,${adminMessageRoleSQL()} AS effective_role,t.unread,m.body AS preview,m.created_at,m.kind,
        CASE WHEN ${adminMessageActiveSQL()} AND ${adminMessageRoleSQL()} IN ('student','teacher') THEN 1 ELSE 0 END AS can_message
        ${query} ORDER BY (t.unread>0) DESC,t.last_id DESC LIMIT ? OFFSET ?`).bind(...args,limit,offset).all();
      kickAdminMessagePush(env,waitUntil);
      return json({success:true,role:"admin",unread:await adminMessageUnread(env,a.user.id,true),page,limit,total:Number(counts?.n||0),
        people:(rows.results||[]).map(r=>({...adminMessageAccount(r),unread:Number(r.unread||0),preview:String(r.preview||"").slice(0,160),created_at:r.created_at,kind:r.kind}))});
    }
    if(view==="broadcasts"){
      const count=await db.prepare("SELECT COUNT(*) AS n FROM edb_admin_messages WHERE kind='broadcast'").first();
      const messages=await db.prepare(`SELECT m.id,m.sender_name,m.body,m.audience,m.created_at,
        (SELECT COUNT(*) FROM edb_admin_message_recipients r WHERE r.message_id=m.id) AS recipients,
        (SELECT COUNT(*) FROM edb_admin_message_recipients r WHERE r.message_id=m.id AND r.read_at IS NOT NULL) AS read_count
        FROM edb_admin_messages m WHERE m.kind='broadcast' ORDER BY m.id DESC LIMIT ? OFFSET ?`).bind(limit,offset).all();
      return json({success:true,page,limit,total:Number(count?.n||0),messages:messages.results||[]});
    }
    workspaceFail("Unknown message view.");
  }
  if(request.method==="PUT"){
    const data=await workspaceBody(request),through=communityCursor(String(data.through_id||""));
    if(!through)workspaceFail("Invalid read receipt.");
    const now=new Date().toISOString();
    if(a.admin){
      const peer=await adminMessagePeer(env,data.peer);
      await db.prepare("UPDATE edb_admin_messages SET admin_read_at=? WHERE kind='inbound' AND participant_id=? AND id<=? AND admin_read_at IS NULL").bind(now,peer.id,through).run();
    }else{
      if(data.peer!==undefined)workspaceFail("You can only read your own messages.",403);
      await db.prepare(`UPDATE edb_admin_message_recipients SET read_at=? WHERE user_id=? AND message_id<=? AND read_at IS NULL
        AND message_id IN (SELECT id FROM edb_admin_messages WHERE kind IN ('direct','broadcast'))`).bind(now,a.user.id,through).run();
    }
    return json({success:true,unread:await adminMessageUnread(env,a.user.id,a.admin)});
  }
  if(request.method!=="POST")return json({success:false,error:"Method not allowed."},405);
  const data=await workspaceBody(request),body=typeof data.message==="string"?data.message.trim():"";
  if(!body||body.length>4000||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(body))workspaceFail("Write a message of 1–4,000 characters.");
  const requestId=data.request_id;
  if(typeof requestId!=="string"||! /^[A-Za-z0-9_-]{16,80}$/.test(requestId))workspaceFail("Missing or invalid send reference.");
  let kind,participant=null,audience=null;
  if(a.admin){
    if(data.kind==="direct"){
      if(typeof data.peer!=="string"||! /^[A-Za-z0-9_-]{1,128}$/.test(data.peer)||data.audience!==undefined)workspaceFail("Choose one recipient.");
      kind="direct";participant=data.peer;
    }else if(data.kind==="broadcast"&&["students","teachers","everyone"].includes(data.audience)&&data.peer===undefined){
      kind="broadcast";audience=data.audience;
    }else workspaceFail("Choose a message recipient or broadcast audience.");
  }else{
    if(data.kind!=="inbound"||data.peer!==undefined||data.audience!==undefined)workspaceFail("You may only send messages to Admin.",403);
    kind="inbound";participant=a.user.id;
  }
  const existing=async()=>{
    const row=await db.prepare("SELECT id,kind,participant_id,audience,body FROM edb_admin_messages WHERE sender_id=? AND request_id=?").bind(a.user.id,requestId).first();
    if(!row)return null;
    if(row.kind!==kind||(row.participant_id||null)!==participant||(row.audience||null)!==audience||row.body!==body)workspaceFail("This send reference was already used for a different message.",409);
    const count=await db.prepare("SELECT COUNT(*) AS n FROM edb_admin_message_recipients WHERE message_id=?").bind(row.id).first();
    return {success:true,id:Number(row.id),...(a.admin?{recipients:Number(count?.n||0)}:{}),replay:true};
  };
  const replay=await existing();if(replay)return json(replay);
  if(kind==="direct"){
    const peer=await adminMessagePeer(env,participant);if(!peer.can_message)workspaceFail("This account cannot receive new messages.",403);
  }
  const now=new Date().toISOString(),cutoff=new Date(Date.now()-60000).toISOString();
  const rate=await db.prepare("SELECT COUNT(*) AS n FROM edb_admin_messages WHERE sender_id=? AND created_at>=? AND (?<>'broadcast' OR kind='broadcast')").bind(a.user.id,cutoff,kind).first();
  if(Number(rate?.n||0)>=(kind==="broadcast"?5:a.admin?40:15))workspaceFail("Too many messages. Please wait a minute and retry.",429);
  await ensureCommunityNoticeSchema(env);
  // Same SQL predicate for both message creation and recipient snapshot. Snapshot
  // occurs in an atomic D1 batch; a failed write cannot send a partial broadcast.
  const roleSQL=adminMessageRoleSQL(),activeSQL=adminMessageActiveSQL();
  const joined="FROM users u LEFT JOIN edb_workspace_users wu ON wu.user_id=u.id";
  let selection,bindings=[];
  if(kind==="direct"){selection=`${activeSQL} AND ${roleSQL} IN ('student','teacher') AND u.id=?`;bindings=[participant];}
  else if(kind==="broadcast"){selection=`${activeSQL} AND ${roleSQL} IN ('student','teacher') AND (?='everyone' OR (?='students' AND ${roleSQL}='student') OR (?='teachers' AND ${roleSQL}='teacher'))`;bindings=[audience,audience,audience];}
  else selection=`${activeSQL} AND u.role IN ('admin','super_admin')`;
  try{
    const insert=`INSERT INTO edb_admin_messages(request_id,sender_id,sender_name,sender_role,kind,participant_id,audience,body,created_at)
      SELECT ?,?,?,?,?,?,?,?,? ${kind==="inbound"?"":`WHERE EXISTS(SELECT 1 ${joined} WHERE ${selection})`}`;
    const result=await db.batch([
      db.prepare(insert).bind(requestId,a.user.id,a.user.name||"Account",a.admin?"admin":a.role,kind,participant,audience,body,now,...(kind==="inbound"?[]:bindings)),
      db.prepare(`INSERT INTO edb_admin_message_recipients(message_id,user_id)
        SELECT (SELECT id FROM edb_admin_messages WHERE sender_id=? AND request_id=?),u.id ${joined}
        WHERE ${selection} AND EXISTS(SELECT 1 FROM edb_admin_messages WHERE sender_id=? AND request_id=?)`).bind(a.user.id,requestId,...bindings,a.user.id,requestId),
      db.prepare(`INSERT INTO edb_admin_message_push_jobs(message_id,expires_at)
        SELECT m.id,? FROM edb_admin_messages m WHERE m.sender_id=? AND m.request_id=?
          AND EXISTS(SELECT 1 FROM edb_community_push_subscriptions s JOIN edb_admin_message_recipients r ON r.user_id=s.user_id WHERE r.message_id=m.id)`).bind(new Date(Date.now()+7200000).toISOString(),a.user.id,requestId)
    ]);
    if(!Number(result[0]?.meta?.changes||0))workspaceFail("No eligible recipients found.",409);
    const sent=await existing();if(!sent)throw Error("Message commit missing.");
    kickAdminMessagePush(env,waitUntil);
    return json({...sent,replay:false},201);
  }catch(e){
    // Concurrent retry can hit the unique key. Return only the original immutable snapshot.
    if(e.workspaceStatus)throw e;
    const settled=await existing();if(settled)return json(settled);
    throw e;
  }
}
async function drainAdminMessagePush(env){
  const vapid=await communityVapid(env);if(!vapid)return;
  await ensureWorkspaceSchema(env);await ensureCommunityNoticeSchema(env);await ensureAdminMessageSchema(env);
  const db=env.DB,now=new Date().toISOString(),lease=randomHex(16),until=new Date(Date.now()+25000).toISOString();
  await db.prepare("DELETE FROM edb_admin_message_push_jobs WHERE expires_at<=?").bind(now).run();
  const job=await db.prepare(`UPDATE edb_admin_message_push_jobs SET lease_until=?,lease_token=?
    WHERE message_id=(SELECT message_id FROM edb_admin_message_push_jobs WHERE expires_at>? AND lease_until<? ORDER BY message_id LIMIT 1)
    RETURNING message_id,cursor`).bind(until,lease,now,now).first();
  if(!job)return;
  try{
    const result=await db.prepare(`SELECT DISTINCT s.id,s.endpoint,s.p256dh,s.auth,s.session_hash FROM edb_admin_message_push_jobs j
      JOIN edb_admin_messages m ON m.id=j.message_id JOIN edb_admin_message_recipients r ON r.message_id=m.id
      JOIN edb_community_push_subscriptions s ON s.user_id=r.user_id AND s.id>j.cursor AND s.vapid_public=? AND s.registered_at<=m.created_at
      JOIN users u ON u.id=s.user_id LEFT JOIN edb_workspace_users wu ON wu.user_id=u.id
      WHERE j.message_id=? AND j.lease_token=? AND ${adminMessageActiveSQL()} AND r.read_at IS NULL
        AND ((m.kind='inbound' AND u.role IN ('admin','super_admin') AND m.admin_read_at IS NULL)
          OR (m.kind IN ('direct','broadcast') AND ${adminMessageRoleSQL()} IN ('student','teacher')))
        AND EXISTS(SELECT 1 FROM sessions se WHERE se.user_id=s.user_id AND se.token_hash=s.session_hash AND se.expires_at>?)
      ORDER BY s.id LIMIT 13`).bind(vapid.publicKey,job.message_id,lease,now).all();
    const candidates=result.results||[],batch=candidates.slice(0,12);
    const deliveries=await Promise.allSettled(batch.map(async s=>({s,status:await pushSend(vapid,s,"admin-message")})));
    const gone=deliveries.filter(x=>x.status==="fulfilled"&&[404,410].includes(x.value.status)).map(x=>x.value.s);
    if(gone.length)await db.batch(gone.map(s=>db.prepare("DELETE FROM edb_community_push_subscriptions WHERE id=? AND session_hash=?").bind(s.id,s.session_hash)));
    if(candidates.length>12)await db.prepare("UPDATE edb_admin_message_push_jobs SET cursor=?,lease_until='',lease_token='' WHERE message_id=? AND lease_token=?").bind(batch.at(-1).id,job.message_id,lease).run();
    else await db.prepare("DELETE FROM edb_admin_message_push_jobs WHERE message_id=? AND lease_token=?").bind(job.message_id,lease).run();
  }catch(e){await db.prepare("UPDATE edb_admin_message_push_jobs SET lease_until='',lease_token='' WHERE message_id=? AND lease_token=?").bind(job.message_id,lease).run().catch(()=>{});throw e;}
}
function kickAdminMessagePush(env,waitUntil){
  if(!env.COMMUNITY_PUSH_VAPID_JWK||typeof waitUntil!=="function")return;
  waitUntil(drainAdminMessagePush(env).catch(()=>console.warn("Admin message push delivery deferred.")));
}

async function handleCommunityNotices(request,env,part,waitUntil){
  const user=await authenticateUser(request,env);if(!user)workspaceFail("Sign in to view notifications.",401);
  await ensureWorkspaceSchema(env);
  const role=await workspaceEffectiveRole(env,user),meta=await workspaceUserMeta(env,user.id);
  if(!["admin","super_admin","teacher","student"].includes(role)||meta?.disabled||meta?.hidden)workspaceFail("Notification access unavailable.",403);
  await ensureCommunityNoticeSchema(env);
  const vapid=await communityVapid(env),db=env.DB;
  if(part==="subscription"){
    const sessionToken=(request.headers.get("Authorization")||"").match(/^Bearer\s+([a-f0-9]{64})$/i)?.[1],sessionHash=await sha256(sessionToken);
    if(request.method==="GET"){
      return json({success:true,push_configured:!!vapid,public_key:vapid?.publicKey||null,account_id:user.id});
    }
    if(!["POST","DELETE"].includes(request.method))return json({success:false,error:"Method not allowed."},405);
    let body;try{const raw=await request.text();if(raw.length>8192)workspaceFail("Subscription too large.",413);body=JSON.parse(raw);}catch(e){if(e.workspaceStatus)throw e;workspaceFail("Invalid subscription.");}
    const endpoint=pushEndpoint(body?.endpoint);if(!endpoint)workspaceFail("Unsupported browser push endpoint.");
    if(request.method==="DELETE"){
      await db.prepare("DELETE FROM edb_community_push_subscriptions WHERE endpoint=? AND user_id=?").bind(endpoint,user.id).run();return json({success:true});
    }
    if(!vapid)workspaceFail("Mobile push is not configured yet. In-app alerts still work.",503);
    const p256dh=body?.keys?.p256dh,auth=body?.keys?.auth;
    try{const pub=pushUnB64(p256dh,65);if(pub[0]!==4)throw Error("Invalid");pushUnB64(auth,16);await crypto.subtle.importKey("raw",pub,{name:"ECDH",namedCurve:"P-256"},false,[]);}catch{workspaceFail("Invalid browser subscription keys.");}
    if(body.public_key!==vapid.publicKey)workspaceFail("Push configuration changed. Refresh and enable alerts again.",409);
    // Clean only expired sessions; a confirmed browser can rebind its device to a renewed login.
    await db.prepare(`DELETE FROM edb_community_push_subscriptions WHERE user_id=? AND NOT EXISTS(
      SELECT 1 FROM sessions se WHERE se.user_id=edb_community_push_subscriptions.user_id AND se.token_hash=edb_community_push_subscriptions.session_hash AND se.expires_at>?)`).bind(user.id,new Date().toISOString()).run();
    const limit=await db.prepare("SELECT COUNT(*) AS n FROM edb_community_push_subscriptions WHERE user_id=? AND endpoint<>?").bind(user.id,endpoint).first();
    if(Number(limit?.n)>=12)workspaceFail("Device limit reached. Disable alerts on an older device first.",409);
    await db.prepare(`INSERT INTO edb_community_push_subscriptions(endpoint,user_id,session_hash,p256dh,auth,vapid_public,registered_at)
      VALUES (?,?,?,?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET user_id=excluded.user_id,session_hash=excluded.session_hash,
      p256dh=excluded.p256dh,auth=excluded.auth,vapid_public=excluded.vapid_public,
      registered_at=CASE WHEN user_id=excluded.user_id AND vapid_public=excluded.vapid_public THEN registered_at ELSE excluded.registered_at END`)
      .bind(endpoint,user.id,sessionHash,p256dh,auth,vapid.publicKey,new Date().toISOString()).run();
    return json({success:true,account_id:user.id});
  }
  if(request.method!=="GET")return json({success:false,error:"Method not allowed."},405);
  const groups=await db.prepare(`SELECT c.id AS course_id,c.name,COUNT(m.id) AS unread,MAX(m.created_at) AS latest
    FROM edb_course_community_messages m JOIN courses c ON c.id=m.course_id JOIN users u ON u.id=?
    LEFT JOIN edb_workspace_users wu ON wu.user_id=u.id LEFT JOIN edb_workspace_courses w ON w.course_id=c.id
    LEFT JOIN edb_course_community_settings cs ON cs.course_id=c.id
    LEFT JOIN edb_community_reads rd ON rd.course_id=c.id AND rd.user_id=u.id
    WHERE m.author_id<>u.id AND m.id>COALESCE(rd.last_read_id,0) AND ${communityRecipientSQL()}
    GROUP BY c.id,c.name ORDER BY latest DESC`).bind(user.id).all();
  const courses=groups.results||[],unread=courses.reduce((a,b)=>a+Number(b.unread||0),0);
  // The popup can also open accessible course discussions with no unread messages.
  // Keep the directory opt-in so background badge polling remains unchanged.
  let available_courses;
  if(new URL(request.url).searchParams.get("directory")==="1"){
    const directory=await db.prepare(`SELECT c.id AS course_id,c.name,COALESCE(cs.enabled,1) AS enabled
      FROM courses c LEFT JOIN edb_workspace_courses w ON w.course_id=c.id
      LEFT JOIN edb_course_community_settings cs ON cs.course_id=c.id
      WHERE COALESCE(w.archived,0)=0 AND (? IN ('admin','super_admin')
        OR (?='teacher' AND w.teacher_id=?)
        OR (?='student' AND c.status='published' AND EXISTS(
          SELECT 1 FROM enrollments e WHERE e.course_id=c.id AND e.student_id=? AND e.status='active')))
      ORDER BY c.name COLLATE NOCASE,c.id`).bind(role,role,user.id,role,user.id).all();
    available_courses=(directory.results||[]).map(c=>({course_id:c.course_id,name:c.name,enabled:Number(c.enabled)!==0}));
  }
  kickCommunityPush(env,waitUntil);
  const private_unread=await adminMessageUnread(env,user.id,["admin","super_admin"].includes(role));
  kickAdminMessagePush(env,waitUntil);
  return json({success:true,role:role==="super_admin"?"admin":role,unread,private_unread,courses,...(available_courses?{available_courses}:{}),push_configured:!!vapid});
}

async function handleCourseCommunity(request,env,courseId,messageId=null,waitUntil=null){
  const a=await communityAccess(request,env,courseId),db=env.DB;
  if(messageId!==null){
    if(request.method!=="DELETE")return json({success:false,error:"Method not allowed."},405);
    if(!a.enabled&&!a.isAdmin)workspaceFail("This community is paused.",403);
    const id=communityCursor(messageId);
    const result=await db.prepare("DELETE FROM edb_course_community_messages WHERE id=? AND course_id=? AND (?=1 OR author_id=?)")
      .bind(id,courseId,a.moderator?1:0,a.user.id).run();
    if(!result.meta?.changes)workspaceFail("Message not found or permission denied.",404);
    return json({success:true});
  }
  if(request.method==="GET"){
    const before=communityCursor(new URL(request.url).searchParams.get("before")),pageSize=50;
    let rows=[];
    if(a.enabled||a.isAdmin){
      const res=before===null?
        await db.prepare("SELECT id,author_id,author_name,author_role,message,created_at FROM edb_course_community_messages WHERE course_id=? ORDER BY id DESC LIMIT ?").bind(courseId,pageSize+1).all():
        await db.prepare("SELECT id,author_id,author_name,author_role,message,created_at FROM edb_course_community_messages WHERE course_id=? AND id<? ORDER BY id DESC LIMIT ?").bind(courseId,before,pageSize+1).all();
      rows=res.results||[];
    }
    kickCommunityPush(env,waitUntil);
    const hasOlder=rows.length>pageSize;
    const messages=rows.slice(0,pageSize).reverse().map(row=>({id:row.id,author:row.author_name,role:row.author_role,text:row.message,created_at:row.created_at,mine:row.author_id===a.user.id,can_delete:a.moderator||row.author_id===a.user.id}));
    return json({success:true,course:{id:a.course.id,name:a.course.name},role:a.role,enabled:a.enabled,can_manage:a.isAdmin,can_post:a.enabled,messages,has_older:hasOlder});
  }
  if(!["POST","PUT"].includes(request.method))return json({success:false,error:"Method not allowed."},405);
  if(Number(request.headers.get("Content-Length")||0)>24576)workspaceFail("Message request is too large.",413);
  let body;try{const raw=await request.text();if(raw.length>24576)workspaceFail("Message request is too large.",413);body=JSON.parse(raw);}catch(e){if(e.workspaceStatus)throw e;workspaceFail("Invalid request.");}
  if(request.method==="PUT"){
    if(!a.isAdmin)workspaceFail("Administrator permission required.",403);
    if(typeof body?.enabled!=="boolean")workspaceFail("Select an enabled or paused state.");
    await db.prepare(`INSERT INTO edb_course_community_settings(course_id,enabled) VALUES (?,?)
      ON CONFLICT(course_id) DO UPDATE SET enabled=excluded.enabled`).bind(courseId,body.enabled?1:0).run();
    return json({success:true,enabled:body.enabled});
  }
  if(!a.enabled)workspaceFail("This community is paused.",403);
  const text=typeof body?.message==="string"?body.message.trim():"";
  if(!text||text.length>2000||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text))workspaceFail("Enter a message of 1–2,000 characters.");
  await ensureCommunityNoticeSchema(env);
  const now=new Date(),minuteAgo=new Date(now.getTime()-60000).toISOString();
  const inserted=await db.prepare(`INSERT INTO edb_course_community_messages(course_id,author_id,author_name,author_role,message,created_at)
    SELECT ?,?,?,?,?,? WHERE COALESCE((SELECT enabled FROM edb_course_community_settings WHERE course_id=?),1)=1
    AND (SELECT COUNT(*) FROM edb_course_community_messages WHERE author_id=? AND created_at>=?)<12`)
    .bind(courseId,a.user.id,String(a.user.name||"Member").slice(0,150),a.role,text,now.toISOString(),courseId,a.user.id,minuteAgo).run();
  if(!inserted.meta?.changes)workspaceFail("Community paused or message rate limit reached. Try again shortly.",429);
  kickCommunityPush(env,waitUntil);
  return json({success:true},201);
}

// Opt-in Google Drive messaging storage. D1 remains authoritative for
// authentication, current memberships, account eligibility and live sessions.
// No messaging table read/write is performed in Drive mode.
const MD_BRIDGE_VERSION="edb-messaging-v1";
function messagingMode(env){
  const mode=String(env.MESSAGING_STORAGE||"d1").trim().toLowerCase();
  if(!["d1","migrating","drive"].includes(mode))workspaceFail("Invalid MESSAGING_STORAGE configuration.",503);
  return mode;
}
function messagingRouteMode(env){
  const mode=messagingMode(env);
  if(mode==="migrating")workspaceFail("Messaging is temporarily paused while history is being moved to Google Drive.",503);
  return mode;
}
async function messagingHmac(secret,text){
  const enc=new TextEncoder(),key=await crypto.subtle.importKey("raw",enc.encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  return Array.from(new Uint8Array(await crypto.subtle.sign("HMAC",key,enc.encode(text))),b=>b.toString(16).padStart(2,"0")).join("");
}
function messagingSafeEqual(a,b){
  if(typeof a!=="string"||typeof b!=="string"||a.length!==b.length)return false;
  let x=0;for(let i=0;i<a.length;i++)x|=a.charCodeAt(i)^b.charCodeAt(i);return x===0;
}
// Validate the deployment without printing its URL, ID, secret or credentials.
function messagingConnectorConfig(env){
  const urlRaw=env.GOOGLE_MESSAGING_DRIVE_SCRIPT_URL;
  if(typeof urlRaw!=="string"||!urlRaw.trim()){
    workspaceFail("MSG-01 — GOOGLE_MESSAGING_DRIVE_SCRIPT_URL is missing from this deployment. Add it to Production Variables and Secrets, then create a new deployment.",503);
  }
  // Tolerate accidental surrounding quotes/whitespace from a copied setting.
  let value=urlRaw.trim();
  if((value.startsWith('"')&&value.endsWith('"'))||(value.startsWith("'")&&value.endsWith("'")))value=value.slice(1,-1).trim();
  let u;try{u=new URL(value);}catch{
    workspaceFail("MSG-02 — URL value is not a valid full URL. Copy Web app URL from Apps Script > Manage deployments; paste its value, not the variable name.",503);
  }
  if(u.hostname==="script.googleusercontent.com"){
    workspaceFail("MSG-03 — Copied a temporary googleusercontent response URL. Use the original script.google.com Web app URL ending /exec.",503);
  }
  if(u.protocol!=="https:"||u.hostname!=="script.google.com"||u.username||u.password||u.port){
    workspaceFail("MSG-04 — URL must use https://script.google.com. Check that you copied the new Messaging web-app deployment, not a Drive folder or script editor URL.",503);
  }
  if(/\/dev\/?$/.test(u.pathname)){
    workspaceFail("MSG-05 — URL ends with /dev. Copy the deployed Web app /exec URL, not the test deployment.",503);
  }
  // Both personal Google accounts and Google Workspace organization-specific
  // deployment URLs are legitimate on script.google.com. No arbitrary host,
  // credentials, query parameters or redirects are accepted.
  const path=u.pathname.replace(/\/$/,"");
  const normal=/^\/macros\/s\/[A-Za-z0-9_-]+\/exec$/;
  const workspace=/^\/a\/macros\/[A-Za-z0-9.-]+\/s\/[A-Za-z0-9_-]+\/exec$/;
  if(!normal.test(path)&&!workspace.test(path)){
    workspaceFail("MSG-06 — The script.google.com URL is not a deployed web app path. Open Apps Script > Deploy > Manage deployments and copy the URL ending /exec.",503);
  }
  if(u.search||u.hash){
    workspaceFail("MSG-07 — URL contains a query or fragment. Copy the original clean /exec Web app URL from Manage deployments.",503);
  }
  u.pathname=path;
  const rawSecret=env.GOOGLE_MESSAGING_DRIVE_SCRIPT_SECRET;
  if(typeof rawSecret!=="string"||!rawSecret.trim()){
    workspaceFail("MSG-08 — GOOGLE_MESSAGING_DRIVE_SCRIPT_SECRET is missing from this deployment. Add the new Messaging project secret to Production and redeploy.",503);
  }
  let secret=rawSecret.trim();
  if((secret.startsWith('"')&&secret.endsWith('"'))||(secret.startsWith("'")&&secret.endsWith("'")))secret=secret.slice(1,-1).trim();
  if(!/^[a-f0-9]{64}$/.test(secret)){
    workspaceFail("MSG-09 — Secret format invalid. Copy the 64-character VALUE of MESSAGING_DRIVE_SECRET from the same Apps Script project's Script Properties. Never share the value.",503);
  }
  return {u,secret};
}
async function callMessagingDrive(env,action,data={}){
  const {u,secret}=messagingConnectorConfig(env);
  const timestamp=Math.floor(Date.now()/1000),nonce=randomHex(16),payload=JSON.stringify({action,data});
  if(new TextEncoder().encode(payload).length>1800000)workspaceFail("Messaging request is too large. Use a smaller batch.",413);
  const signature=await messagingHmac(secret,MD_BRIDGE_VERSION+"\n"+timestamp+"\n"+nonce+"\n"+payload);
  let response;
  try{
    response=await fetch(u.href,{method:"POST",headers:{"Content-Type":"application/json","Cache-Control":"no-store"},body:JSON.stringify({version:MD_BRIDGE_VERSION,timestamp,nonce,payload,signature}),redirect:"manual",signal:AbortSignal.timeout(25000)});
  }catch{workspaceFail("MSG-10 — Cloudflare could not reach the Apps Script Web app POST endpoint. Check the deployment, permissions and connection.",503);}
  let current=u.href;
  // One-time ContentService response URL. Never forward signed POST data.
  for(let hop=0;[301,302,303,307,308].includes(response.status);hop++){
    if(hop>=4)workspaceFail("MSG-11 — Messaging Drive returned too many redirects.",502);
    const target=response.headers.get("Location");let next;
    try{if(target)next=new URL(target,current);}catch{}
    if(next?.hostname==="accounts.google.com")workspaceFail("MSG-12 — Apps Script requires sign-in. Deploy as Me with Anyone access and signed authentication.",503);
    if(!next||next.protocol!=="https:"||next.hostname!=="script.googleusercontent.com"||next.username||next.password||next.port||(hop===0&&![301,302,303].includes(response.status)))workspaceFail("MSG-13 — Unexpected Messaging Drive redirect. Verify the Web app URL and access settings.",502);
    current=next.href;
    try{response=await fetch(current,{method:"GET",headers:{"Accept":"application/json","Cache-Control":"no-store"},redirect:"manual",signal:AbortSignal.timeout(25000)});}
    catch{workspaceFail("MSG-14 — Cloudflare could not retrieve the one-time Apps Script response. Retry and check Apps Script Executions.",503);}
  }
  if(!response.ok)workspaceFail("MSG-15 — Apps Script returned HTTP "+response.status+". Check the new Messaging Apps Script project > Executions.",503);
  const outer=await response.json().catch(()=>null);
  if(!outer)workspaceFail("MSG-16 — Apps Script returned a non-JSON response. Check Web app access and whether the correct Code.gs was deployed.",503);
  if(outer.error==="Unauthorized connector request.")workspaceFail("MSG-17 — Apps Script rejected the signed request. Re-copy the MESSAGING_DRIVE_SECRET VALUE from this same project into the matching Cloudflare Production secret and redeploy.",503);
  if(outer.nonce!==nonce||typeof outer.response!=="string"||!messagingSafeEqual(outer.signature,await messagingHmac(secret,MD_BRIDGE_VERSION+"\nresponse\n"+nonce+"\n"+outer.response)))workspaceFail("MSG-18 — Signed response authentication failed. Verify that the Web app URL and secret both belong to the same Messaging Apps Script deployment.",503);
  let result;try{result=JSON.parse(outer.response);}catch{workspaceFail("Messaging Drive returned invalid data.",502);}
  if(result.success!==true)workspaceFail(typeof result.error==="string"?result.error:"Messaging Drive operation failed.",[400,403,404,409,413,429,503].includes(result.status)?result.status:503);
  return result.data||{};
}
function messagingActor(auth){return {id:auth.user.id,name:String(auth.user.name||"Account").slice(0,150),role:auth.admin||auth.isAdmin?"admin":auth.role};}
async function driveMessageAuth(request,env){
  const user=await authenticateUser(request,env);if(!user)workspaceFail("Please sign in to use Messages.",401);
  await ensureWorkspaceSchema(env);
  const role=await workspaceEffectiveRole(env,user),meta=await workspaceUserMeta(env,user.id);
  if(!["admin","super_admin","student","teacher"].includes(role)||meta?.hidden||meta?.disabled)workspaceFail("Message access unavailable.",403);
  return {user,role,admin:["admin","super_admin"].includes(role)};
}
async function driveMessagePeer(env,id){
  if(typeof id!=="string"||! /^[A-Za-z0-9_-]{1,128}$/.test(id))workspaceFail("Choose a valid recipient.");
  const row=await env.DB.prepare(`SELECT u.id,u.name,u.email,u.phone,${adminMessageRoleSQL()} AS effective_role,
    CASE WHEN ${adminMessageActiveSQL()} AND ${adminMessageRoleSQL()} IN ('student','teacher') THEN 1 ELSE 0 END AS can_message
    FROM users u LEFT JOIN edb_workspace_users wu ON wu.user_id=u.id WHERE u.id=?`).bind(id).first();
  if(row&&["student","teacher"].includes(row.effective_role))return adminMessageAccount(row);
  const known=await callMessagingDrive(env,"privateKnown",{user:{role:"admin"},peer:id});
  if(!known.known)workspaceFail("Account not found or not a student/teacher.",404);
  return {id,name:row?.name||known.name,email:row?.email||"",phone:workspaceDisplayPhone(row?.phone),role:row?.effective_role||known.role,can_message:false};
}
async function driveCourseAuth(request,env,courseId){
  // This is intentionally a D1 authorization query only: no course-message tables.
  const user=await authenticateUser(request,env);if(!user)workspaceFail("Sign in to use the course community.",401);
  await ensureWorkspaceSchema(env);
  const role=await workspaceEffectiveRole(env,user),isAdmin=["admin","super_admin"].includes(role);
  const course=await env.DB.prepare(`SELECT c.id,c.name,c.status,w.teacher_id,COALESCE(w.archived,0) AS archived
    FROM courses c LEFT JOIN edb_workspace_courses w ON w.course_id=c.id WHERE c.id=?`).bind(courseId).first();
  if(!course)workspaceFail("Course unavailable.",404);
  const meta=await workspaceUserMeta(env,user.id);
  if(meta?.disabled||meta?.hidden)workspaceFail("Course access is unavailable for this account.",403);
  if(!isAdmin){
    if(course.archived)workspaceFail("Course unavailable.",403);
    if(role==="teacher"){if(course.teacher_id!==user.id)workspaceFail("This discussion is for assigned course members only.",403);}
    else if(role==="student"){
      if(course.status!=="published")workspaceFail("Course unavailable.",403);
      if(!await env.DB.prepare("SELECT 1 AS active FROM enrollments WHERE course_id=? AND student_id=? AND status='active' LIMIT 1").bind(courseId,user.id).first())workspaceFail("You need an active enrollment in this course.",403);
    }else workspaceFail("This discussion is for course members only.",403);
  }
  return {user,role:isAdmin?"admin":role,isAdmin,course:{id:course.id,name:course.name}};
}
async function handleDriveCourseCommunity(request,env,courseId,messageId,waitUntil){
  const a=await driveCourseAuth(request,env,courseId),base={user:messagingActor(a),course:a.course};
  if(messageId!==null){
    if(request.method!=="DELETE")return json({success:false,error:"Method not allowed."},405);
    return json({success:true,...await callMessagingDrive(env,"courseDelete",{...base,id:communityCursor(messageId)})});
  }
  if(request.method==="GET"){
    const result=await callMessagingDrive(env,"courseGet",{...base,before:communityCursor(new URL(request.url).searchParams.get("before"))});
    kickMessagingDrivePush(env,waitUntil,"community");return json({success:true,...result});
  }
  if(!["POST","PUT"].includes(request.method))return json({success:false,error:"Method not allowed."},405);
  const body=await workspaceBody(request);
  if(request.method==="PUT"){
    if(!a.isAdmin)workspaceFail("Administrator permission required.",403);if(typeof body.enabled!=="boolean")workspaceFail("Select an enabled or paused state.");
    return json({success:true,...await callMessagingDrive(env,"courseSet",{...base,enabled:body.enabled})});
  }
  const text=typeof body.message==="string"?body.message.trim():"";
  if(!text||text.length>2000||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text))workspaceFail("Enter a message of 1–2,000 characters.");
  const requestId=body.request_id;if(requestId!==undefined&&(typeof requestId!=="string"||! /^[A-Za-z0-9_-]{16,80}$/.test(requestId)))workspaceFail("Invalid send reference.");
  const result=await callMessagingDrive(env,"courseSend",{...base,message:text,request_id:requestId||null});
  kickMessagingDrivePush(env,waitUntil,"community");return json({success:true,...result},result.replay?200:201);
}
async function handleDriveCommunityRead(request,env,id){
  if(request.method!=="PUT")return json({success:false,error:"Method not allowed."},405);
  const a=await driveCourseAuth(request,env,id),data=await workspaceBody(request),through=communityCursor(String(data.through_id||""));
  if(!through)workspaceFail("Invalid read receipt.");
  return json({success:true,...await callMessagingDrive(env,"courseRead",{user:messagingActor(a),course:a.course,through_id:through})});
}
async function driveMessageRecipients(env,kind,participant,audience){
  const role=adminMessageRoleSQL(),active=adminMessageActiveSQL(),joined="FROM users u LEFT JOIN edb_workspace_users wu ON wu.user_id=u.id";
  let query,bindings;
  if(kind==="direct"){query=`${active} AND ${role} IN ('student','teacher') AND u.id=?`;bindings=[participant];}
  else if(kind==="broadcast"){query=`${active} AND ${role} IN ('student','teacher') AND (?='everyone' OR (?='students' AND ${role}='student') OR (?='teachers' AND ${role}='teacher'))`;bindings=[audience,audience,audience];}
  else{query=`${active} AND u.role IN ('admin','super_admin')`;bindings=[];}
  const res=await env.DB.prepare("SELECT u.id "+joined+" WHERE "+query+" ORDER BY u.id LIMIT 10001").bind(...bindings).all();
  const ids=(res.results||[]).map(r=>r.id);
  if(ids.length>10000)workspaceFail("Audience exceeds the safe broadcast batch size. Contact support before sending.",413);
  return ids;
}
async function handleDrivePrivateMessages(request,env,waitUntil){
  const a=await driveMessageAuth(request,env),db=env.DB,user=messagingActor(a);
  if(request.method==="GET"){
    const p=new URL(request.url).searchParams,view=p.get("view")||(a.admin?"inbox":"thread");
    if(view==="unread"){const data=await callMessagingDrive(env,"privateUnread",{user});kickMessagingDrivePush(env,waitUntil,"admin-message");return json({success:true,...data});}
    if(view==="thread"){
      const supplied=p.get("peer");if(!a.admin&&supplied!==null)workspaceFail("You can only access your own conversation.",403);
      const peer=a.admin?await driveMessagePeer(env,supplied):null;
      const data=await callMessagingDrive(env,"privateThread",{user,peer:peer?.id||null,before:communityCursor(p.get("before"))});
      kickMessagingDrivePush(env,waitUntil,"admin-message");return json({success:true,...data,peer});
    }
    if(!a.admin)workspaceFail("Administrator permission required.",403);
    const page=adminMessagePage(p),limit=25,q=adminMessageSearch(p),offset=(page-1)*limit,role=adminMessageRoleSQL(),active=adminMessageActiveSQL(),join="FROM users u LEFT JOIN edb_workspace_users wu ON wu.user_id=u.id";
    if(view==="audience"){
      const r=await db.prepare(`SELECT COALESCE(SUM(CASE WHEN ${role}='student' THEN 1 ELSE 0 END),0) AS students,
        COALESCE(SUM(CASE WHEN ${role}='teacher' THEN 1 ELSE 0 END),0) AS teachers ${join} WHERE ${active}`).first();
      return json({success:true,students:Number(r?.students||0),teachers:Number(r?.teachers||0)});
    }
    const searchSQL="(instr(lower(COALESCE(u.name,'')),?)>0 OR instr(lower(COALESCE(u.email,'')),?)>0 OR instr(CASE WHEN u.phone LIKE 'edb-unassigned:%' THEN '' ELSE COALESCE(u.phone,'') END,?)>0 OR instr(lower(u.id),?)>0)";
    if(view==="people"){
      if(q.length<2)return json({success:true,people:[],page,limit,total:0});
      const where=`${join} WHERE ${active} AND ${role} IN ('student','teacher') AND ${searchSQL}`;
      const args=[q,q,q,q],count=await db.prepare("SELECT COUNT(*) AS n "+where).bind(...args).first();
      const rows=await db.prepare(`SELECT u.id,u.name,u.email,u.phone,${role} AS effective_role,1 AS can_message ${where} ORDER BY u.name COLLATE NOCASE,u.id LIMIT ? OFFSET ?`).bind(...args,limit,offset).all();
      return json({success:true,people:(rows.results||[]).map(adminMessageAccount),page,limit,total:Number(count?.n||0)});
    }
    if(view==="inbox"){
      let filter=null;
      if(q){const rows=await db.prepare("SELECT u.id "+join+" WHERE "+searchSQL+" ORDER BY u.id LIMIT 10001").bind(q,q,q,q).all();filter=(rows.results||[]).map(r=>r.id);if(filter.length>10000)workspaceFail("Search is too broad. Enter a more specific name.",400);}
      const d=await callMessagingDrive(env,"privateInbox",{user,filter,page});
      const ids=(d.people||[]).map(r=>r.id);
      const current=ids.length?await db.prepare(`SELECT u.id,u.name,u.email,u.phone,${role} AS effective_role,
        CASE WHEN ${active} AND ${role} IN ('student','teacher') THEN 1 ELSE 0 END AS can_message ${join} WHERE u.id IN (${ids.map(()=>"?").join(",")})`).bind(...ids).all():{results:[]};
      const map=new Map((current.results||[]).map(r=>[r.id,adminMessageAccount(r)]));
      const people=(d.people||[]).map(r=>({...r,...(map.get(r.id)||{id:r.id,name:r.name||"Removed account",email:"",phone:"",role:"unknown",can_message:false})}));
      kickMessagingDrivePush(env,waitUntil,"admin-message");return json({success:true,...d,people});
    }
    if(view==="broadcasts")return json({success:true,...await callMessagingDrive(env,"privateBroadcasts",{user,page})});
    workspaceFail("Unknown message view.");
  }
  if(request.method==="PUT"){
    const data=await workspaceBody(request),through=communityCursor(String(data.through_id||""));if(!through)workspaceFail("Invalid read receipt.");
    let peer=null;
    if(a.admin)peer=(await driveMessagePeer(env,data.peer)).id;else if(data.peer!==undefined)workspaceFail("You can only read your own messages.",403);
    return json({success:true,...await callMessagingDrive(env,"privateReceipt",{user,peer,through_id:through})});
  }
  if(request.method!=="POST")return json({success:false,error:"Method not allowed."},405);
  const d=await workspaceBody(request),body=typeof d.message==="string"?d.message.trim():"";
  if(!body||body.length>4000||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(body))workspaceFail("Write a message of 1–4,000 characters.");
  if(typeof d.request_id!=="string"||! /^[A-Za-z0-9_-]{16,80}$/.test(d.request_id))workspaceFail("Missing or invalid send reference.");
  let kind,participant=null,audience=null;
  if(a.admin){
    if(d.kind==="direct"&&typeof d.peer==="string"&&/^[A-Za-z0-9_-]{1,128}$/.test(d.peer)&&d.audience===undefined){kind="direct";participant=d.peer;}
    else if(d.kind==="broadcast"&&["students","teachers","everyone"].includes(d.audience)&&d.peer===undefined){kind="broadcast";audience=d.audience;}
    else workspaceFail("Choose a message recipient or broadcast audience.");
  }else{
    if(d.kind!=="inbound"||d.peer!==undefined||d.audience!==undefined)workspaceFail("You may only send messages to Admin.",403);
    kind="inbound";participant=a.user.id;
  }
  const recipient_ids=await driveMessageRecipients(env,kind,participant,audience);
  if(kind==="direct"&&!recipient_ids.length)await driveMessagePeer(env,participant);
  const result=await callMessagingDrive(env,"privateSend",{user,kind,participant_id:participant,audience,message:body,request_id:d.request_id,recipient_ids});
  kickMessagingDrivePush(env,waitUntil,"admin-message");return json({success:true,...result},result.replay?200:201);
}
async function handleDriveCommunityNotices(request,env,part,waitUntil){
  const a=await driveMessageAuth(request,env),user=messagingActor(a),db=env.DB,vapid=await communityVapid(env);
  if(part==="subscription"){
    if(request.method==="GET")return json({success:true,push_configured:!!vapid,public_key:vapid?.publicKey||null,account_id:user.id});
    if(!["POST","DELETE"].includes(request.method))return json({success:false,error:"Method not allowed."},405);
    const body=await workspaceBody(request),endpoint=pushEndpoint(body.endpoint);if(!endpoint)workspaceFail("Unsupported browser push endpoint.");
    if(request.method==="DELETE")return json({success:true,...await callMessagingDrive(env,"subscriptionDelete",{user,endpoint})});
    if(!vapid)workspaceFail("Mobile push is not configured yet. In-app alerts still work.",503);
    const p256dh=body?.keys?.p256dh,auth=body?.keys?.auth;
    try{const pub=pushUnB64(p256dh,65);if(pub[0]!==4)throw Error("Invalid");pushUnB64(auth,16);await crypto.subtle.importKey("raw",pub,{name:"ECDH",namedCurve:"P-256"},false,[]);}catch{workspaceFail("Invalid browser subscription keys.");}
    if(body.public_key!==vapid.publicKey)workspaceFail("Push configuration changed. Refresh and enable alerts again.",409);
    const token=(request.headers.get("Authorization")||"").match(/^Bearer\s+([a-f0-9]{64})$/i)?.[1],sessionHash=await sha256(token);
    const sessions=await db.prepare("SELECT token_hash FROM sessions WHERE user_id=? AND expires_at>?").bind(user.id,new Date().toISOString()).all();
    const valid_hashes=(sessions.results||[]).map(s=>s.token_hash);
    await callMessagingDrive(env,"subscriptionSave",{user,subscription:{endpoint,p256dh,auth,vapid_public:vapid.publicKey,session_hash:sessionHash},valid_hashes});
    return json({success:true,account_id:user.id});
  }
  if(request.method!=="GET")return json({success:false,error:"Method not allowed."},405);
  const directory=await db.prepare(`SELECT c.id AS course_id,c.name FROM courses c LEFT JOIN edb_workspace_courses w ON w.course_id=c.id
    WHERE COALESCE(w.archived,0)=0 AND (?='admin' OR (?='teacher' AND w.teacher_id=?)
      OR (?='student' AND c.status='published' AND EXISTS(SELECT 1 FROM enrollments e WHERE e.course_id=c.id AND e.student_id=? AND e.status='active')))
    ORDER BY c.name COLLATE NOCASE,c.id`).bind(user.role,user.role,user.id,user.role,user.id).all();
  const result=await callMessagingDrive(env,"notices",{user,courses:directory.results||[],directory:new URL(request.url).searchParams.get("directory")==="1"});
  // One claim per poll; both types have their own queues. Actual push is optional.
  kickMessagingDrivePush(env,waitUntil,"community");kickMessagingDrivePush(env,waitUntil,"admin-message");
  return json({success:true,...result,push_configured:!!vapid});
}
async function messagingPushAllowed(env,job,s){
  // Every device is re-authorized against the current D1 account, session and
  // enrollment immediately before delivery. Drive never grants access.
  const db=env.DB,role=adminMessageRoleSQL(),active=adminMessageActiveSQL(),now=new Date().toISOString();
  if(job.kind==="community"){
    const row=await db.prepare(`SELECT 1 AS eligible FROM users u JOIN sessions se ON se.user_id=u.id
      LEFT JOIN edb_workspace_users wu ON wu.user_id=u.id
      JOIN courses c ON c.id=? LEFT JOIN edb_workspace_courses w ON w.course_id=c.id
      WHERE u.id=? AND se.token_hash=? AND se.expires_at>? AND ${active} AND COALESCE(w.archived,0)=0
      AND (u.role IN ('admin','super_admin') OR (${role}='teacher' AND w.teacher_id=u.id)
       OR (${role}='student' AND c.status='published' AND EXISTS(SELECT 1 FROM enrollments e WHERE e.course_id=c.id AND e.student_id=u.id AND e.status='active'))) LIMIT 1`).bind(job.course_id,s.user_id,s.session_hash,now).first();
    return !!row;
  }
  const row=await db.prepare(`SELECT 1 AS eligible FROM users u JOIN sessions se ON se.user_id=u.id LEFT JOIN edb_workspace_users wu ON wu.user_id=u.id
    WHERE u.id=? AND se.token_hash=? AND se.expires_at>? AND ${active} AND (${job.message_kind==="inbound"?"u.role IN ('admin','super_admin')":role+" IN ('student','teacher')"}) LIMIT 1`).bind(s.user_id,s.session_hash,now).first();
  return !!row;
}
async function drainMessagingDrivePush(env,kind){
  const vapid=await communityVapid(env);if(!vapid)return;
  const data=await callMessagingDrive(env,"pushClaim",{kind,public_key:vapid.publicKey,lease:randomHex(16)}),job=data.job;
  if(!job)return;
  const candidates=job.subscriptions||[],gone=[];
  const deliveries=await Promise.allSettled(candidates.map(async s=>{
    if(!await messagingPushAllowed(env,job,s))return;
    const status=await pushSend(vapid,s,kind);if([404,410].includes(status))gone.push({id:s.id,session_hash:s.session_hash});
  }));
  // A bounded, best-effort batch. The message remains stored regardless of push.
  await callMessagingDrive(env,"pushFinish",{kind,id:job.id,lease:job.lease,cursor:job.cursor,more:job.more,gone});
}
let messagingKickTimes=new WeakMap();
function kickMessagingDrivePush(env,waitUntil,kind){
  if(!env.COMMUNITY_PUSH_VAPID_JWK||typeof waitUntil!=="function")return;
  // Coalesce repeated polls within a worker instance, not a hard delivery guarantee.
  const db=env.DB,clock=messagingKickTimes.get(db)||{};
  if(Date.now()-(clock[kind]||0)<8000)return;bracketClock();
  function bracketClock(){clock[kind]=Date.now();messagingKickTimes.set(db,clock);}
  waitUntil(drainMessagingDrivePush(env,kind).catch(()=>console.warn("Messaging Drive notification delivery deferred.")));
}
// Read-only export of the old D1 message data. Freeze the legacy routes before
// exporting; the source remains intact. No passwords/session tokens are exported.
const MESSAGING_MIGRATION_TABLES={
  CourseSettings:{table:"edb_course_community_settings",cols:"course_id,enabled",sort:"course_id"},
  CourseMessages:{table:"edb_course_community_messages",cols:"id,course_id,author_id,author_name,author_role,message,created_at",sort:"id"},
  CourseReads:{table:"edb_community_reads",cols:"user_id,course_id,last_read_id",sort:"course_id,user_id"},
  PrivateMessages:{table:"edb_admin_messages",cols:"id,request_id,sender_id,sender_name,sender_role,kind,participant_id,audience,body,created_at,admin_read_at",sort:"id"},
  Recipients:{table:"edb_admin_message_recipients",cols:"message_id,user_id,read_at",sort:"message_id,user_id"},
  Subscriptions:{table:"edb_community_push_subscriptions",cols:"id,endpoint,user_id,session_hash,p256dh,auth,vapid_public,registered_at",sort:"id"}
};
async function messagingMigrationCounts(env){
  await ensureCommunityNoticeSchema(env);await ensureAdminMessageSchema(env);
  const pairs=await Promise.all(Object.entries(MESSAGING_MIGRATION_TABLES).map(async([key,t])=>[key,Number((await env.DB.prepare("SELECT COUNT(*) AS n FROM "+t.table).first())?.n||0)]));
  return Object.fromEntries(pairs);
}
async function handleMessagingMigration(request,env){
  const auth=await requireSuperAdmin(request,env);if(auth.error)return auth.error;
  const mode=messagingMode(env);
  if(request.method==="GET"){
    const drive=await callMessagingDrive(env,"status",{});return json({success:true,mode,drive});
  }
  if(request.method!=="POST")return json({success:false,error:"Method not allowed."},405);
  if(mode!=="migrating")workspaceFail("Set MESSAGING_STORAGE=migrating in Cloudflare Production and redeploy before copying history.",409);
  const d=await workspaceBody(request);
  if(d.action==="start"){
    const expected=await messagingMigrationCounts(env);return json({success:true,mode,drive:await callMessagingDrive(env,"migrationStart",{expected})});
  }
  if(d.action==="batch"){
    const table=MESSAGING_MIGRATION_TABLES[d.table],offset=Number(d.offset);
    if(!table||!Number.isSafeInteger(offset)||offset<0)workspaceFail("Invalid migration batch.");
    const result=await env.DB.prepare("SELECT "+table.cols+" FROM "+table.table+" ORDER BY "+table.sort+" LIMIT 100 OFFSET ?").bind(offset).all();
    const rows=result.results||[];if(!rows.length)workspaceFail("No rows at this migration offset.",409);
    return json({success:true,mode,drive:await callMessagingDrive(env,"migrationBatch",{table:d.table,offset,rows})});
  }
  if(d.action==="finish"){
    const expected=await messagingMigrationCounts(env),sequences={};
    try{const seq=await env.DB.prepare("SELECT name,seq FROM sqlite_sequence WHERE name IN ('edb_course_community_messages','edb_admin_messages','edb_community_push_subscriptions')").all();
      const names={edb_course_community_messages:"CourseMessages",edb_admin_messages:"PrivateMessages",edb_community_push_subscriptions:"Subscriptions"};
      for(const r of seq.results||[])sequences[names[r.name]]=Number(r.seq)||0;
    }catch{}
    return json({success:true,mode,drive:await callMessagingDrive(env,"migrationFinish",{expected,sequences})});
  }
  workspaceFail("Unknown migration action.");
}

// Future releases are metadata-only: no lesson/asset IDs, Drive IDs, URLs,
// filenames or storage keys are returned. Only active enrolments in published
// courses are eligible. The existing media/content/progress gates remain intact.
async function listStudentUpcoming(env,studentId,now,courseId=null){
  await ensureCourseAssetSchema(env);
  await ensureCourseScheduleSchema(env);
  const result=await env.DB.prepare(`
    WITH future_items AS (
      SELECT m.course_id,m.id AS module_id,m.title AS module_title,
             'video' AS kind,l.title,s.publish_at
      FROM edb_course_content_schedule s
      JOIN lessons l ON l.id=s.content_id
      JOIN modules m ON m.id=l.module_id
      WHERE s.kind='video' AND s.publish_at>?
      UNION ALL
      SELECT a.course_id,m.id,m.title,'material',a.title,s.publish_at
      FROM edb_course_content_schedule s
      JOIN edb_course_assets a ON a.id=s.content_id AND a.kind='material'
      JOIN modules m ON m.id=a.module_id AND m.course_id=a.course_id
      WHERE s.kind='material' AND s.publish_at>?
    )
    SELECT f.course_id,c.name AS course_name,f.module_id,f.module_title,
           f.kind,f.title,f.publish_at
    FROM future_items f JOIN courses c ON c.id=f.course_id
    WHERE c.status='published' AND (? IS NULL OR c.id=?)
      AND EXISTS (SELECT 1 FROM enrollments e WHERE e.course_id=c.id
                  AND e.student_id=? AND e.status='active')
    ORDER BY f.publish_at ASC,c.name,f.module_title,f.title,f.kind
  `).bind(now,now,courseId,courseId,studentId).all();
  return (result.results||[]).map(row=>({
    course_id:row.course_id,course_name:row.course_name,
    module_id:row.module_id,module_title:row.module_title,
    kind:row.kind,title:row.title,publish_at:new Date(Number(row.publish_at)).toISOString()
  }));
}
async function handleStudentUpcoming(request,env){
  const auth=await requireProgressStudent(request,env);
  if(auth.error)return auth.error;
  const now=Date.now();
  const upcoming=await listStudentUpcoming(env,auth.user.id,now);
  return json({success:true,server_now:now,upcoming});
}

async function handleStudentCourseContent(request, env, courseId) {
  const user = await authenticateUser(request, env);
  if (!user) return json({ success: false, error: "Please login to access course lessons." }, 401);
  const course = await env.DB.prepare(
    "SELECT c.id, c.name, c.description, c.thumbnail_url FROM courses c JOIN enrollments e ON e.course_id = c.id WHERE c.id = ? AND e.student_id = ? AND e.status = 'active' AND c.status='published' LIMIT 1"
  ).bind(courseId, user.id).first();
  if (!course) return json({ success: false, error: "You do not have active access to this course." }, 403);
  await ensureCourseAssetSchema(env);await ensureCourseScheduleSchema(env);
  const now=Date.now();
  const result = await env.DB.prepare(`
    SELECT m.id AS module_id, m.title AS module_title, m.sort_order AS module_sort_order,
           l.id AS lesson_id, l.title AS lesson_title, l.youtube_video_id, l.duration,
           l.sort_order AS lesson_sort_order
    FROM modules m
    LEFT JOIN lessons l ON l.module_id = m.id
      AND COALESCE((SELECT s.publish_at<=? FROM edb_course_content_schedule s WHERE s.kind='video' AND s.content_id=l.id),l.status='published')
    WHERE m.course_id = ?
    ORDER BY m.sort_order, m.rowid, l.sort_order, l.rowid
  `).bind(now,courseId).all();
  const modules = [];
  const byId = new Map();
  for (const row of (result.results || [])) {
    let item = byId.get(row.module_id);
    if (!item) {
      item = { id: row.module_id, title: row.module_title, sort_order: row.module_sort_order, lessons: [] };
      byId.set(row.module_id, item);
      modules.push(item);
    }
    if (row.lesson_id) item.lessons.push({
      id: row.lesson_id, title: row.lesson_title,
      youtube_video_id: row.youtube_video_id, duration: row.duration,
      sort_order: row.lesson_sort_order,
      embed_url: privateCourseVideo(row.youtube_video_id) ? null : getLessonEmbedUrl(row.youtube_video_id),
      video_provider: privateCourseVideo(row.youtube_video_id) ? "private_upload" : String(row.youtube_video_id || "").startsWith("drive:") ? "google_drive" : "youtube",
      media_url: privateCourseVideo(row.youtube_video_id) ? "/api/course-media/file/"+encodeURIComponent(row.lesson_id) : null
    });
  }
  const materials=await env.DB.prepare("SELECT a.* FROM edb_course_assets a JOIN modules m ON m.id=a.module_id AND m.course_id=a.course_id WHERE a.course_id=? AND a.kind='material' AND COALESCE((SELECT s.publish_at<=? FROM edb_course_content_schedule s WHERE s.kind='material' AND s.content_id=a.id),a.status='published') ORDER BY a.sort_order,a.created_at,a.id").bind(courseId,now).all();
  for(const m of modules){m.materials=[];m.upcoming=[];}
  for(const a of materials.results||[])byId.get(a.module_id)?.materials.push(courseAssetPublic(a));
  for(const item of await listStudentUpcoming(env,user.id,now,courseId)){
    byId.get(item.module_id)?.upcoming.push({kind:item.kind,title:item.title,publish_at:item.publish_at});
  }
  return json({ success: true, course, modules,server_now:now });
}

// =====================================================
// STUDENT COURSE CATALOG + ENROLMENT + MANUAL PAYMENTS
// =====================================================
async function handleGetCourseCatalog(request, env) {
  const user = await authenticateUser(request, env);
  if (!user) return json({ success:false, error:"Please login to view courses." },401);
  await ensureWorkspaceSchema(env);
  const result = await env.DB.prepare(`
    SELECT c.id,c.name,c.description,c.fee,c.thumbnail_url,c.qr_image_url,
      CASE WHEN EXISTS (
        SELECT 1 FROM enrollments e WHERE e.course_id=c.id AND e.student_id=? AND e.status='active'
      ) THEN 1 ELSE 0 END AS is_enrolled,
      CASE WHEN EXISTS (SELECT 1 FROM enrollments e WHERE e.course_id=c.id AND e.student_id=? AND e.status='inactive')
        AND NOT EXISTS (SELECT 1 FROM enrollments e WHERE e.course_id=c.id AND e.student_id=? AND e.status='active')
        THEN 1 ELSE 0 END AS access_removed,
      (SELECT CASE WHEN COALESCE(w.refunded,0)=1 THEN 'refunded' ELSE p.status END
       FROM payment_requests p LEFT JOIN edb_workspace_payments w ON w.payment_id=p.id
       WHERE p.course_id=c.id AND p.student_id=? AND COALESCE(w.hidden,0)=0 ORDER BY p.submitted_at DESC LIMIT 1) AS payment_status
    FROM courses c WHERE c.status='published' ORDER BY c.created_at DESC
  `).bind(user.id,user.id,user.id,user.id).all();
  return json({ success:true, courses:result.results||[] });
}

async function handleFreeCourseEnrolment(request, env, courseId) {
  const user=await authenticateUser(request,env);
  if(!user) return json({success:false,error:"Please login to enrol."},401);
  if(user.role!=="student")return json({success:false,error:"Student account required."},403);
  const course=await env.DB.prepare("SELECT id,name,fee,status FROM courses WHERE id=?").bind(courseId).first();
  if(!course || course.status!=='published') return json({success:false,error:"Course not found or not available."},404);
  if(Number(course.fee)!==0) return json({success:false,error:"This is a paid course. Please use Buy Now."},400);
  const existing=await env.DB.prepare("SELECT id FROM enrollments WHERE student_id=? AND course_id=? AND status='active' LIMIT 1").bind(user.id,courseId).first();
  if(existing) return json({success:true,message:"You are already enrolled.",already_enrolled:true});
  const now = new Date().toISOString();
  // Recheck inside the insert: a removed enrollment must be restored by an admin,
  // and repeated free enrollment requests must not insert duplicate active rows.
  const added=await env.DB.prepare(`INSERT INTO enrollments (id,student_id,course_id,status,access_type,approved_at,approved_by)
    SELECT ?,?,?,'active','lifetime',?,? WHERE NOT EXISTS
      (SELECT 1 FROM enrollments WHERE student_id=? AND course_id=? AND status IN ('active','inactive'))`)
    .bind(randomHex(16),user.id,courseId,now,user.id,user.id,courseId).run();
  if(!added.meta?.changes){
    const active=await env.DB.prepare("SELECT id FROM enrollments WHERE student_id=? AND course_id=? AND status='active' LIMIT 1").bind(user.id,courseId).first();
    if(active)return json({success:true,message:"You are already enrolled.",already_enrolled:true});
    return json({success:false,error:"Your access to this course was removed. Please contact the administrator to restore it."},409);
  }
  return json({success:true,message:"Free course enrolment successful.",course_id:courseId},201);
}

async function handleSubmitCoursePayment(request, env) {
  const user=await authenticateUser(request,env);
  if(!user) return json({success:false,error:"Please login to submit payment."},401);
  if(user.role!=="student")return json({success:false,error:"Student account required."},403);
  let data={}; try{data=await request.json();}catch{return json({success:false,error:"Invalid payment details."},400);}
  const courseId=String(data.course_id||'').trim();
  const utr=String(data.utr_number||'').trim().replace(/\s+/g,'').toUpperCase();
  const amount=Number(data.amount);
  const studentName=String(data.student_name||'').trim();
  const mobile=String(data.mobile||'').trim();
  if(!courseId || !utr || utr.length<6 || utr.length>80) return json({success:false,error:"Enter a valid UTR / transaction reference."},400);
  if(!studentName || studentName.length>100 || mobile!==String(user.phone||'')) return json({success:false,error:"Enter your registered name and registered mobile number."},400);
  const course=await env.DB.prepare("SELECT id,name,fee,status,qr_image_url FROM courses WHERE id=?").bind(courseId).first();
  if(!course || course.status!=='published') return json({success:false,error:"Course not found or unavailable."},404);
  if(Number(course.fee)<=0) return json({success:false,error:"This course is free. Use Enrol Free."},400);
  if(amount!==Number(course.fee)) return json({success:false,error:"Payment amount does not match the course fee."},400);
  if(!course.qr_image_url) return json({success:false,error:"Payment QR is not available yet. Please contact support."},409);
  const enrolled=await env.DB.prepare("SELECT id FROM enrollments WHERE student_id=? AND course_id=? AND status='active' LIMIT 1").bind(user.id,courseId).first();
  if(enrolled) return json({success:false,error:"You are already enrolled in this course."},409);
  const removed=await env.DB.prepare("SELECT id FROM enrollments WHERE student_id=? AND course_id=? AND status='inactive' LIMIT 1").bind(user.id,courseId).first();
  if(removed)return json({success:false,error:"Your access to this course was removed. Contact the administrator before making any further payment."},409);
  const duplicate=await env.DB.prepare("SELECT id FROM payment_requests WHERE upper(utr_number)=? LIMIT 1").bind(utr).first();
  if(duplicate) return json({success:false,error:"This UTR / transaction reference has already been submitted."},409);
  await ensureWorkspaceSchema(env);
  const pending=await env.DB.prepare(`SELECT p.id FROM payment_requests p LEFT JOIN edb_workspace_payments w ON w.payment_id=p.id
    WHERE p.student_id=? AND p.course_id=? AND p.status='pending' AND COALESCE(w.hidden,0)=0 LIMIT 1`).bind(user.id,courseId).first();
  if(pending) return json({success:false,error:"A payment request for this course is already pending approval."},409);
  await env.DB.prepare(`INSERT INTO payment_requests (id,student_id,course_id,amount,utr_number,screenshot_key,status) VALUES (?,?,?,?,?,?,'pending')`)
    .bind(randomHex(16),user.id,courseId,amount,utr,'').run();
  return json({success:true,message:"Payment details submitted. Your request is pending verification."},201);
}

// Student-owned fee receipts, derived from the existing immutable approved
// payment ledger. No payment approval, enrollment, tax or refund transfer here.
async function studentInvoiceAccount(request,env){
  const user=await authenticateUser(request,env);
  if(!user)workspaceFail("Please sign in to view your payments.",401);
  if(user.role!=="student")workspaceFail("Student account required.",403);
  await ensureWorkspaceSchema(env);
  const meta=await workspaceUserMeta(env,user.id);
  if(meta?.disabled||meta?.hidden)workspaceFail("Student account unavailable.",403);
  return user;
}
function studentInvoicePaise(row){
  const net=Math.round(Number(row.amount)*100);
  if(!Number.isSafeInteger(net)||net<=0||net>10000000000||Math.abs(Number(row.amount)*100-net)>0.00002)return null;
  const gross=row.gross_paise==null?net:Number(row.gross_paise),discount=row.discount_paise==null?0:Number(row.discount_paise);
  if(!Number.isSafeInteger(gross)||!Number.isSafeInteger(discount)||gross<=0||discount<0||gross-discount!==net)return null;
  return {gross_paise:gross,discount_paise:discount,net_paise:net};
}
async function studentInvoiceLedger(env,userId){
  const db=env.DB;
  const [ledger,batches]=await Promise.all([
    db.prepare(`SELECT p.id,p.course_id,p.amount,p.utr_number,
      CASE WHEN COALESCE(w.refunded,0)=1 THEN 'refunded' ELSE p.status END AS status,
      p.submitted_at,p.verified_at,p.rejection_reason,c.name AS course_name,
      COALESCE(w.method,'UPI') AS method,w.payment_date,COALESCE(w.manual,0) AS manual,
      COALESCE(w.hidden,0) AS hidden,d.gross_paise,d.discount_paise
      FROM payment_requests p JOIN courses c ON c.id=p.course_id
      LEFT JOIN edb_workspace_payments w ON w.payment_id=p.id
      LEFT JOIN edb_workspace_payment_discounts d ON d.payment_id=p.id
      WHERE p.student_id=? ORDER BY p.submitted_at DESC,p.id DESC`).bind(userId).all(),
    db.prepare(`SELECT DISTINCT b.payment_ids FROM edb_workspace_payment_batches b
      JOIN json_each(CASE WHEN json_valid(b.payment_ids) THEN b.payment_ids ELSE '[]' END) AS j
      JOIN payment_requests p ON p.id=j.value WHERE p.student_id=?`).bind(userId).all()
  ]);
  // Keep hidden rows internally to verify stable group membership, but never
  // expose hidden payment details or groups that contain another student's IDs.
  const rows=ledger.results||[],owned=new Map(rows.map(r=>[String(r.id),r])),grouped=new Map(),overlaps=new Set(),candidates=[];
  for(const b of batches.results||[]){
    let ids;try{ids=JSON.parse(b.payment_ids);}catch{continue;}
    if(!Array.isArray(ids)||!ids.length||ids.length>10||new Set(ids).size!==ids.length||
       ids.some(id=>typeof id!=="string"||!owned.has(id)))continue;
    candidates.push(ids);
    for(const id of ids){if(grouped.has(id))overlaps.add(id);grouped.set(id,ids);}
  }
  // Corrupt or overlapping batch references cannot merge unrelated receipts.
  for(const ids of candidates)if(ids.some(id=>overlaps.has(id)))for(const id of ids)grouped.delete(id);
  return {rows,owned,grouped};
}
function studentInvoiceSettled(row){return !row.hidden&&["approved","refunded"].includes(row.status);}
function studentInvoiceGroup(ledger,row){
  return (ledger.grouped.get(String(row.id))||[String(row.id)]).map(id=>ledger.owned.get(id)).filter(Boolean);
}
function studentInvoiceNumber(group){
  return "EDB-INV-"+String(group[0].id);
}
function studentInvoiceLine(row){
  const paise=studentInvoicePaise(row);
  if(!paise)workspaceFail("Payment amount or discount needs review. Please contact support.",409);
  return {payment_id:row.id,course_name:row.course_name||"Course",...paise,
    status:row.status,date:row.payment_date||workspaceDateOf(row.submitted_at),method:row.method||"UPI",
    reference:row.utr_number||row.id,reference_type:row.manual?"Ledger reference":"Transaction reference"};
}
async function handleStudentPaymentHistory(request, env) {
  const user=await studentInvoiceAccount(request,env),ledger=await studentInvoiceLedger(env,user.id);
  const payments=ledger.rows.filter(row=>!row.hidden).map(row=>{
    const paise=studentInvoicePaise(row),settled=studentInvoiceSettled(row);
    const group=studentInvoiceGroup(ledger,row),eligible=group.filter(studentInvoiceSettled);
    // A consolidated receipt is offered only when its entire settled amount
    // can be reconciled with the saved ledger/discount records.
    const available=settled&&eligible.every(r=>!!studentInvoicePaise(r));
    return {id:row.id,course_name:row.course_name,amount:Number(row.amount),utr_number:row.utr_number,status:row.status,
      submitted_at:row.submitted_at,verified_at:row.verified_at,rejection_reason:row.rejection_reason,
      method:row.method,payment_date:row.payment_date,manual:!!row.manual,
      gross_amount:paise?paise.gross_paise/100:null,discount_amount:paise?paise.discount_paise/100:null,
      invoice_available:available,invoice_number:available?studentInvoiceNumber(group):null,
      invoice_payment_id:available?eligible[0].id:null};
  });
  return json({success:true,payments});
}
async function handleStudentInvoice(request,env,paymentId){
  if(request.method!=="GET")return json({success:false,error:"Method not allowed."},405);
  const user=await studentInvoiceAccount(request,env);
  return await buildPaymentInvoice(env,user,paymentId);
}

// Administrators read the exact same ledger-derived receipt as its owner.
// Authorize before looking up a payment; never trust a client-supplied student ID.
async function handleAdminInvoice(request,env,paymentId){
  if(request.method!=="GET")return json({success:false,error:"Method not allowed."},405);
  const auth=await requireStudentAdmin(request,env);
  if(auth.error)return auth.error;
  await ensureWorkspaceSchema(env);
  const owner=await env.DB.prepare(`SELECT u.id,u.name,u.email FROM payment_requests p
    JOIN users u ON u.id=p.student_id WHERE p.id=?`).bind(paymentId).first();
  if(!owner)workspaceFail("Invoice not available for this payment.",404);
  return await buildPaymentInvoice(env,owner,paymentId);
}
async function buildPaymentInvoice(env,user,paymentId){
  const ledger=await studentInvoiceLedger(env,user.id),row=ledger.owned.get(paymentId);
  // Same eligibility for both roles: approved or refund-recorded rows only.
  // Student access still uses the authenticated student's own ledger.
  if(!row||!studentInvoiceSettled(row))workspaceFail("Invoice not available for this payment.",404);
  const group=studentInvoiceGroup(ledger,row),settled=group.filter(studentInvoiceSettled),items=settled.map(studentInvoiceLine);
  const gross=items.reduce((s,r)=>s+r.gross_paise,0),discount=items.reduce((s,r)=>s+r.discount_paise,0),
    total=items.reduce((s,r)=>s+r.net_paise,0),refunded=items.filter(r=>r.status==="refunded").reduce((s,r)=>s+r.net_paise,0);
  return json({success:true,invoice:{
    number:studentInvoiceNumber(group),kind:"fee_receipt",student:{name:user.name,email:user.email},
    generated_at:new Date().toISOString(),items,subtotal_paise:gross,discount_paise:discount,
    recorded_payment_paise:total,refund_recorded_paise:refunded,paid_paise:total-refunded,
    status:refunded===0?"paid":refunded===total?"refund_recorded":"partially_refunded",
    excluded_count:group.filter(r=>!studentInvoiceSettled(r)&&!r.hidden).length
  }});
}

async function handleAdminPaymentList(request,env){
  const auth=await requireStudentAdmin(request,env); if(auth.error)return auth.error;
  await ensureWorkspaceSchema(env);
  const status=(new URL(request.url).searchParams.get('status')||'').trim();
  const result=await env.DB.prepare(`SELECT p.id,p.student_id,p.course_id,p.amount,p.utr_number,
    CASE WHEN COALESCE(w.refunded,0)=1 THEN 'refunded' ELSE p.status END AS status,
    p.submitted_at,p.verified_at,p.rejection_reason,u.name AS student_name,u.phone AS mobile,u.email,c.name AS course_name
    FROM payment_requests p JOIN users u ON u.id=p.student_id JOIN courses c ON c.id=p.course_id
    LEFT JOIN edb_workspace_payments w ON w.payment_id=p.id
    WHERE COALESCE(w.hidden,0)=0 AND COALESCE(w.manual,0)=0 AND (?='' OR CASE WHEN COALESCE(w.refunded,0)=1 THEN 'refunded' ELSE p.status END=?)
    ORDER BY p.submitted_at DESC LIMIT 300`).bind(status,status).all();
  return json({success:true,payments:result.results||[]});
}

async function handleAdminVerifyPayment(request,env,paymentId,decision){
  const auth=await requireStudentAdmin(request,env); if(auth.error)return auth.error;
  if(!['approve','reject'].includes(decision)) return json({success:false,error:'Invalid payment action.'},400);
  let data={};try{data=await request.json();}catch{}
  const reason=String(data.reason||'').trim().slice(0,500);
  if(decision==='reject'&&!reason) return json({success:false,error:'Please provide a rejection reason.'},400);
  await ensureWorkspaceSchema(env);
  const payment=await workspaceGetPayment(env,paymentId);
  if(payment.manual)return json({success:false,error:"Review manual payment records in the admin workspace."},409);
  if(payment.status!=='pending')return json({success:false,error:"This payment request has already been reviewed."},409);
  if(decision==='approve'){
    const course=await workspaceCourse(env,payment.course_id);
    if(course.status!=='published'||Number(course.fee)!==Number(payment.amount))
      return json({success:false,error:"Payment amount must match the published course fee."},409);
    return await workspaceSavePayment(env,auth.user,paymentId,{
      studentId:payment.student_id,courseId:payment.course_id,amount:Number(payment.amount),
      date:payment.payment_date||workspaceDateOf(payment.submitted_at),method:payment.method,status:'Paid'
    });
  }
  const now=new Date().toISOString();
  const result=await env.DB.batch([
    env.DB.prepare("UPDATE payment_requests SET status='rejected',verified_at=?,verified_by=?,rejection_reason=? WHERE id=? AND status='pending'")
      .bind(now,auth.user.id,reason,paymentId),
    workspaceAudit(env,auth.user,"reject","payment",paymentId)
  ]);
  if(!result[0]?.meta?.changes)return json({success:false,error:"This payment request has already been reviewed."},409);
  return json({success:true,message:"Payment rejected.",reason});
}

// =====================================================
// GOOGLE DRIVE MOCK TEST BRIDGE
// =====================================================
async function callGoogleMockAPI(env, action, data = {}) {
  if (!env.GOOGLE_MOCK_API_URL || !env.GOOGLE_MOCK_API_SECRET) {
    return { error: json({ success: false, error: "Google Drive Mock Test API is not configured." }, 500) };
  }
  let response;
  try {
    response = await fetch(env.GOOGLE_MOCK_API_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ secret: env.GOOGLE_MOCK_API_SECRET, action, data })
    });
  } catch (error) {
    console.error("Google Mock Test API connection failed:", error?.message || error);
    return { error: json({ success: false, error: "Could not connect to Google Drive Mock Test service." }, 502) };
  }
  let payload;
  try { payload = await response.json(); }
  catch { payload = null; }
  if (!response.ok || !payload?.success) {
    return { error: json({ success: false, error: payload?.error || "Google Drive Mock Test service returned an error." }, 502) };
  }
  return { data: payload.data };
}

async function handleMockAdminAction(request, env, action, data = {}) {
  const auth = await requireStudentAdmin(request, env);
  if (auth.error) return auth.error;
  let body = data;
  if (["POST", "PUT", "PATCH", "DELETE"].includes(request.method)) {
    try { body = { ...data, ...(await request.json()) }; } catch {}
  }
  const result = await callGoogleMockAPI(env, action, body);
  if (result.error) return result.error;
  return json({ success: true, ...(result.data && typeof result.data === "object" ? result.data : { data: result.data }) });
}

async function handleGetMockTestsFromDrive(request, env) {
  const result = await callGoogleMockAPI(env, "listTests", {});
  if (result.error) return result.error;
  const tests = (result.data?.tests || []).filter(t => t.status === "published").map(t => ({
    id: t.id, title: t.title, description: t.description || "",
    duration_minutes: Number(t.duration_minutes || 60), total_marks: Number(t.total_marks || t.question_count || 0),
    question_count: Number(t.question_count || 0), negative_marking: Number(t.negative_marking || 0.25)
  }));
  return json({ success: true, tests, topics: [] });
}

async function handleStartMockTestFromDrive(request, env, testId) {
  const user = await authenticateUser(request, env);
  if (!user) return json({ success: false, error: "Please login to start the test." }, 401);
  const result = await callGoogleMockAPI(env, "startAttempt", { testId });
  if (result.error) return result.error;
  const data = result.data || {};
  const questions = (data.questions || []).map(q => ({
    id: q.id,
    question: [q.qBn, q.qEn].filter(Boolean).join("\n"),
    options: (q.options || []).map(o => typeof o === "string" ? o : [o.bn, o.en].filter(Boolean).join(" / ")),
    marks: 1, topic: q.topic || "General"
  }));
  if (!questions.length) return json({ success: false, error: "No questions found in this mock test." }, 409);
  return json({ success: true, attempt: { id: testId, test_id: testId }, test: {
    id: data.test.id, title: data.test.title, duration_minutes: data.test.duration_minutes,
    duration_seconds: Number(data.test.duration_minutes || 60) * 60,
    total_marks: data.test.total_marks || questions.length, question_count: questions.length, topics: []
  }, questions });
}

async function handleSubmitMockTestToDrive(request, env, testId) {
  const user = await authenticateUser(request, env);
  if (!user) return json({ success: false, error: "Please login to submit the test." }, 401);
  let body = {}; try { body = await request.json(); } catch {}
  const result = await callGoogleMockAPI(env, "submitAttempt", {
    testId, studentId: user.id, studentName: user.name, studentEmail: user.email,
    answers: body.answers || {}, reviewMap: body.reviewMap || {}
  });
  if (result.error) return result.error;
  const r = result.data?.result || {};
  return json({ success: true, test: { id: testId }, result: {
    id: result.data?.attemptId, marks_obtained: r.finalScore, total_marks: r.maxMarks,
    correct_count: r.correct, wrong_count: r.wrong, skipped_count: r.skipped,
    accuracy: r.accuracy, review_count: r.reviewCount
  }, review: result.data?.answerReview || [], email_sent: false });
}

// =====================================================
// ADMIN: STUDENT DIRECTORY, RESULTS & ACTIVITY SUMMARY
// =====================================================
async function handleAdminStudentList(request, env) {
  const auth = await requireStudentAdmin(request, env);
  if (auth.error) return auth.error;
  const url = new URL(request.url);
  const search = (url.searchParams.get("q") || "").trim().slice(0, 100);
  const status = (url.searchParams.get("status") || "").trim();
  const like = `%${search}%`;
  await ensureWorkspaceSchema(env);
  const result = await env.DB.prepare(`
    SELECT u.id, u.name, u.email, u.phone, u.status, u.created_at,
      (SELECT COUNT(*) FROM enrollments e WHERE e.student_id=u.id AND e.status='active') AS active_courses,
      (SELECT COUNT(*) FROM test_attempts a WHERE a.student_id=u.id AND a.status='submitted') AS completed_tests,
      (SELECT MAX(s.created_at) FROM sessions s WHERE s.user_id=u.id) AS last_login
    FROM users u
    WHERE u.role='student' AND NOT EXISTS (SELECT 1 FROM edb_workspace_users w WHERE w.user_id=u.id AND w.hidden=1)
      AND (? = '' OR u.name LIKE ? OR u.email LIKE ? OR u.phone LIKE ?)
      AND (? = '' OR u.status = ?)
    ORDER BY u.created_at DESC
    LIMIT 200
  `).bind(search, like, like, like, status, status).all();
  return json({ success: true, students: (result.results || []).map(s=>({...s,phone:workspaceDisplayPhone(s.phone)})) });
}

async function handleAdminStudentDetail(request, env, studentId) {
  const auth = await requireStudentAdmin(request, env);
  if (auth.error) return auth.error;
  await ensureWorkspaceSchema(env);
  const student = await env.DB.prepare(`SELECT id,name,email,phone,status,created_at,email_verified FROM users WHERE id=? AND role='student' AND NOT EXISTS (SELECT 1 FROM edb_workspace_users WHERE user_id=users.id AND hidden=1)`).bind(studentId).first();
  if (!student) return json({ success:false, error:"Student not found." },404);
  const [enrollments, results, sessions, attempts] = await Promise.all([
    env.DB.prepare(`SELECT c.id AS course_id,c.name,e.status,e.access_type,e.approved_at FROM enrollments e JOIN courses c ON c.id=e.course_id WHERE e.student_id=? ORDER BY e.approved_at DESC`).bind(studentId).all(),
    env.DB.prepare(`SELECT r.id,r.marks_obtained,r.total_marks,r.correct_count,r.wrong_count,r.rank,r.published_at,mt.title, a.started_at,a.submitted_at FROM results r JOIN mock_tests mt ON mt.id=r.test_id JOIN test_attempts a ON a.id=r.attempt_id WHERE r.student_id=? ORDER BY r.published_at DESC LIMIT 100`).bind(studentId).all(),
    env.DB.prepare(`SELECT created_at,expires_at FROM sessions WHERE user_id=? ORDER BY created_at DESC LIMIT 30`).bind(studentId).all(),
    env.DB.prepare(`SELECT a.id,a.status,a.started_at,a.submitted_at,mt.title FROM test_attempts a JOIN mock_tests mt ON mt.id=a.test_id WHERE a.student_id=? ORDER BY a.started_at DESC LIMIT 100`).bind(studentId).all()
  ]);
  student.phone=workspaceDisplayPhone(student.phone);
  return json({success:true,student,enrollments:enrollments.results||[],results:results.results||[],sessions:sessions.results||[],attempts:attempts.results||[]});
}

// =====================================================
// DEVELOPER PANEL — SUPER ADMIN ONLY
// =====================================================
async function handleDeveloperSettings(request, env) {
  const auth = await requireSuperAdmin(request, env);
  if (auth.error) return auth.error;
  if (request.method === "GET") {
    const rows = await env.DB.prepare("SELECT key,value FROM site_settings WHERE key IN ('site_version','home_announcement','home_announcement_enabled')").all();
    const settings = {};
    for (const row of (rows.results || [])) settings[row.key] = row.value;
    return json({ success: true, settings });
  }
  if (request.method === "PUT") {
    const body = await request.json();
    const allowed = ["site_version", "home_announcement", "home_announcement_enabled"];
    for (const key of allowed) {
      if (body[key] === undefined) continue;
      const value = String(body[key]).slice(0, 1000);
      await env.DB.prepare(`INSERT INTO site_settings (key,value,updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=CURRENT_TIMESTAMP`).bind(key, value).run();
    }
    return json({ success: true, message: "Website settings updated." });
  }
  return json({ success: false, error: "Method not allowed." }, 405);
}

async function handleDeveloperNotifications(request, env, id = null) {
  const auth = await requireSuperAdmin(request, env);
  if (auth.error) return auth.error;
  if (request.method === "GET") {
    const rows = await env.DB.prepare("SELECT id,title,body,category,published,published_at,created_at FROM notifications ORDER BY created_at DESC").all();
    return json({ success: true, notifications: rows.results || [] });
  }
  if (request.method === "POST") {
    const body = await request.json();
    const title = String(body.title || "").trim();
    const content = String(body.body || "").trim();
    const category = String(body.category || "exam").trim().slice(0, 40);
    const published = body.published ? 1 : 0;
    if (!title || !content) return json({ success: false, error: "Title and notice details are required." }, 400);
    const noticeId = randomHex(16);
    await env.DB.prepare("INSERT INTO notifications (id,title,body,category,published,published_at) VALUES (?,?,?,?,?,?)")
      .bind(noticeId, title, content, category, published, published ? new Date().toISOString() : null).run();
    return json({ success: true, id: noticeId, message: "Notice created." }, 201);
  }
  if (request.method === "PUT" && id) {
    const body = await request.json();
    const title = String(body.title || "").trim();
    const content = String(body.body || "").trim();
    const category = String(body.category || "exam").trim().slice(0, 40);
    const published = body.published ? 1 : 0;
    if (!title || !content) return json({ success: false, error: "Title and notice details are required." }, 400);
    await env.DB.prepare("UPDATE notifications SET title=?,body=?,category=?,published=?,published_at=? WHERE id=?")
      .bind(title, content, category, published, published ? new Date().toISOString() : null, id).run();
    return json({ success: true, message: "Notice updated." });
  }
  if (request.method === "DELETE" && id) {
    await env.DB.prepare("DELETE FROM notifications WHERE id=?").bind(id).run();
    return json({ success: true, message: "Notice deleted." });
  }
  return json({ success: false, error: "Method not allowed." }, 405);
}

// Notifications are text-only and share the existing developer/public notifications table.
// Both admin roles may manage notices; student/teacher sessions cannot read drafts or write.
async function handleAdminNotifications(request, env, id = null) {
  const auth = await requireStudentAdmin(request, env);
  if (auth.error) return auth.error;
  const method = request.method;
  const columns = "id,title,body,category,published,published_at,created_at";
  const getNotice = async (noticeId) => env.DB.prepare("SELECT "+columns+" FROM notifications WHERE id=?").bind(noticeId).first();
  if (method === "GET") {
    if (id) {
      const notification = await getNotice(id);
      return notification ? json({success:true,notification}) : json({success:false,error:"Notification not found."},404);
    }
    const rows = await env.DB.prepare("SELECT "+columns+" FROM notifications ORDER BY COALESCE(published_at,created_at) DESC, created_at DESC, id DESC").all();
    return json({success:true, notifications:rows.results||[]});
  }
  if (!(method==="POST"&&!id) && !(["PUT","PATCH"].includes(method)&&id)) {
    return json({success:false,error:"Method not allowed."},405);
  }
  if (Number(request.headers.get("content-length")||0)>65536) return json({success:false,error:"Notice is too large."},413);
  let raw,payload;
  try {
    raw=await request.text();
    if (new TextEncoder().encode(raw).length>65536) return json({success:false,error:"Notice is too large."},413);
    payload=JSON.parse(raw);
  } catch {
    return json({success:false,error:"Invalid JSON body."},400);
  }
  if (!payload||typeof payload!=="object"||Array.isArray(payload)) return json({success:false,error:"Invalid notification."},400);
  if (typeof payload.published!=="boolean") return json({success:false,error:"Choose draft or published status."},400);
  const published=payload.published?1:0;
  const now=new Date().toISOString();
  if (method==="PATCH") {
    // A status-only change cannot overwrite another administrator's title or details.
    const result=await env.DB.prepare(`UPDATE notifications SET published=?,published_at=CASE WHEN ?=1 THEN COALESCE(published_at,?) ELSE NULL END WHERE id=?`)
      .bind(published,published,now,id).run();
    if(result.meta?.changes===0) return json({success:false,error:"Notification not found."},404);
    const notification=await getNotice(id);
    return notification?json({success:true,notification}):json({success:false,error:"Notification not found."},404);
  }
  if (typeof payload.title!=="string"||typeof payload.body!=="string"||(payload.category!==undefined&&typeof payload.category!=="string")) {
    return json({success:false,error:"Title, category and notice details must be text."},400);
  }
  const title=payload.title.trim(), content=payload.body.trim(), category=(payload.category||"general").trim()||"general";
  if(!title||!content) return json({success:false,error:"Title and notice details are required."},400);
  if(title.length>200||content.length>12000||category.length>40) return json({success:false,error:"Title: maximum 200 characters; details: 12,000; category: 40."},400);
  if(method==="POST") {
    const noticeId=randomHex(16);
    await env.DB.prepare("INSERT INTO notifications (id,title,body,category,published,published_at) VALUES (?,?,?,?,?,?)")
      .bind(noticeId,title,content,category,published,published?now:null).run();
    return json({success:true,id:noticeId,notification:await getNotice(noticeId)},201);
  }
  const result=await env.DB.prepare(`UPDATE notifications SET title=?,body=?,category=?,published=?,published_at=CASE WHEN ?=1 THEN COALESCE(published_at,?) ELSE NULL END WHERE id=?`)
    .bind(title,content,category,published,published,now,id).run();
  if(result.meta?.changes===0) return json({success:false,error:"Notification not found."},404);
  const notification=await getNotice(id);
  return notification?json({success:true,notification}):json({success:false,error:"Notification not found."},404);
}

async function handlePublicSiteSettings(request, env) {
  const rows = await env.DB.prepare("SELECT key,value FROM site_settings WHERE key IN ('site_version','home_announcement','home_announcement_enabled')").all();
  const settings = {};
  for (const row of (rows.results || [])) settings[row.key] = row.value;
  return json({ success: true, settings });
}

async function handlePublicNotifications(request, env) {
  const rows = await env.DB.prepare("SELECT id,title,body,category,published_at,created_at FROM notifications WHERE published=1 ORDER BY COALESCE(published_at,created_at) DESC").all();
  return json({ success: true, notifications: rows.results || [] });
}

// =====================================================
// ADMIN WORKSPACE v2 (admin.html) — D1, additive schema only
// Existing users, courses, enrollments and payment_requests remain authoritative.
// New metadata tables are created on first authenticated workspace request.
// No DROP TABLE, destructive migration, or external payment processing.
// Legacy list contracts are available using ?legacy=1 (original lowercase status).
// =====================================================
const workspaceSchemaPromises = new WeakMap();
async function ensureWorkspaceSchema(env) {
  const db = env.DB;
  let task = workspaceSchemaPromises.get(db);
  if (!task) {
    task = db.batch([
      db.prepare(`CREATE TABLE IF NOT EXISTS edb_workspace_users (
        user_id TEXT PRIMARY KEY, subject TEXT NOT NULL DEFAULT '',
        primary_course_id TEXT, claimable INTEGER NOT NULL DEFAULT 0,
        disabled INTEGER NOT NULL DEFAULT 0, hidden INTEGER NOT NULL DEFAULT 0,
        pending_password_hash TEXT, pending_phone TEXT, pending_code_id TEXT
      )`),
      db.prepare(`CREATE TABLE IF NOT EXISTS edb_workspace_courses (
        course_id TEXT PRIMARY KEY, teacher_id TEXT, category TEXT NOT NULL DEFAULT '',
        archived INTEGER NOT NULL DEFAULT 0
      )`),
      db.prepare(`CREATE TABLE IF NOT EXISTS edb_workspace_payments (
        payment_id TEXT PRIMARY KEY, method TEXT NOT NULL DEFAULT 'UPI',
        payment_date TEXT, manual INTEGER NOT NULL DEFAULT 0,
        refunded INTEGER NOT NULL DEFAULT 0, hidden INTEGER NOT NULL DEFAULT 0
      )`),
      db.prepare(`CREATE TABLE IF NOT EXISTS edb_workspace_payment_discounts (
        payment_id TEXT PRIMARY KEY, gross_paise INTEGER NOT NULL,
        discount_paise INTEGER NOT NULL,
        CHECK(gross_paise>0 AND discount_paise>=0 AND discount_paise<gross_paise)
      )`),
      db.prepare(`CREATE TABLE IF NOT EXISTS edb_workspace_payment_batches (
        actor_id TEXT NOT NULL, request_id TEXT NOT NULL, fingerprint TEXT NOT NULL,
        payment_ids TEXT NOT NULL, created_at TEXT NOT NULL,
        PRIMARY KEY(actor_id,request_id)
      )`),
      db.prepare(`CREATE TABLE IF NOT EXISTS edb_workspace_audit (
        id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, action TEXT NOT NULL,
        resource TEXT NOT NULL, record_id TEXT NOT NULL, created_at TEXT NOT NULL
      )`)
    ]).catch(error => { workspaceSchemaPromises.delete(db); throw error; });
    workspaceSchemaPromises.set(db, task);
  }
  await task;
}

// Read-only guard for auth flows before the first workspace migration.
async function workspaceUserMeta(env, id) {
  const exists = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='edb_workspace_users'").first();
  if (!exists) return null;
  return await env.DB.prepare("SELECT * FROM edb_workspace_users WHERE user_id=?").bind(id).first();
}
// Older database snapshots restrict users.role to academic_staff rather than teacher.
// Use that existing non-admin role only for accounts explicitly identified by workspace subject metadata.
async function workspaceEffectiveRole(env,user) {
  if(user.role!=="academic_staff") return user.role;
  const meta=await workspaceUserMeta(env,user.id);
  return meta?.subject?"teacher":user.role;
}
async function workspaceTeacherStorageRole(env) {
  const row=await env.DB.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='users'").first();
  const sql=String(row?.sql||"");
  return /['"]academic_staff['"]/i.test(sql)&&! /['"]teacher['"]/i.test(sql)?"academic_staff":"teacher";
}
function workspaceFail(message, status=400) {
  const error = new Error(message); error.workspaceStatus = status; throw error;
}
async function workspaceBody(request) {
  const size = Number(request.headers.get("Content-Length") || 0);
  if (size > 16384) workspaceFail("Request is too large.",413);
  let raw;
  try { raw = await request.text(); } catch { workspaceFail("Invalid request body."); }
  if (raw.length > 16384) workspaceFail("Request is too large.",413);
  let body; try { body = JSON.parse(raw); } catch { workspaceFail("Invalid JSON body."); }
  if (!body || typeof body !== "object" || Array.isArray(body)) workspaceFail("Expected a JSON object.");
  return body;
}
function workspaceText(value, label, max=150, required=true) {
  if (value == null && !required) return "";
  if (typeof value !== "string") workspaceFail(label+" must be text.");
  const s = value.trim();
  if ((required && !s) || s.length > max) workspaceFail("Enter a valid "+label+".");
  return s;
}
function workspaceEmail(value) {
  const email = workspaceText(value,"email address",254).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) workspaceFail("Enter a valid email address.");
  return email;
}
function workspacePhone(value) {
  const phone = workspaceText(value,"phone number",20,false);
  if (phone && !/^\+?[0-9]{10,15}$/.test(phone)) workspaceFail("Enter a valid mobile number.");
  return phone;
}
function workspaceId(value, label) {
  const id = workspaceText(value,label,128);
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) workspaceFail("Invalid "+label+".");
  return id;
}
function workspaceStatus(value, allowed) {
  if (typeof value !== "string") workspaceFail("Select a valid status.");
  const key=value.toLowerCase().trim();
  if (!allowed.includes(key)) workspaceFail("Select a valid status.");
  return key;
}
function workspaceMoney(value, allowZero=false) {
  if (value === "" || value == null || typeof value === "boolean") workspaceFail("Enter a valid amount.");
  const amount=Number(value);
  if (!Number.isFinite(amount) || amount<0 || (!allowZero && amount===0) || amount>100000000 ||
      Math.abs(amount*100-Math.round(amount*100))>0.00001) workspaceFail("Enter a valid amount (up to two decimal places).");
  return Math.round(amount*100)/100;
}
function workspaceDate(value) {
  const date=workspaceText(value,"date",10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) workspaceFail("Enter a valid date.");
  const parsed=new Date(date+"T00:00:00.000Z");
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0,10)!==date) workspaceFail("Enter a valid date.");
  if (date > workspaceToday()) workspaceFail("Date cannot be in the future.");
  return date;
}
function workspaceToday() {
  const parts=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kolkata",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date());
  const get=t=>parts.find(p=>p.type===t).value;
  return get("year")+"-"+get("month")+"-"+get("day");
}
function workspaceDateOf(value) {
  if (!value) return "";
  // Original D1 timestamps may use UTC SQLite or ISO formatting.
  const s=String(value);
  const d=new Date(s.length===10?s+"T00:00:00Z":s.includes("T")?s:s.replace(" ","T")+"Z");
  if (!Number.isFinite(d.getTime())) return s.slice(0,10);
  const parts=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Kolkata",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(d);
  const get=t=>parts.find(p=>p.type===t).value;return get("year")+"-"+get("month")+"-"+get("day");
}
function workspaceDisplayPhone(value) {return /^edb-unassigned:/.test(String(value||""))?"":(value||"");}
function workspaceAudit(env, actor, action, resource, id) {
  return env.DB.prepare("INSERT INTO edb_workspace_audit (id,actor_id,action,resource,record_id,created_at) VALUES (?,?,?,?,?,?)")
    .bind(randomHex(16),actor.id,action,resource,id,new Date().toISOString());
}
function workspaceReply(record, label, created=false) {
  return json({success:true,id:record,message:label},created?201:200);
}
async function workspaceEmailAvailable(env, email, phone, exclude) {
  const clash=await env.DB.prepare(`SELECT id FROM users WHERE (lower(email)=? OR (?<>'' AND phone=?)) AND id<>? LIMIT 1`)
    .bind(email,phone,phone,exclude||"").first();
  if (clash) workspaceFail("An account with this email or phone already exists.",409);
}
async function workspaceUser(env,id,role) {
  const user=await env.DB.prepare(`SELECT u.id,u.name,u.email,u.phone,u.role,u.status,u.email_verified,u.created_at,
    COALESCE(w.disabled,0) AS disabled,COALESCE(w.hidden,0) AS hidden,COALESCE(w.claimable,0) AS claimable,
    w.primary_course_id,w.subject FROM users u LEFT JOIN edb_workspace_users w ON w.user_id=u.id
    WHERE u.id=? AND (u.role=? OR (?='teacher' AND u.role='academic_staff' AND COALESCE(w.subject,'')<>'')) AND COALESCE(w.hidden,0)=0`).bind(id,role,role).first();
  if(!user) workspaceFail(role==="student"?"Student not found.":"Teacher not found.",404);
  return user;
}
async function workspaceCourse(env,id) {
  const course=await env.DB.prepare(`SELECT c.id,c.name,c.fee,c.status,c.description,c.thumbnail_url,
    COALESCE(w.archived,0) AS archived FROM courses c LEFT JOIN edb_workspace_courses w ON w.course_id=c.id WHERE c.id=?`).bind(id).first();
  if(!course) workspaceFail("Course not found.",404); return course;
}
// Admin explicitly assigns access. Preserve any existing additional enrolments.
// Batch update+conditional insert supports databases with a unique pair constraint.
function workspaceEnrollment(env, studentId, courseId, actorId) {
  const now=new Date().toISOString();
  return [
    env.DB.prepare("UPDATE enrollments SET status='active',approved_at=?,approved_by=? WHERE student_id=? AND course_id=? AND status<>'active'").bind(now,actorId,studentId,courseId),
    env.DB.prepare(`INSERT INTO enrollments (id,student_id,course_id,status,access_type,approved_at,approved_by)
      SELECT ?,?,?,'active','lifetime',?,? WHERE NOT EXISTS (SELECT 1 FROM enrollments WHERE student_id=? AND course_id=?)`)
      .bind(randomHex(16),studentId,courseId,now,actorId,studentId,courseId)
  ];
}
async function workspaceStudents(env) {
  const rows=await env.DB.prepare(`SELECT u.id,u.name,u.email,u.phone,u.status,u.email_verified,u.created_at,
    COALESCE(w.disabled,0) AS disabled,COALESCE(w.claimable,0) AS claimable,
    COALESCE(w.primary_course_id,
      (SELECT e.course_id FROM enrollments e WHERE e.student_id=u.id AND e.status='active' ORDER BY e.approved_at DESC,e.id DESC LIMIT 1),
      (SELECT p.course_id FROM payment_requests p WHERE p.student_id=u.id
        AND NOT EXISTS (SELECT 1 FROM enrollments e WHERE e.student_id=u.id AND e.course_id=p.course_id AND e.status='inactive')
        ORDER BY p.submitted_at DESC,p.id DESC LIMIT 1)
    ) AS courseId,
    (SELECT COUNT(*) FROM enrollments e WHERE e.student_id=u.id AND e.status='active') AS active_courses,
    (SELECT COUNT(*) FROM test_attempts a WHERE a.student_id=u.id AND a.status='submitted') AS completed_tests,
    (SELECT MAX(s.created_at) FROM sessions s WHERE s.user_id=u.id) AS last_login
    FROM users u LEFT JOIN edb_workspace_users w ON w.user_id=u.id
    WHERE u.role='student' AND COALESCE(w.hidden,0)=0 ORDER BY u.created_at DESC,u.id DESC`).all();
  return (rows.results||[]).map(r=>({...r,phone:workspaceDisplayPhone(r.phone),courseId:r.courseId||"",
    date:workspaceDateOf(r.created_at),raw_status:r.status,
    status:r.disabled?"Inactive":r.status==="active"&&r.email_verified===1?"Active":r.claimable||r.email_verified!==1?"Pending":"Inactive"}));
}
async function workspaceTeachers(env) {
  const rows=await env.DB.prepare(`SELECT u.id,u.name,u.email,u.role,u.status,
      COALESCE(w.subject,'') AS subject,COALESCE(w.disabled,0) AS disabled
      FROM users u LEFT JOIN edb_workspace_users w ON w.user_id=u.id
      WHERE (u.role='teacher' OR (u.role='academic_staff' AND COALESCE(w.subject,'')<>'')) AND COALESCE(w.hidden,0)=0 ORDER BY u.name,u.id`).all();
  return (rows.results||[]).map(r=>({...r,role:"teacher",raw_status:r.status,status:!r.disabled&&r.status==="active"?"Active":"Inactive"}));
}
async function workspaceCourses(env) {
  const rows=await env.DB.prepare(`SELECT c.id,c.name,c.description,c.fee,c.thumbnail_url,c.qr_image_url,c.status,c.created_at,
    COALESCE(w.category,'') AS category,COALESCE(w.teacher_id,'') AS teacherId,COALESCE(w.archived,0) AS archived,
    (SELECT COUNT(DISTINCT e.student_id) FROM enrollments e JOIN users u ON u.id=e.student_id
      LEFT JOIN edb_workspace_users uw ON uw.user_id=u.id
      WHERE e.course_id=c.id AND e.status='active' AND u.role='student' AND COALESCE(uw.hidden,0)=0) AS student_count
    FROM courses c LEFT JOIN edb_workspace_courses w ON w.course_id=c.id ORDER BY c.created_at DESC,c.id DESC`).all();
  return (rows.results||[]).map(r=>({...r,fee:Number(r.fee)||0,raw_status:r.status,
    status:r.archived&&r.status==="draft"?"Archived":r.status==="published"?"Published":"Draft"}));
}
function workspacePaymentStatus(r) {
  return r.refunded?"Refunded":r.status==="approved"?"Paid":r.status==="pending"?"Pending":r.status==="rejected"?"Failed":"Failed";
}
async function workspacePayments(env) {
  const rows=await env.DB.prepare(`SELECT p.id,p.student_id,p.course_id,p.amount,p.utr_number,p.status,p.submitted_at,p.verified_at,
    p.rejection_reason,p.verified_by,u.name AS student_name,u.phone AS mobile,u.email,c.name AS course_name,
    COALESCE(w.method,'UPI') AS method,w.payment_date,COALESCE(w.manual,0) AS manual,
    COALESCE(w.refunded,0) AS refunded,d.gross_paise,d.discount_paise
    FROM payment_requests p JOIN users u ON u.id=p.student_id JOIN courses c ON c.id=p.course_id
    LEFT JOIN edb_workspace_payments w ON w.payment_id=p.id
    LEFT JOIN edb_workspace_payment_discounts d ON d.payment_id=p.id
    WHERE COALESCE(w.hidden,0)=0 ORDER BY p.submitted_at DESC,p.id DESC`).all();
  return (rows.results||[]).map(r=>({...r,studentId:r.student_id,courseId:r.course_id,amount:Number(r.amount),
    gross_amount:r.gross_paise==null?Number(r.amount):Number(r.gross_paise)/100,
    discount_amount:Number(r.discount_paise||0)/100,has_discount_breakdown:r.gross_paise!=null,
    mobile:workspaceDisplayPhone(r.mobile),date:r.payment_date||workspaceDateOf(r.submitted_at),
    raw_status:r.status,status:workspacePaymentStatus(r)}));
}
async function workspaceStats(env) {
  const [students,teachers,courses,payments]=await Promise.all([workspaceStudents(env),workspaceTeachers(env),workspaceCourses(env),workspacePayments(env)]);
  const month=workspaceToday().slice(0,7),today=workspaceToday();
  const paid=payments.filter(p=>p.status==="Paid"),pending=payments.filter(p=>p.status==="Pending");
  const sum=rs=>Math.round(rs.reduce((n,r)=>n+Number(r.amount||0),0)*100)/100;
  const series=Array.from({length:6},(_,i)=> {
    const [y,m]=month.split("-").map(Number),d=new Date(Date.UTC(y,m-6+i,1));
    const key=d.toISOString().slice(0,7);
    return {label:d.toLocaleDateString("en-IN",{month:"short",timeZone:"UTC"}),month:key,
      reg:students.filter(s=>s.date.startsWith(key)).length,earn:sum(paid.filter(p=>p.date.startsWith(key)))};
  });
  const newRegistrations=students.filter(s=>s.date.startsWith(month)).length,totalEarnings=sum(paid);
  return {success:true,totalStudents:students.length,totalTeachers:teachers.length,activeCourses:courses.filter(c=>c.status==="Published").length,
    totalCourses:courses.length,newRegistrations,registrationsToday:students.filter(s=>s.date===today).length,
    totalEarnings,pendingEarnings:sum(pending),totalPayments:payments.length,
    registrationNote:"Registrations this month",earningStatus:"Verified and manually recorded paid fees",series};
}
async function workspaceSaveStudent(env,actor,id,body) {
  const name=workspaceText(body.name,"full name",100),email=workspaceEmail(body.email),phone=workspacePhone(body.phone);
  
  // A new student can exist independently of any course.
  const courseId=body.courseId==null||body.courseId===""?null:workspaceId(body.courseId,"course");
  const date=workspaceDate(body.date),status=workspaceStatus(body.status,["active","inactive"]);
  if(courseId){
    const course=await workspaceCourse(env,courseId);
    if(course.archived&&course.status==="draft") workspaceFail("Select a non-archived course.",409);
  }
  const current=id?await workspaceUser(env,id,"student"):null;
  if(current&&!courseId){
    const previous=await env.DB.prepare(`SELECT course_id FROM enrollments WHERE student_id=? AND status='active' LIMIT 1`).bind(id).first();
    if(current.primary_course_id||previous)workspaceFail("Keep the current course or choose another course.",409);
  }
  const studentId=id||randomHex(16),storedPhone=phone||"edb-unassigned:"+studentId;
  if(current && current.email_verified===1 && current.email.toLowerCase()!==email)
    workspaceFail("Verified email changes require the account recovery process.",409);
  if(current && current.claimable && (current.email.toLowerCase()!==email || current.phone!==storedPhone))
    workspaceFail("Finish registration before changing the student's identity.",409);
  await workspaceEmailAvailable(env,email,phone,studentId);
  const dateValue=date+"T00:00:00.000Z",disabled=status==="inactive"?1:0;
  let batch=[];
  if(!current) {
    // Dashboard has no student password field. Store an unknowable hash; normal
    // Register + email OTP lets the student safely claim the pre-created account.
    batch.push(env.DB.prepare(`INSERT INTO users (id,name,email,phone,password_hash,role,status,email_verified,created_at)
      VALUES (?,?,?,?,?,'student','pending',0,?)`).bind(studentId,name,email,storedPhone,await hashPassword(randomHex(32)),dateValue));
    batch.push(env.DB.prepare(`INSERT INTO edb_workspace_users (user_id,primary_course_id,claimable,disabled)
      VALUES (?,?,1,?)`).bind(studentId,courseId,disabled));
  } else {
    if(current.primary_course_id && current.primary_course_id!==courseId) {
      const payment=await env.DB.prepare("SELECT id FROM payment_requests WHERE student_id=? AND course_id=? LIMIT 1").bind(studentId,current.primary_course_id).first();
      if(payment) workspaceFail("Course transfer requires manual payment reconciliation.",409);
    }
    // Verified users may be explicitly enabled. Claimable/unverified users stay pending.
    const nextStatus=disabled||current.email_verified!==1?"pending":"active";
    batch.push(env.DB.prepare("UPDATE users SET name=?,email=?,phone=?,created_at=?,status=? WHERE id=? AND role='student'")
      .bind(name,email,storedPhone,dateValue,nextStatus,studentId));
    batch.push(env.DB.prepare(`INSERT INTO edb_workspace_users (user_id,primary_course_id,disabled) VALUES (?,?,?)
      ON CONFLICT(user_id) DO UPDATE SET primary_course_id=excluded.primary_course_id,disabled=excluded.disabled`).bind(studentId,courseId,disabled));
    if(disabled) batch.push(env.DB.prepare("DELETE FROM sessions WHERE user_id=?").bind(studentId));
  }
  // Course assignment is an explicit administrator decision; it is not a payment.
  if(courseId)batch.push(...workspaceEnrollment(env,studentId,courseId,actor.id));
  batch.push(workspaceAudit(env,actor,current?"update":"create","student",studentId));
  await env.DB.batch(batch);
  return workspaceReply(studentId,current?"Student updated.":"Student added. Ask the student to register with the same email to activate their account.",!current);
}
async function workspaceSaveTeacher(env,actor,id,body) {
  if(body.role!==undefined&&body.role!=="teacher") workspaceFail("Only the teacher role may be created here.",403);
  const name=workspaceText(body.name,"full name",100),email=workspaceEmail(body.email),subject=workspaceText(body.subject,"subject",150);
  const status=workspaceStatus(body.status,["active","inactive"]),disabled=status==="inactive"?1:0;
  const current=id?await workspaceUser(env,id,"teacher"):null,teacherId=id||randomHex(16);
  if(current&&current.email.toLowerCase()!==email) workspaceFail("Teacher email changes require a separate verified account recovery process.",409);
  await workspaceEmailAvailable(env,email,"",teacherId);
  const batch=[];
  if(!current) {
    const password=body.password;
    if(typeof password!=="string"||password.length<12||password.length>128) workspaceFail("Teacher password must be 12–128 characters.");
    // Administrator provisions credentials; email is treated as admin-confirmed.
    // The unique reserved phone is not a telephone number and never displayed.
    batch.push(env.DB.prepare(`INSERT INTO users (id,name,email,phone,password_hash,role,status,email_verified)
      VALUES (?,?,?,?,?,?,?,1)`).bind(teacherId,name,email,"edb-unassigned:"+teacherId,await hashPassword(password),await workspaceTeacherStorageRole(env),disabled?"pending":"active"));
  } else {
    const nextStatus=disabled||current.email_verified!==1?"pending":"active";
    batch.push(env.DB.prepare("UPDATE users SET name=?,status=? WHERE id=? AND role=?").bind(name,nextStatus,teacherId,current.role));
    if(disabled)batch.push(env.DB.prepare("DELETE FROM sessions WHERE user_id=?").bind(teacherId));
  }
  batch.push(env.DB.prepare(`INSERT INTO edb_workspace_users (user_id,subject,disabled) VALUES (?,?,?)
    ON CONFLICT(user_id) DO UPDATE SET subject=excluded.subject,disabled=excluded.disabled`).bind(teacherId,subject,disabled),
    workspaceAudit(env,actor,current?"update":"create","teacher",teacherId));
  await env.DB.batch(batch);
  return workspaceReply(teacherId,current?"Teacher updated.":"Teacher account created.",!current);
}
async function workspaceArchiveUser(env,actor,id,role) {
  const current=await workspaceUser(env,id,role);
  if(role==="teacher") {
    const assigned=await env.DB.prepare("SELECT c.id FROM edb_workspace_courses w JOIN courses c ON c.id=w.course_id WHERE w.teacher_id=? LIMIT 1").bind(id).first();
    if(assigned)workspaceFail("Reassign linked courses before removing this teacher.",409);
  } else {
    const payment=await env.DB.prepare("SELECT id FROM payment_requests WHERE student_id=? LIMIT 1").bind(id).first();
    if(payment)workspaceFail("Student has payment history. Deactivate instead of deleting.",409);
  }
  // Reversible database retention: remove from workspace, block sessions,
  // preserve course, exam and historical foreign-key references.
  await env.DB.batch([
    env.DB.prepare("UPDATE users SET status='pending' WHERE id=? AND role=?").bind(id,current.role),
    env.DB.prepare("DELETE FROM sessions WHERE user_id=?").bind(id),
    env.DB.prepare(`INSERT INTO edb_workspace_users (user_id,disabled,hidden) VALUES (?,1,1)
      ON CONFLICT(user_id) DO UPDATE SET disabled=1,hidden=1,pending_password_hash=NULL,pending_phone=NULL,pending_code_id=NULL`).bind(id),
    workspaceAudit(env,actor,"archive",role,id)]);
  return workspaceReply(id,role==="student"?"Student archived.":"Teacher archived.");
}
async function workspaceSaveCourse(env,actor,id,body) {
  const name=workspaceText(body.name,"course name",150),category=workspaceText(body.category,"exam/category",150,false);
  const teacherId=body.teacherId?workspaceId(body.teacherId,"instructor"):null,fee=workspaceMoney(body.fee,true),status=workspaceStatus(body.status,["published","draft","archived"]);
  const teacher=teacherId?await workspaceUser(env,teacherId,"teacher"):null;
  if(status==="published"&&teacher&&(teacher.disabled||teacher.status!=="active"))workspaceFail("A published course requires an active teacher.",409);
  const current=id?await workspaceCourse(env,id):null,courseId=id||randomHex(16),dbStatus=status==="published"?"published":"draft";
  const batch=current?[env.DB.prepare("UPDATE courses SET name=?,fee=?,status=? WHERE id=?").bind(name,fee,dbStatus,courseId)]:
    [env.DB.prepare("INSERT INTO courses (id,name,description,fee,thumbnail_url,status) VALUES (?,?,NULL,?,NULL,?)").bind(courseId,name,fee,dbStatus)];
  batch.push(env.DB.prepare(`INSERT INTO edb_workspace_courses (course_id,teacher_id,category,archived) VALUES (?,?,?,?)
    ON CONFLICT(course_id) DO UPDATE SET teacher_id=excluded.teacher_id,category=excluded.category,archived=excluded.archived`)
    .bind(courseId,teacherId,category,status==="archived"?1:0),
    workspaceAudit(env,actor,current?"update":"create","course",courseId));
  await env.DB.batch(batch);
  return workspaceReply(courseId,current?"Course updated.":"Course created.",!current);
}
async function workspaceDeleteCourse(env,actor,id) {
  await workspaceCourse(env,id);
  const linked=await env.DB.prepare(`SELECT 1 AS linked WHERE EXISTS (SELECT 1 FROM enrollments WHERE course_id=?)
    OR EXISTS (SELECT 1 FROM payment_requests WHERE course_id=?) OR EXISTS (SELECT 1 FROM modules WHERE course_id=?)
    OR EXISTS (SELECT 1 FROM edb_workspace_users WHERE primary_course_id=?)`).bind(id,id,id,id).first();
  if(linked)workspaceFail("This course has enrollment, payment or content history. Archive it instead.",409);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM edb_workspace_courses WHERE course_id=?").bind(id),
    env.DB.prepare("DELETE FROM courses WHERE id=?").bind(id),
    workspaceAudit(env,actor,"delete","course",id)]);
  return workspaceReply(id,"Course deleted.");
}
async function workspaceGetPayment(env,id) {
  const r=await env.DB.prepare(`SELECT p.*,COALESCE(w.manual,0) AS manual,COALESCE(w.refunded,0) AS refunded,
    COALESCE(w.method,'UPI') AS method,w.payment_date,COALESCE(w.hidden,0) AS hidden,d.gross_paise,d.discount_paise
    FROM payment_requests p LEFT JOIN edb_workspace_payments w ON w.payment_id=p.id
    LEFT JOIN edb_workspace_payment_discounts d ON d.payment_id=p.id WHERE p.id=? AND COALESCE(w.hidden,0)=0`).bind(id).first();
  if(!r)workspaceFail("Payment record not found.",404);return r;
}
// Only actual active enrollments are eligible for manual payment entries.
async function workspacePaymentCourses(env, studentId) {
  const list=await env.DB.prepare(`SELECT c.id,c.name,c.fee,c.status,COALESCE(w.archived,0) AS archived
    FROM courses c LEFT JOIN edb_workspace_courses w ON w.course_id=c.id
    WHERE EXISTS (SELECT 1 FROM enrollments e WHERE e.course_id=c.id AND e.student_id=? AND e.status='active')
    ORDER BY lower(c.name),c.id`).bind(studentId).all();
  return (list.results||[]).map(c=>({id:c.id,name:c.name,fee:Number(c.fee)||0,
    status:c.archived&&c.status==="draft"?"Archived":c.status==="published"?"Published":"Draft"}));
}
async function handleAdminPaymentCourses(request,env,studentId) {
  const auth=await requireStudentAdmin(request,env);if(auth.error)return auth.error;
  if(request.method!=="GET")return json({success:false,error:"Method not allowed."},405);
  try{
    await ensureWorkspaceSchema(env);
    await workspaceUser(env,studentId,"student");
    return json({success:true,discount_supported:true,courses:await workspacePaymentCourses(env,studentId)});
  }catch(error){
    if(error.workspaceStatus)return json({success:false,error:error.message},error.workspaceStatus);
    console.error("Payment course lookup failed:",error.message);
    return json({success:false,error:"Unable to load enrolled courses."},500);
  }
}
// The original single-course endpoint remains compatible. A batch records
// one independent ledger row per selected course in a single D1 transaction.
function workspaceManualPaymentStatements(env,actor,studentId,courseId,amount,date,method,status,paymentId,now) {
  const s=status==="paid"?"approved":status==="failed"?"rejected":"pending";
  return [
    env.DB.prepare(`INSERT INTO payment_requests (id,student_id,course_id,amount,utr_number,screenshot_key,status,submitted_at,verified_at,verified_by,rejection_reason)
      VALUES (?,?,?,?,?,'',?,?,?,?,?)`).bind(paymentId,studentId,courseId,amount,"ADMIN-"+paymentId,s,now,s==="pending"?null:now,s==="pending"?null:actor.id,s==="rejected"?"Manually recorded failed payment":null),
    env.DB.prepare("INSERT INTO edb_workspace_payments (payment_id,method,payment_date,manual) VALUES (?,?,?,1)").bind(paymentId,method,date),
    workspaceAudit(env,actor,"create","payment",paymentId)
  ];
}
// Flat batch discount, allocated by largest remainder in integer paise.
// Reserve one paisa per selected course (the existing ledger requires
// positive payments), then allocate proportionally to discount capacity.
function allocatePaymentDiscount(items, discount) {
  const gross=items.map(i=>Math.round(Number(i.amount)*100));
  const subtotalPaise=gross.reduce((sum,x)=>sum+x,0);
  const dPaise=Math.round(discount*100);
  if(typeof discount!=="number"||!Number.isFinite(discount)||discount<0||
      !Number.isSafeInteger(dPaise)||Math.abs(discount*100-dPaise)>0.00002)
    throw Error("Enter a non-negative discount with at most two decimal places.");
  const capacity=subtotalPaise-gross.length;
  if(dPaise>capacity)throw Error("Discount must leave a positive payable amount for every selected course.");
  const shares=gross.map(()=>0);
  if(dPaise>0){
    const cap=BigInt(capacity),discountBig=BigInt(dPaise);
    const parts=gross.map((g,i)=>{
      const product=discountBig*BigInt(g-1);
      shares[i]=Number(product/cap);
      return {i,rem:product%cap};
    });
    let spare=dPaise-shares.reduce((sum,x)=>sum+x,0);
    parts.sort((a,b)=>a.rem>b.rem?-1:a.rem<b.rem?1:(items[a.i].courseId<items[b.i].courseId?-1:items[a.i].courseId>items[b.i].courseId?1:0));
    for(const p of parts){if(!spare)break;if(shares[p.i]<gross[p.i]-1){shares[p.i]++;spare--;}}
    if(spare)throw Error("Unable to allocate discount exactly.");
  }
  return {subtotal:subtotalPaise/100,discount:dPaise/100,total:(subtotalPaise-dPaise)/100,
    entries:items.map((item,i)=>({courseId:item.courseId,grossPaise:gross[i],discountPaise:shares[i],netPaise:gross[i]-shares[i]}))};
}
async function handleAdminPaymentBatch(request,env) {
  const auth=await requireStudentAdmin(request,env);if(auth.error)return auth.error;
  if(request.method!=="POST")return json({success:false,error:"Method not allowed."},405);
  try{
    await ensureWorkspaceSchema(env);
    const actor=auth.user,body=await workspaceBody(request);
    const studentId=workspaceId(body.studentId,"student");
    const requestId=workspaceText(body.requestId,"request ID",32).toLowerCase();
    if(!/^[a-f0-9]{32}$/.test(requestId))workspaceFail("Invalid payment request ID.");
    const date=workspaceDate(body.date),method=workspaceText(body.method,"payment method",30);
    if(!["UPI","Bank transfer","Cash","Card","Other"].includes(method))workspaceFail("Select a valid payment method.");
    const status=workspaceStatus(body.status,["paid","pending","failed"]);
    if(!Array.isArray(body.items)||body.items.length<1||body.items.length>10)
      workspaceFail("Select 1 to 10 courses per payment entry.");
    const items=body.items.map(item=>{
      if(!item||typeof item!=="object"||Array.isArray(item)||typeof item.amount!=="number")workspaceFail("Enter a valid amount for every selected course.");
      return {courseId:workspaceId(item.courseId,"course"),amount:workspaceMoney(item.amount)};
    }).sort((a,b)=>a.courseId<b.courseId?-1:a.courseId>b.courseId?1:0);
    const ids=items.map(i=>i.courseId);
    if(new Set(ids).size!==ids.length)workspaceFail("Each course may be selected only once.");
    let calculation;
    try{calculation=allocatePaymentDiscount(items,body.discount===undefined?0:body.discount);}
    catch(error){workspaceFail(error.message);}
    const {subtotal,discount,total,entries}=calculation;
    // Preserve the original fingerprint format for older zero-discount batches.
    const fingerprint=await sha256(JSON.stringify({studentId,date,method,status,items,...(discount>0?{discount}:{})}));
    const find=()=>env.DB.prepare("SELECT fingerprint,payment_ids FROM edb_workspace_payment_batches WHERE actor_id=? AND request_id=?").bind(actor.id,requestId).first();
    const receipt=(prior)=>{
      if(prior.fingerprint!==fingerprint)workspaceFail("This payment request ID has already been used with different details.",409);
      return json({success:true,already_recorded:true,paymentIds:JSON.parse(prior.payment_ids),recordCount:items.length,subtotal,discount,total,message:"These payments were already recorded. No duplicates were created."});
    };
    // A retry returns the original committed receipt even if the student's
    // enrollment has since changed, so a network timeout is safe to retry.
    const prior=await find();if(prior)return receipt(prior);
    await workspaceUser(env,studentId,"student");
    const eligible=new Set((await workspacePaymentCourses(env,studentId)).map(c=>String(c.id)));
    if(ids.some(id=>!eligible.has(id)))workspaceFail("Every selected course must be actively assigned to this student. Add them through Course Management first.",409);
    const paymentIds=items.map(()=>randomHex(16)),now=new Date().toISOString();
    const placeholders=ids.map(()=>"?").join(",");
    // The NOT NULL fingerprint guard rechecks membership in the same D1
    // transaction as the writes. A changed enrollment aborts the entire batch.
    const group=env.DB.prepare(`INSERT INTO edb_workspace_payment_batches (actor_id,request_id,fingerprint,payment_ids,created_at)
      VALUES (?,?,CASE WHEN EXISTS (SELECT 1 FROM users u LEFT JOIN edb_workspace_users w ON w.user_id=u.id
      WHERE u.id=? AND u.role='student' AND COALESCE(w.hidden,0)=0)
      AND (SELECT COUNT(DISTINCT e.course_id) FROM enrollments e JOIN courses c ON c.id=e.course_id
      WHERE e.student_id=? AND e.status='active' AND e.course_id IN (${placeholders}))=? THEN ? ELSE NULL END,?,?)`)
      .bind(actor.id,requestId,studentId,studentId,...ids,ids.length,fingerprint,JSON.stringify(paymentIds),now);
    const batch=[group,...entries.flatMap((entry,i)=>workspaceManualPaymentStatements(env,actor,studentId,entry.courseId,entry.netPaise/100,date,method,status,paymentIds[i],now))];
    // Keep the original amount and allocated discount attached to each ledger
    // row, in the same atomic transaction. One statement covers the entire batch.
    if(discount>0)batch.push(env.DB.prepare("INSERT INTO edb_workspace_payment_discounts (payment_id,gross_paise,discount_paise) VALUES "+
      entries.map(()=>"(?,?,?)").join(",")).bind(...entries.flatMap((entry,i)=>[paymentIds[i],entry.grossPaise,entry.discountPaise])));
    try{await env.DB.batch(batch);}catch(error){
      // Concurrent same-key submissions race on the group primary key. Only
      // the committed transaction wins; return its receipt if it matches.
      const winner=await find();if(winner)return receipt(winner);
      if(/not null constraint failed: edb_workspace_payment_batches\.fingerprint/i.test(String(error.message)))
        workspaceFail("Enrollment changed while recording. Refresh and try again. No payments were saved.",409);
      throw error;
    }
    return json({success:true,already_recorded:false,paymentIds,recordCount:items.length,subtotal,discount,total,message:items.length+" course payment record(s) saved."},201);
  }catch(error){
    if(error.workspaceStatus)return json({success:false,error:error.message},error.workspaceStatus);
    console.error("Manual payment batch failed:",error.message);
    return json({success:false,error:"Unable to confirm the payment batch. Retry the same details to avoid duplicates."},500);
  }
}
async function workspaceSavePayment(env,actor,id,body) {
  const studentId=workspaceId(body.studentId,"student"),courseId=workspaceId(body.courseId,"course");
  const amount=workspaceMoney(body.amount),date=workspaceDate(body.date),method=workspaceText(body.method,"payment method",30);
  if(!["UPI","Bank transfer","Cash","Card","Other"].includes(method))workspaceFail("Select a valid payment method.");
  const status=workspaceStatus(body.status,["paid","pending","refunded","failed"]);
  const current=id?await workspaceGetPayment(env,id):null;
  await workspaceUser(env,studentId,"student");const course=await workspaceCourse(env,courseId);
  const paymentId=id||randomHex(16),now=new Date().toISOString();
  if(!current) {
    if(status==="refunded")workspaceFail("Create a paid record first before recording a refund.");
    const assigned=await env.DB.prepare("SELECT id FROM enrollments WHERE student_id=? AND course_id=? AND status='active' LIMIT 1").bind(studentId,courseId).first();
    if(!assigned)workspaceFail("Assign the student to this course first.",409);
    // A manual ledger record is not an online transaction and does not automatically grant access.
    // Generated references are intentionally prefixed ADMIN- and are not bank UTRs.
    await env.DB.batch(workspaceManualPaymentStatements(env,actor,studentId,courseId,amount,date,method,status,paymentId,now));
    return workspaceReply(paymentId,"Manual payment recorded.",true);
  }
  // Preserve underlying student-submitted evidence and immutable settled amounts.
  if(String(current.student_id)!==studentId || String(current.course_id)!==courseId)
    workspaceFail("A recorded payment cannot be reassigned to another student or course.",409);
  if(current.gross_paise!=null&&Number(current.amount)!==amount)
    workspaceFail("Discounted payment amounts are locked to preserve the discount breakdown. Remove an incorrect pending/failed manual entry and record it again.",409);
  if(Number(current.amount)!==amount && (!current.manual||current.status!=="pending"))
    workspaceFail("Settled or student-submitted payment amounts cannot be changed.",409);
  const old=workspacePaymentStatus(current).toLowerCase();
  if(old==="refunded" && status!=="refunded")workspaceFail("A refunded payment cannot be reopened.",409);
  if(old==="paid" && !["paid","refunded"].includes(status))workspaceFail("Paid payments can only be marked refunded.",409);
  if(old==="failed" && status!=="failed")workspaceFail("A failed payment is closed. Record a new payment.",409);
  if(status==="refunded" && !["paid","refunded"].includes(old))workspaceFail("Only paid payments can be marked refunded.",409);
  if(!current.manual && (method!==current.method||date!==(current.payment_date||workspaceDateOf(current.submitted_at))))
    workspaceFail("Student-submitted payment date and method cannot be changed.",409);
  if(current.manual&&old!=="pending"&&(method!==current.method||date!==(current.payment_date||workspaceDateOf(current.submitted_at))))
    workspaceFail("Settled payment metadata cannot be changed.",409);
  const next=status==="paid"||status==="refunded"?"approved":status==="failed"?"rejected":"pending";
  if(!current.manual&&old==="pending"&&status==="paid"&&(Number(course.fee)!==amount||course.status!=="published"))
    workspaceFail("Payment must match the published course fee before approval.",409);
  const batch=[];
  // Conditional scope mitigates concurrent review; only a pending row is transitioned.
  if(old==="pending") {
    batch.push(env.DB.prepare(`UPDATE payment_requests SET amount=?,status=?,verified_at=?,verified_by=?,rejection_reason=?
      WHERE id=? AND status='pending' AND NOT EXISTS (SELECT 1 FROM edb_workspace_payments w WHERE w.payment_id=payment_requests.id AND w.hidden=1)`).bind(amount,next,next==="pending"?null:now,next==="pending"?null:actor.id,next==="rejected"?"Rejected in admin workspace":null,id));
    if(next==="approved"&&!current.manual) batch.push(
      env.DB.prepare(`UPDATE enrollments SET status='active',approved_at=?,approved_by=?
        WHERE student_id=? AND course_id=? AND status<>'active' AND EXISTS
        (SELECT 1 FROM payment_requests WHERE id=? AND status='approved' AND verified_at=? AND verified_by=?)`).bind(now,actor.id,studentId,courseId,id,now,actor.id),
      env.DB.prepare(`INSERT INTO enrollments (id,student_id,course_id,status,access_type,approved_at,approved_by)
        SELECT ?,?,?,'active','lifetime',?,? WHERE EXISTS
        (SELECT 1 FROM payment_requests WHERE id=? AND status='approved' AND verified_at=? AND verified_by=?)
        AND NOT EXISTS (SELECT 1 FROM enrollments WHERE student_id=? AND course_id=?)`).bind(randomHex(16),studentId,courseId,now,actor.id,id,now,actor.id,studentId,courseId));
  }
  // A refund here records a bookkeeping status only, never transfers money.
  const metaSql=old==="pending"?`INSERT INTO edb_workspace_payments (payment_id,method,payment_date,manual,refunded)
    SELECT ?,?,?,?,0 WHERE EXISTS (SELECT 1 FROM payment_requests WHERE id=? AND status=? AND COALESCE(verified_at,'')=COALESCE(?,'') AND COALESCE(verified_by,'')=COALESCE(?,''))
    ON CONFLICT(payment_id) DO UPDATE SET method=excluded.method,payment_date=excluded.payment_date`:
    `INSERT INTO edb_workspace_payments (payment_id,method,payment_date,manual,refunded) VALUES (?,?,?,?,?)
      ON CONFLICT(payment_id) DO UPDATE SET method=excluded.method,payment_date=excluded.payment_date,refunded=MAX(refunded,excluded.refunded)`;
  batch.push(old==="pending"?env.DB.prepare(metaSql).bind(id,method,date,current.manual,id,next,next==="pending"?null:now,next==="pending"?null:actor.id):
    env.DB.prepare(metaSql).bind(id,method,date,current.manual,status==="refunded"?1:0));
  batch.push(workspaceAudit(env,actor,status==="refunded"?"record_refund":old==="pending"?"review_attempt":"update","payment",id));
  const result=await env.DB.batch(batch);
  if(old==="pending"&&!result[0]?.meta?.changes)workspaceFail("Payment changed while being reviewed. Refresh and try again.",409);
  return workspaceReply(id,status==="refunded"?"Refund status recorded (no money transferred).":"Payment updated.");
}
async function workspaceDeletePayment(env,actor,id) {
  const p=await workspaceGetPayment(env,id);
  if(!p.manual||p.refunded||p.status==="approved")workspaceFail("Payment history must be retained. Only pending/failed manual records may be removed.",409);
  const result=await env.DB.batch([
    env.DB.prepare("UPDATE edb_workspace_payments SET hidden=1 WHERE payment_id=? AND manual=1 AND hidden=0 AND EXISTS (SELECT 1 FROM payment_requests WHERE id=? AND status IN ('pending','rejected'))").bind(id,id),
    workspaceAudit(env,actor,"archive_attempt","payment",id)]);
  if(!result[0]?.meta?.changes)workspaceFail("Payment changed while being reviewed. Refresh and try again.",409);
  return workspaceReply(id,"Manual payment removed from workspace; audit history retained.");
}
// Per-course manual enrollment and roster. Uses the same authoritative table
// as student access/payment approval; does not create or approve payments.
async function handleAdminCourseEnrollment(request, env, courseId) {
  const auth = await requireStudentAdmin(request, env);
  if (auth.error) return auth.error;
  if (!["GET", "POST", "DELETE"].includes(request.method))
    return json({success:false,error:"Method not allowed."},405);
  await ensureWorkspaceSchema(env);
  try {
    const course = await workspaceCourse(env, courseId);
    const archived = !!course.archived && course.status === "draft";
    const courseInfo = {id:course.id,name:course.name,status:archived?"archived":course.status};
    if (request.method === "GET") {
      const params = new URL(request.url).searchParams;
      const view = params.get("view") || "enrolled";
      if (!["available","enrolled"].includes(view)) workspaceFail("Invalid enrollment view.");
      const q = (params.get("q") || "").trim().toLowerCase();
      if (q.length > 150) workspaceFail("Search must be at most 150 characters.");
      const page = Number(params.get("page") || 1);
      if (!Number.isSafeInteger(page) || page < 1 || page > 1000000) workspaceFail("Invalid page.");
      const limit = 20, offset = (page-1)*limit;
      const active = "EXISTS (SELECT 1 FROM enrollments e WHERE e.student_id=u.id AND e.course_id=? AND e.status='active')";
      const condition = view === "enrolled" ? active :
        "NOT " + active + " AND COALESCE(w.disabled,0)=0 AND u.status IN ('active','pending')";
      const where = `FROM users u LEFT JOIN edb_workspace_users w ON w.user_id=u.id
        WHERE u.role='student' AND COALESCE(w.hidden,0)=0 AND ${condition}
        AND (?='' OR instr(lower(u.name),?)>0 OR instr(lower(u.email),?)>0
          OR instr(lower(CASE WHEN u.phone LIKE 'edb-unassigned:%' THEN '' ELSE COALESCE(u.phone,'') END),?)>0)`;
      const args = [courseId,q,q,q,q];
      const [count, list] = await Promise.all([
        env.DB.prepare("SELECT COUNT(*) AS total "+where).bind(...args).first(),
        env.DB.prepare(`SELECT u.id,u.name,u.email,u.phone,u.status,u.email_verified,
          COALESCE(w.disabled,0) AS disabled,
          (SELECT MAX(e.approved_at) FROM enrollments e
           WHERE e.student_id=u.id AND e.course_id=? AND e.status='active') AS approved_at
          ${where} ORDER BY lower(u.name),u.id LIMIT ? OFFSET ?`)
          .bind(courseId,...args,limit,offset).all()
      ]);
      return json({success:true,course:courseInfo,view,page,limit,total:Number(count?.total||0),
        students:(list.results||[]).map(s=>({id:s.id,name:s.name,email:s.email,phone:workspaceDisplayPhone(s.phone),
          account_status:s.disabled?"Inactive":s.status==="active"&&s.email_verified===1?"Active":s.status==="pending"||s.email_verified!==1?"Pending verification":"Inactive",
          approved_at:s.approved_at}))});
    }

    const body = await workspaceBody(request);
    const studentId = workspaceId(body.studentId,"student");
    const student = await workspaceUser(env,studentId,"student");
    if (request.method === "DELETE") {
      const now = new Date().toISOString();
      const active = "EXISTS (SELECT 1 FROM enrollments WHERE student_id=? AND course_id=? AND status='active')";
      // Atomic and idempotent. Revoke duplicate active rows too; keep the
      // original enrollment metadata, paid invoices, account and lesson progress.
      const result = await env.DB.batch([
        env.DB.prepare(`INSERT INTO edb_workspace_audit (id,actor_id,action,resource,record_id,created_at)
          SELECT ?,?,'manual_remove','course_enrollment',?,? WHERE ${active}`)
          .bind(randomHex(16),auth.user.id,courseId+":"+studentId,now,studentId,courseId),
        env.DB.prepare("UPDATE enrollments SET status='inactive' WHERE student_id=? AND course_id=? AND status='active'")
          .bind(studentId,courseId),
        // Do not let the removed course remain the student's primary dashboard assignment.
        // Any other active courses remain authoritative.
        env.DB.prepare(`UPDATE edb_workspace_users SET primary_course_id=NULL
          WHERE user_id=? AND primary_course_id=?
          AND NOT EXISTS (SELECT 1 FROM enrollments WHERE student_id=? AND course_id=? AND status='active')
          AND EXISTS (SELECT 1 FROM enrollments WHERE student_id=? AND course_id=? AND status='inactive')`)
          .bind(studentId,courseId,studentId,courseId,studentId,courseId)
      ]);
      const removed = Number(result[1]?.meta?.changes||0);
      return json({success:true,removed:removed>0,already_removed:removed===0,
        message:removed?"Student removed from this course. Account, other courses and payment history are unchanged.":"Student is not actively enrolled in this course."});
    }
    if (archived) workspaceFail("Archived courses cannot accept enrollments.",409);
    if (student.disabled || !["active","pending"].includes(student.status))
      workspaceFail("This student account is inactive.",409);
    const now = new Date().toISOString();
    // Recheck eligibility atomically with the write in case a course/student
    // is archived or disabled after the initial authorization checks.
    const eligible = `EXISTS (SELECT 1 FROM users u LEFT JOIN edb_workspace_users w ON w.user_id=u.id
      WHERE u.id=? AND u.role='student' AND u.status IN ('active','pending')
      AND COALESCE(w.disabled,0)=0 AND COALESCE(w.hidden,0)=0)
      AND EXISTS (SELECT 1 FROM courses c LEFT JOIN edb_workspace_courses w ON w.course_id=c.id
      WHERE c.id=? AND NOT (COALESCE(w.archived,0)=1 AND c.status='draft'))`;
    const noActive = "NOT EXISTS (SELECT 1 FROM enrollments WHERE student_id=? AND course_id=? AND status='active')";
    // D1 batch is atomic and sequential: audit only a new grant, reactivate
    // at most one former enrollment, otherwise insert. Repeated requests are
    // idempotent even without a UNIQUE(student_id,course_id) constraint.
    const result = await env.DB.batch([
      env.DB.prepare(`INSERT INTO edb_workspace_audit (id,actor_id,action,resource,record_id,created_at)
        SELECT ?,?,'manual_enroll','course_enrollment',?,? WHERE ${eligible} AND ${noActive}`)
        .bind(randomHex(16),auth.user.id,courseId+":"+studentId,now,studentId,courseId,studentId,courseId),
      env.DB.prepare(`UPDATE enrollments SET status='active',approved_at=?,approved_by=?
        WHERE id=(SELECT id FROM enrollments WHERE student_id=? AND course_id=? AND COALESCE(status,'')<>'active'
          ORDER BY approved_at DESC,id LIMIT 1) AND ${eligible} AND ${noActive}`)
        .bind(now,auth.user.id,studentId,courseId,studentId,courseId,studentId,courseId),
      env.DB.prepare(`INSERT INTO enrollments (id,student_id,course_id,status,access_type,approved_at,approved_by)
        SELECT ?,?,?,'active','lifetime',?,? WHERE ${eligible} AND ${noActive}`)
        .bind(randomHex(16),studentId,courseId,now,auth.user.id,studentId,courseId,studentId,courseId)
    ]);
    const changed = Number(result[1]?.meta?.changes||0)+Number(result[2]?.meta?.changes||0);
    if (!changed) {
      const enrollment = await env.DB.prepare("SELECT id FROM enrollments WHERE student_id=? AND course_id=? AND status='active' LIMIT 1").bind(studentId,courseId).first();
      if (!enrollment) workspaceFail("Student or course eligibility changed. Refresh and try again.",409);
      return json({success:true,already_enrolled:true,message:"Student is already enrolled in this course."});
    }
    return json({success:true,already_enrolled:false,message:"Student enrolled successfully. No payment record was created or changed."},201);
  } catch (error) {
    if (error.workspaceStatus) return json({success:false,error:error.message},error.workspaceStatus);
    console.error("Course enrollment error:",error.message);
    return json({success:false,error:"Unable to complete enrollment. Please refresh and try again."},500);
  }
}

async function handleWorkspaceAPI(request,env,resource,id=null) {
  const auth=await requireStudentAdmin(request,env);
  if(auth.error)return auth.error;
  await ensureWorkspaceSchema(env);
  const actor=auth.user,method=request.method;
  try {
    if(["overview","stats","dashboard","analytics"].includes(resource)&&method==="GET"&&!id)return json(await workspaceStats(env));
    if(method==="GET"&&!id) {
      const get={students:workspaceStudents,teachers:workspaceTeachers,courses:workspaceCourses,payments:workspacePayments}[resource];
      if(!get)return json({success:false,error:"Route not found."},404);
      let rows=await get(env);
      const url=new URL(request.url),q=(url.searchParams.get("q")||"").trim().toLowerCase();
      const status=(url.searchParams.get("status")||"").trim().toLowerCase();
      if(q)rows=rows.filter(r=>[r.id,r.name,r.email,r.phone,r.student_name,r.course_name,r.subject,r.category].some(x=>String(x||"").toLowerCase().includes(q)));
      if(status)rows=rows.filter(r=>r.status.toLowerCase()===status||r.raw_status===status);
      return json({success:true,[resource]:rows});
    }
    if(method==="GET"&&id){
      const get={students:workspaceStudents,teachers:workspaceTeachers,courses:workspaceCourses,payments:workspacePayments}[resource];
      const row=get?(await get(env)).find(r=>r.id===id):null;
      return row?json({success:true,record:row}):json({success:false,error:"Record not found."},404);
    }
    if(method==="POST"&&!id||["PATCH","PUT"].includes(method)&&id){
      const body=await workspaceBody(request);
      if(resource==="students")return await workspaceSaveStudent(env,actor,id,body);
      if(resource==="teachers")return await workspaceSaveTeacher(env,actor,id,body);
      if(resource==="courses")return await workspaceSaveCourse(env,actor,id,body);
      if(resource==="payments")return await workspaceSavePayment(env,actor,id,body);
    }
    if(method==="DELETE"&&id) {
      if(resource==="students")return await workspaceArchiveUser(env,actor,id,"student");
      if(resource==="teachers")return await workspaceArchiveUser(env,actor,id,"teacher");
      if(resource==="courses")return await workspaceDeleteCourse(env,actor,id);
      if(resource==="payments")return await workspaceDeletePayment(env,actor,id);
    }
    return json({success:false,error:"Method not allowed."},405);
  } catch(error) {
    if(error.workspaceStatus)return json({success:false,error:error.message},error.workspaceStatus);
    if(/unique constraint|constraint failed.*unique/i.test(String(error.message)))return json({success:false,error:"A record with these details already exists."},409);
    console.error("Admin workspace error:",error.message);
    return json({success:false,error:"Unable to complete the request. Check D1 schema and server logs."},500);
  }
}

// =====================================================
// MAIN REQUEST HANDLER
// =====================================================
// =====================================================
// CURRENT AFFAIRS - GOOGLE DRIVE ONLY. D1 is used only for existing admin authentication.
// =====================================================
async function handleCurrentAffairs(request, env, parts, url, quiz=false) {
  const admin=!!parts[1],id=parts[2]||"",image=!quiz&&!!parts[3],quizOp=quiz?(parts[3]||""):"",submit=quizOp==="submit",method=request.method;
  let quizUser=null;
  if(admin){
    if(!env.DB)return json({success:false,error:"Database binding for admin authentication is missing."},500);
    const auth=await requireStudentAdmin(request,env);if(auth.error)return auth.error;
  }else if(method!=="GET"&&!(quiz&&submit&&id&&method==="POST"))return json({success:false,error:"Method not allowed."},405);
  if(quiz&&!admin&&id){
    if(!env.DB)return json({success:false,error:"Database binding for student login is missing."},500);
    quizUser=await authenticateUser(request,env);
    if(!quizUser)return json({success:false,error:"Student login required."},401);
    if(quizUser.role!=="student")return json({success:false,error:"A student account is required to attempt quizzes."},403);
  }
  const remote=typeof env.GOOGLE_CA_API_URL==="string"?env.GOOGLE_CA_API_URL.trim():"";
  const secret=typeof env.GOOGLE_CA_API_SECRET==="string"?env.GOOGLE_CA_API_SECRET:"";
  // Diagnose configuration without exposing credentials or configuration details to public visitors.
  const configProblems=[];
  if(!remote)configProblems.push("GOOGLE_CA_API_URL is missing");
  if(!secret.trim())configProblems.push("GOOGLE_CA_API_SECRET is missing");
  else if(secret.length<32)configProblems.push("GOOGLE_CA_API_SECRET must contain at least 32 characters");
  else if(secret!==secret.trim())configProblems.push("GOOGLE_CA_API_SECRET has leading or trailing whitespace");
  let endpoint;
  if(remote) {
    try { endpoint=new URL(remote); } catch (_) {}
    if(!endpoint||endpoint.protocol!=="https:"||endpoint.hostname!=="script.google.com"||
       endpoint.username||endpoint.password||endpoint.port||endpoint.search||endpoint.hash||
       !/^\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(endpoint.pathname))
      configProblems.push("GOOGLE_CA_API_URL must be the Google Apps Script Web App /exec URL");
  }
  if(configProblems.length)return json({success:false,error:admin?
    configProblems.join(". ")+". Check the Production environment in Cloudflare Settings > Variables and Secrets, then redeploy.":
    "Current Affairs Google Drive service is not configured."},503);
  let action,data;
  if(quiz){
    if(method==="GET"&&!quizOp){
      action=id?"quizGet":"quizList";
      data=id?{date:id}:{month:url.searchParams.get("month")||"",status:admin?url.searchParams.get("status")||"":"",page:url.searchParams.get("page")||1,limit:20};
    }else if(!admin&&quizUser&&id&&method==="GET"&&["history","merit"].includes(quizOp)){
      action=quizOp==="history"?"quizHistory":"quizMerit";
      data={date:id,studentId:String(quizUser.id),attemptId:quizOp==="history"?url.searchParams.get("attempt")||"":""};
    }else if((admin&&id&&!quizOp&&method==="PUT")||(!admin&&quizUser&&id&&submit&&method==="POST")){
      const cap=submit?8192:512000;
      if(Number(request.headers.get("content-length")||0)>cap)return json({success:false,error:"Quiz request is too large."},413);
      let raw,body;
      try{raw=await request.text();if(new TextEncoder().encode(raw).length>cap)return json({success:false,error:"Quiz request is too large."},413);body=JSON.parse(raw);}catch{return json({success:false,error:"Invalid JSON request."},400);}
      if(!body||typeof body!=="object"||Array.isArray(body))return json({success:false,error:"Invalid quiz."},400);
      if(submit){action="quizGrade";data={date:id,revision:body.revision,answers:body.answers,attemptId:body.attemptId,studentId:String(quizUser.id),studentName:String(quizUser.name||"Student").slice(0,150)};}
      else{action="quizSave";data={date:id,title:body.title,status:body.status,revision:body.revision,questions:body.questions};}
    }else return json({success:false,error:"Method not allowed."},405);
  }else if(method==="GET"){
    action=image?"image":id?"get":"list";
    data=id?{id}:{month:url.searchParams.get("month")||"",category:url.searchParams.get("category")||"",q:url.searchParams.get("q")||"",status:admin?url.searchParams.get("status")||"":"",page:url.searchParams.get("page")||1,limit:20};
  }else if(admin&&!image&&((method==="POST"&&!id)||(method==="PUT"&&id)||(method==="DELETE"&&id))){
    const length=Number(request.headers.get("content-length")||0);
    if(length>4500000)return json({success:false,error:"Image or request is too large (maximum image size 3 MB)."},413);
    let raw;try{raw=await request.text();}catch{return json({success:false,error:"Invalid request."},400);}
    if(new TextEncoder().encode(raw).length>4500000)return json({success:false,error:"Request is too large."},413);
    let body;try{body=JSON.parse(raw);}catch{return json({success:false,error:"Invalid JSON."},400);}
    if(!body||typeof body!=="object"||Array.isArray(body))return json({success:false,error:"Invalid article."},400);
    data={title:body.title,date:body.date,category:body.category,body:body.body,sourceUrl:body.sourceUrl,imageAlt:body.imageAlt,status:body.status,revision:body.revision,removeImage:body.removeImage===true,image:body.image,id};
    action=method==="DELETE"?"archive":"save";
  }else return json({success:false,error:"Method not allowed."},405);
  try{
    const upstream=await fetch(endpoint.href,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({secret,action,data,admin}),redirect:"follow"});
    const result=await upstream.json().catch(()=>null);
    // Upstream authentication is independent of the user's admin session.
    // Never return an upstream 401 to the browser, which would incorrectly sign the admin out.
    if(result?.status===401||result?.status===403||upstream.status===401||upstream.status===403){
      return json({success:false,error:admin?
        "Google Drive authorization failed. GOOGLE_CA_API_SECRET must exactly match CA_API_SECRET in Apps Script. Confirm Web App access is Anyone and redeploy both services if needed.":
        "Current Affairs storage is temporarily unavailable."},503);
    }
    if(!upstream.ok||!result){
      return json({success:false,error:admin?
        "Google Apps Script did not return a valid API response. Check the deployed /exec URL, Execute as Me, and Who has access: Anyone.":
        "Current Affairs storage is temporarily unavailable."},502);
    }
    if(result.success!==true){
      if(quiz&&result.status===404&&result.error==="Unknown action.")return json({success:false,error:admin?"Daily Quiz storage is not deployed. Update the existing Current Affairs Apps Script Code.gs and deploy a new version.":"Daily quizzes are not available yet."},503);
      const code=[400,404,405,409,413,429,503].includes(result.status)?result.status:502;
      return json({success:false,error:typeof result.error==="string"?result.error:"Google Drive service unavailable."},code);
    }
    if(image){
      const mime=result.data?.mime,b64=result.data?.base64;
      if(!["image/jpeg","image/png","image/webp"].includes(mime)||typeof b64!=="string"||b64.length>4194310)return json({success:false,error:"Invalid image."},502);
      const decoded=atob(b64),bytes=Uint8Array.from(decoded,c=>c.charCodeAt(0));
      if(bytes.length>3*1024*1024)return json({success:false,error:"Image too large."},502);
      return new Response(bytes,{headers:{"Content-Type":mime,"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}});
    }
    return json({success:true,...result.data});
  }catch(error){console.error("Current Affairs Drive connection failed:",error.message);return json({success:false,error:"Could not connect to Google Drive Current Affairs service."},502);}
}

export async function onRequest(context) {
  const {request,env}=context;const waitUntil=typeof context.waitUntil==="function"?promise=>context.waitUntil(promise):null;
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api/, "");

  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        ...HEADERS,
        "access-control-allow-origin": url.origin,
        "access-control-allow-methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
        "access-control-allow-headers": "content-type,authorization"
      }
    });
  }

  try {
    const caQuizPath=path.match(/^\/(admin\/)?current-affairs-quiz(?:\/(\d{4}-\d{2}-\d{2})(?:\/(submit|history|merit))?)?\/?$/);
    if(caQuizPath)return await handleCurrentAffairs(request,env,caQuizPath,url,true);
    const caPath=path.match(/^\/(admin\/)?current-affairs(?:\/([a-f0-9-]{36})(\/image)?)?\/?$/);
    if(caPath)return await handleCurrentAffairs(request,env,caPath,url);
    if (!env.DB) {
      return json({
        error: "Database binding DB is missing."
      }, 500);
    }

    if (path === "/health" && request.method === "GET") {
      const row = await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM users"
      ).first();

      return json({
        success: true,
        database: "Connected",
        users: row.n
      });
    }

    if (path === "/me" && request.method === "GET") {
      const user = await authenticateUser(request, env);

      if (!user) {
        return json({
          success: false,
          error: "Unauthorized. Please login again."
        }, 401);
      }

      return json({
        success: true,
        user: {
          id: user.id,
          name: user.name,
          email: user.email,
          phone: workspaceDisplayPhone(user.phone),
          role: await workspaceEffectiveRole(env,user)
        }
      });
    }

    if(path==="/logout" && request.method==="POST") {
      const token=(request.headers.get("Authorization")||"").match(/^Bearer\s+([a-f0-9]{64})$/i)?.[1];
      if(token) await logoutWithActivity(env,token);
      return json({success:true});
    }
    if(path==="/teacher/courses" && request.method==="GET") {
      const user=await authenticateUser(request,env);
      if(!user)return json({success:false,error:"Please login."},401);
      if(await workspaceEffectiveRole(env,user)!=="teacher")return json({success:false,error:"Teacher account required."},403);
      await ensureWorkspaceSchema(env);
      const res=await env.DB.prepare(`SELECT c.id,c.name,c.description,c.status,w.category FROM courses c JOIN edb_workspace_courses w ON w.course_id=c.id
        WHERE w.teacher_id=? AND w.archived=0 ORDER BY c.created_at DESC`).bind(user.id).all();
      return json({success:true,courses:res.results||[]});
    }
    if (path === "/register" && request.method === "POST") return await handleRegister(request, env);
    if (path === "/verify-email" && request.method === "POST") return await handleVerify(request, env);
    if (path === "/resend-otp" && request.method === "POST") return await handleResend(request, env);
    if (path === "/login" && request.method === "POST") return await handleLogin(request, env);
    if (path === "/admin/login-activity" || path === "/admin/login-activity/") return await handleAdminLoginActivity(request,env);

    if (path === "/developer/settings" && ["GET","PUT"].includes(request.method)) return await handleDeveloperSettings(request, env);
    if (path === "/developer/notifications" && ["GET","POST"].includes(request.method)) return await handleDeveloperNotifications(request, env);
    const developerNotice = path.match(/^\/developer\/notifications\/([a-f0-9]+)$/i);
    if (developerNotice && ["PUT","DELETE"].includes(request.method)) return await handleDeveloperNotifications(request, env, developerNotice[1]);
    if (path === "/public/site-settings" && request.method === "GET") return await handlePublicSiteSettings(request, env);
    if (path === "/public/notifications" && request.method === "GET") return await handlePublicNotifications(request, env);

    const adminNotice = path.match(/^\/admin\/notifications(?:\/([A-Za-z0-9_-]{1,128}))?\/?$/);
    if (adminNotice) return await handleAdminNotifications(request,env,adminNotice[1]||null);

    const courseEnrollmentPath = path.match(/^\/admin\/courses\/([A-Za-z0-9_-]{1,128})\/enrollments\/?$/);
    if (courseEnrollmentPath) return await handleAdminCourseEnrollment(request,env,courseEnrollmentPath[1]);

    const studentPaymentCoursesPath=path.match(/^\/admin\/students\/([A-Za-z0-9_-]{1,128})\/payment-courses\/?$/);
    if(studentPaymentCoursesPath)return await handleAdminPaymentCourses(request,env,studentPaymentCoursesPath[1]);
    if(path==="/admin/payments/batch"||path==="/admin/payments/batch/")return await handleAdminPaymentBatch(request,env);

    // Admin Workspace v2 — preserve older list format on explicit legacy request.
    const workspacePath = path.match(/^\/admin\/(students|teachers|courses|payments|overview|stats|dashboard|analytics)(?:\/([A-Za-z0-9_-]{1,128}))?$/);
    if (workspacePath) {
      const resource=workspacePath[1],id=workspacePath[2]||null;
      const legacy=url.searchParams.get("legacy")==="1" ||
        ((resource==="students"||resource==="payments") && request.method==="GET" &&
          (url.searchParams.has("q")||["active","pending","approved","rejected","refunded"].includes(url.searchParams.get("status")||"")));
      if(resource==="students" && request.method==="GET" && id) return await handleAdminStudentDetail(request,env,id);
      if(legacy && request.method==="GET" && !id && resource==="students") return await handleAdminStudentList(request,env);
      if(legacy && request.method==="GET" && !id && resource==="payments") return await handleAdminPaymentList(request,env);
      return await handleWorkspaceAPI(request,env,resource,id);
    }

    if (path === "/courses" && request.method === "GET") return await handleGetCourses(request, env);
    if (path === "/public/courses" && request.method === "GET") {
      const result = await env.DB.prepare(`SELECT id,name,description,fee,thumbnail_url,status,created_at FROM courses WHERE status='published' ORDER BY created_at DESC`).all();
      return json({ success: true, courses: result.results || [] });
    }
    const courseQrUpload = path.match(/^\/admin\/courses\/([a-f0-9]+)\/qr$/i);
    if (courseQrUpload && request.method === "POST") return await handleUploadCourseQR(request, env, courseQrUpload[1]);
    if (path === "/courses" && request.method === "POST") return await handleCreateCourse(request, env);
    const courseUpdateMatch = path.match(/^\/courses\/([a-f0-9]+)$/i);
    if (courseUpdateMatch && request.method === "PUT") return await handleUpdateCourse(request, env, courseUpdateMatch[1]);
    if (courseUpdateMatch && request.method === "DELETE") return await handleDeleteCourse(request, env, courseUpdateMatch[1]);

    if (path === "/mock-tests" && request.method === "GET") return await handleGetMockTestsFromDrive(request, env);
    const mockStartMatch = path.match(/^\/mock-tests\/([A-Za-z0-9_-]+)\/start$/i);
    if (mockStartMatch && request.method === "POST") return await handleStartMockTestFromDrive(request, env, mockStartMatch[1]);
    const mockSubmitMatch = path.match(/^\/mock-tests\/attempts\/([A-Za-z0-9_-]+)\/submit$/i);
    if (mockSubmitMatch && request.method === "POST") return await handleSubmitMockTestToDrive(request, env, mockSubmitMatch[1]);

    if (path === "/admin/mock-tests/bootstrap" && request.method === "POST") return await handleMockAdminAction(request, env, "bootstrap");
    if (path === "/admin/mock-tests/folders" && request.method === "GET") {
      const parentId = url.searchParams.get("parentId") || "";
      return await handleMockAdminAction(request, env, "listFolders", { parentId });
    }
    if (path === "/admin/mock-tests/folders" && request.method === "POST") return await handleMockAdminAction(request, env, "createFolder");
    const mockFolder = path.match(/^\/admin\/mock-tests\/folders\/([A-Za-z0-9_-]+)$/i);
    if (mockFolder && request.method === "PUT") return await handleMockAdminAction(request, env, "renameFolder", { folderId: mockFolder[1] });
    if (mockFolder && request.method === "DELETE") return await handleMockAdminAction(request, env, "deleteFolder", { folderId: mockFolder[1], confirm: true });
    if (path === "/admin/mock-tests/tests" && request.method === "GET") return await handleMockAdminAction(request, env, "listTests", { folderId: url.searchParams.get("folderId") || "" });
    if (path === "/admin/mock-tests/tests" && request.method === "POST") return await handleMockAdminAction(request, env, "createTest");
    const mockTest = path.match(/^\/admin\/mock-tests\/tests\/([A-Za-z0-9_-]+)$/i);
    if (mockTest && request.method === "GET") return await handleMockAdminAction(request, env, "getTest", { testId: mockTest[1] });
    if (mockTest && request.method === "PUT") return await handleMockAdminAction(request, env, "updateTest", { testId: mockTest[1] });
    if (mockTest && request.method === "DELETE") return await handleMockAdminAction(request, env, "deleteTest", { testId: mockTest[1], confirm: true });
    const mockQuestions = path.match(/^\/admin\/mock-tests\/tests\/([A-Za-z0-9_-]+)\/questions$/i);
    if (mockQuestions && request.method === "POST") return await handleMockAdminAction(request, env, "saveQuestion", { testId: mockQuestions[1] });
    if (mockQuestions && request.method === "PUT") return await handleMockAdminAction(request, env, "bulkImportQuestions", { testId: mockQuestions[1] });
    const mockQuestion = path.match(/^\/admin\/mock-tests\/tests\/([A-Za-z0-9_-]+)\/questions\/([A-Za-z0-9_-]+)$/i);
    if (mockQuestion && request.method === "DELETE") return await handleMockAdminAction(request, env, "deleteQuestion", { testId: mockQuestion[1], questionId: mockQuestion[2] });
    const mockStatus = path.match(/^\/admin\/mock-tests\/tests\/([A-Za-z0-9_-]+)\/status$/i);
    if (mockStatus && request.method === "PUT") return await handleMockAdminAction(request, env, "setTestStatus", { testId: mockStatus[1] });
    const mockResults = path.match(/^\/admin\/mock-tests\/tests\/([A-Za-z0-9_-]+)\/results$/i);
    if (mockResults && request.method === "GET") return await handleMockAdminAction(request, env, "listResults", { testId: mockResults[1] });
    const studentMockResults = path.match(/^\/admin\/mock-tests\/students\/([A-Za-z0-9_-]+)\/results$/i);
    if (studentMockResults && request.method === "GET") return await handleMockAdminAction(request, env, "getStudentResults", { studentId: studentMockResults[1] });

    if(path==="/admin/course-drive/check")return await handleCourseDriveCheck(request,env);
    const adminLibrary=path.match(/^\/admin\/courses\/([a-f0-9]+)\/content-library$/i);
    if(adminLibrary)return await handleAdminCourseLibrary(request,env,adminLibrary[1]);
    const adminUpload=path.match(/^\/admin\/modules\/([a-f0-9]+)\/files$/i);
    if(adminUpload)return await handleAdminCourseFileUpload(request,env,adminUpload[1]);
    const driveMaterial=path.match(/^\/admin\/modules\/([a-f0-9]+)\/materials$/i);
    if(driveMaterial)return await handleAdminDriveMaterial(request,env,driveMaterial[1]);
    const adminMaterial=path.match(/^\/admin\/course-materials\/([a-f0-9]+)$/i);
    if(adminMaterial)return await handleAdminCourseMaterial(request,env,adminMaterial[1]);
    if(path==="/course-media/session")return await handleCourseMediaSession(request,env);
    const mediaFile=path.match(/^\/course-media\/file\/([a-f0-9]+)$/i);
    if(mediaFile)return await handleCourseMediaFile(request,env,mediaFile[1]);

    const adminCourseModules = path.match(/^\/admin\/courses\/([a-f0-9]+)\/modules$/i);
    if (adminCourseModules && request.method === "GET") return await handleAdminGetModules(request, env, adminCourseModules[1]);
    if (adminCourseModules && request.method === "POST") return await handleAdminCreateModule(request, env, adminCourseModules[1]);

    const adminModuleLessons = path.match(/^\/admin\/modules\/([a-f0-9]+)\/lessons$/i);
    if (adminModuleLessons && request.method === "GET") return await handleAdminGetLessons(request, env, adminModuleLessons[1]);
    if (adminModuleLessons && request.method === "POST") return await handleAdminCreateLesson(request, env, adminModuleLessons[1]);

    const adminModule = path.match(/^\/admin\/modules\/([a-f0-9]+)$/i);
    if (adminModule && request.method === "PUT") return await handleAdminUpdateModule(request, env, adminModule[1]);
    if (adminModule && request.method === "DELETE") return await handleAdminDeleteModule(request, env, adminModule[1]);

    const adminLesson = path.match(/^\/admin\/lessons\/([a-f0-9]+)$/i);
    if (adminLesson && request.method === "PUT") return await handleAdminUpdateLesson(request, env, adminLesson[1]);
    if (adminLesson && request.method === "DELETE") return await handleAdminDeleteLesson(request, env, adminLesson[1]);

    if (path === "/admin/students" && request.method === "GET") return await handleAdminStudentList(request, env);
    const adminStudentMatch = path.match(/^\/admin\/students\/([a-f0-9]+)$/i);
    if (adminStudentMatch && request.method === "GET") return await handleAdminStudentDetail(request, env, adminStudentMatch[1]);

    if (path === "/student/course-catalog" && request.method === "GET") return await handleGetCourseCatalog(request, env);
    const freeEnrol = path.match(/^\/student\/courses\/([a-f0-9]+)\/enrol$/i);
    if (freeEnrol && request.method === "POST") return await handleFreeCourseEnrolment(request, env, freeEnrol[1]);
    if (path === "/student/payments" && request.method === "POST") return await handleSubmitCoursePayment(request, env);
    if (path === "/student/payments" && request.method === "GET") return await handleStudentPaymentHistory(request, env);
    const invoicePath=path.match(/^\/student\/payments\/([A-Za-z0-9_-]{1,128})\/invoice$/);
    if(invoicePath)return await handleStudentInvoice(request,env,invoicePath[1]);
    const adminInvoicePath=path.match(/^\/admin\/payments\/([A-Za-z0-9_-]{1,128})\/invoice\/?$/);
    if(adminInvoicePath)return await handleAdminInvoice(request,env,adminInvoicePath[1]);

    if (path === "/admin/payments" && request.method === "GET") return await handleAdminPaymentList(request, env);
    const paymentReview = path.match(/^\/admin\/payments\/([a-f0-9]+)\/(approve|reject)$/i);
    if (paymentReview && request.method === "POST") return await handleAdminVerifyPayment(request, env, paymentReview[1], paymentReview[2].toLowerCase());

    if (path === "/student/progress" && request.method === "GET") return await handleStudentProgress(request, env);
    if (path === "/student/upcoming-content" && request.method === "GET") return await handleStudentUpcoming(request,env);
    const studentCourseProgress = path.match(/^\/student\/courses\/([a-f0-9]+)\/progress$/i);
    if (studentCourseProgress && request.method === "GET") return await handleStudentCourseProgress(request, env, studentCourseProgress[1]);
    const studentLessonProgress = path.match(/^\/student\/courses\/([a-f0-9]+)\/lessons\/([a-f0-9]+)\/progress$/i);
    if (studentLessonProgress && request.method === "PUT") return await handleStudentMarkLesson(request, env, studentLessonProgress[1],studentLessonProgress[2]);
    if (path === "/student/courses" && request.method === "GET") return await handleGetStudentCourses(request, env);
    if(path==="/community-notifications/drain"&&request.method==="POST"){
      const secret=String(env.COMMUNITY_PUSH_DRAIN_SECRET||""),given=(request.headers.get("Authorization")||"").match(/^Bearer ([a-f0-9]{64})$/i)?.[1]||"";
      let delta=0;for(let i=0;i<64;i++)delta|=(secret.charCodeAt(i)||0)^(given.charCodeAt(i)||0);
      if(!/^[a-f0-9]{64}$/i.test(secret)||given.length!==64||delta)return json({success:false,error:"Unauthorized."},401);
      if(messagingRouteMode(env)==="drive"){await drainMessagingDrivePush(env,"community");await drainMessagingDrivePush(env,"admin-message");}else{await drainCommunityPush(env);await drainAdminMessagePush(env);}return json({success:true});
    }
    if(path==="/admin/messaging-drive")return await handleMessagingMigration(request,env);
    if(path==="/admin-messages"||path==="/admin-messages/")return messagingRouteMode(env)==="drive"?await handleDrivePrivateMessages(request,env,waitUntil):await handleAdminMessages(request,env,waitUntil);
    if(path==="/community-notifications"||path==="/community-notifications/subscription")return messagingRouteMode(env)==="drive"?await handleDriveCommunityNotices(request,env,path.endsWith("/subscription")?"subscription":"",waitUntil):await handleCommunityNotices(request,env,path.endsWith("/subscription")?"subscription":"",waitUntil);
    const communityRead=path.match(/^\/courses\/([a-f0-9]+)\/community\/read$/i);
    if(communityRead)return messagingRouteMode(env)==="drive"?await handleDriveCommunityRead(request,env,communityRead[1]):await handleCommunityRead(request,env,communityRead[1]);
    const courseCommunity=path.match(/^\/courses\/([a-f0-9]+)\/community(?:\/messages\/([0-9]+))?$/i);
    if(courseCommunity)return messagingRouteMode(env)==="drive"?await handleDriveCourseCommunity(request,env,courseCommunity[1],courseCommunity[2]||null,waitUntil):await handleCourseCommunity(request,env,courseCommunity[1],courseCommunity[2]||null,waitUntil);
    const studentCourseContent = path.match(/^\/student\/courses\/([a-f0-9]+)\/content$/i);
    if (studentCourseContent && request.method === "GET") return await handleStudentCourseContent(request, env, studentCourseContent[1]);

    return json({ success: false, error: "API route not found." }, 404);
  } catch (error) {
    if(error?.workspaceStatus)return json({success:false,error:error.message},error.workspaceStatus);
    console.error("API error:", error?.message || error);
    return json({ success: false, error: "Internal server error. Check server logs." }, 500);
  }
}