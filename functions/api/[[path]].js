// =====================================================
// EXAM DECODE BANGLA - AUTHENTICATION API
// Cloudflare Pages Functions + D1 + Brevo
//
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

async function createOTP(env, user) {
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

  await env.DB.prepare(`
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
    randomHex(16),
    user.id,
    codeHash,
    expires.toISOString(),
    now.toISOString()
  ).run();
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
    SELECT id
    FROM users
    WHERE email = ? OR phone = ?
    LIMIT 1
  `).bind(email, phone).first();

  if (existing) {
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

  await env.DB.batch([
    env.DB.prepare(`
      UPDATE users
      SET email_verified = 1,
          status = 'active'
      WHERE id = ?
    `).bind(user.id),

    env.DB.prepare(`
      UPDATE email_verification_codes
      SET verified_at = ?
      WHERE id = ?
    `).bind(
      new Date().toISOString(),
      record.id
    )
  ]);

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
    await createOTP(env, user);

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

  await env.DB.prepare(`
    INSERT INTO sessions
    (
      id,
      user_id,
      token_hash,
      expires_at
    )
    VALUES (?, ?, ?, ?)
  `).bind(
    randomHex(16),
    user.id,
    tokenHash,
    expires
  ).run();

  return json({
    success: true,
    token,

    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role
    },

    message: "Login successful."
  });
}

// =====================================================
// AUTHENTICATE STUDENT SESSION
// =====================================================

async function authenticateUser(request, env) {
  const authorization = request.headers.get("Authorization") || "";

  const token = authorization.replace(/^Bearer\s+/i, "").trim();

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

  const enrollment = await env.DB.prepare(
    "SELECT id FROM enrollments WHERE course_id = ? LIMIT 1"
  ).bind(courseId).first();

  if (enrollment) {
    return json({
      success: false,
      error: "This course has student enrollments and cannot be deleted."
    }, 409);
  }

  await env.DB.prepare(
    "DELETE FROM courses WHERE id = ?"
  ).bind(courseId).run();

  return json({
    success: true,
    message: "Course deleted successfully."
  });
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
  const existing = await env.DB.prepare("SELECT id FROM modules WHERE id = ?").bind(moduleId).first();
  if (!existing) return json({ success: false, error: "Module not found." }, 404);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM lessons WHERE module_id = ?").bind(moduleId),
    env.DB.prepare("DELETE FROM modules WHERE id = ?").bind(moduleId)
  ]);
  return json({ success: true, message: "Module and its lessons deleted." });
}

async function handleAdminGetLessons(request, env, moduleId) {
  const auth = await requireVideoAdmin(request, env);
  if (auth.error) return auth.error;
  const module = await env.DB.prepare("SELECT id, course_id, title FROM modules WHERE id = ?").bind(moduleId).first();
  if (!module) return json({ success: false, error: "Module not found." }, 404);
  const result = await env.DB.prepare(
    "SELECT id, module_id, title, youtube_video_id, duration, sort_order, status FROM lessons WHERE module_id = ? ORDER BY sort_order, rowid"
  ).bind(moduleId).all();
  return json({ success: true, module, lessons: result.results || [] });
}

async function handleAdminCreateLesson(request, env, moduleId) {
  const auth = await requireVideoAdmin(request, env);
  if (auth.error) return auth.error;
  const module = await env.DB.prepare("SELECT id FROM modules WHERE id = ?").bind(moduleId).first();
  if (!module) return json({ success: false, error: "Module not found." }, 404);
  const data = await request.json();
  const title = String(data.title || "").trim();
  const videoId = getYouTubeVideoId(data.youtube_url || data.youtube_video_id);
  const duration = String(data.duration || "").trim();
  const status = String(data.status || "draft").trim();
  const sortOrder = Number.isInteger(Number(data.sort_order)) ? Number(data.sort_order) : 0;
  if (!title || title.length > 200) return json({ success: false, error: "Enter a lesson title (1–200 characters)." }, 400);
  if (!videoId) return json({ success: false, error: "Enter a valid YouTube video URL or 11-character video ID." }, 400);
  if (!["draft", "published"].includes(status)) return json({ success: false, error: "Status must be draft or published." }, 400);
  const id = randomHex(16);
  await env.DB.prepare(
    "INSERT INTO lessons (id, module_id, title, youtube_video_id, duration, sort_order, status) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).bind(id, moduleId, title, videoId, duration || null, sortOrder, status).run();
  return json({ success: true, lesson: { id, module_id: moduleId, title, youtube_video_id: videoId, duration: duration || null, sort_order: sortOrder, status } }, 201);
}

async function handleAdminUpdateLesson(request, env, lessonId) {
  const auth = await requireVideoAdmin(request, env);
  if (auth.error) return auth.error;
  const existing = await env.DB.prepare("SELECT id FROM lessons WHERE id = ?").bind(lessonId).first();
  if (!existing) return json({ success: false, error: "Lesson not found." }, 404);
  const data = await request.json();
  const title = String(data.title || "").trim();
  const videoId = getYouTubeVideoId(data.youtube_url || data.youtube_video_id);
  const duration = String(data.duration || "").trim();
  const status = String(data.status || "draft").trim();
  const sortOrder = Number.isInteger(Number(data.sort_order)) ? Number(data.sort_order) : 0;
  if (!title || title.length > 200) return json({ success: false, error: "Enter a valid lesson title." }, 400);
  if (!videoId) return json({ success: false, error: "Enter a valid YouTube video URL or video ID." }, 400);
  if (!["draft", "published"].includes(status)) return json({ success: false, error: "Status must be draft or published." }, 400);
  await env.DB.prepare(
    "UPDATE lessons SET title = ?, youtube_video_id = ?, duration = ?, sort_order = ?, status = ? WHERE id = ?"
  ).bind(title, videoId, duration || null, sortOrder, status, lessonId).run();
  return json({ success: true, message: "Lesson updated." });
}

async function handleAdminDeleteLesson(request, env, lessonId) {
  const auth = await requireVideoAdmin(request, env);
  if (auth.error) return auth.error;
  const result = await env.DB.prepare("DELETE FROM lessons WHERE id = ?").bind(lessonId).run();
  if (!result.meta?.changes) return json({ success: false, error: "Lesson not found." }, 404);
  return json({ success: true, message: "Lesson deleted." });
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

async function handleStudentCourseContent(request, env, courseId) {
  const user = await authenticateUser(request, env);
  if (!user) return json({ success: false, error: "Please login to access course lessons." }, 401);
  const course = await env.DB.prepare(
    "SELECT c.id, c.name, c.description, c.thumbnail_url FROM courses c JOIN enrollments e ON e.course_id = c.id WHERE c.id = ? AND e.student_id = ? AND e.status = 'active' LIMIT 1"
  ).bind(courseId, user.id).first();
  if (!course) return json({ success: false, error: "You do not have active access to this course." }, 403);
  const result = await env.DB.prepare(`
    SELECT m.id AS module_id, m.title AS module_title, m.sort_order AS module_sort_order,
           l.id AS lesson_id, l.title AS lesson_title, l.youtube_video_id, l.duration,
           l.sort_order AS lesson_sort_order
    FROM modules m
    LEFT JOIN lessons l ON l.module_id = m.id AND l.status = 'published'
    WHERE m.course_id = ?
    ORDER BY m.sort_order, m.rowid, l.sort_order, l.rowid
  `).bind(courseId).all();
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
      embed_url: getLessonEmbedUrl(row.youtube_video_id),
      video_provider: String(row.youtube_video_id || "").startsWith("drive:") ? "google_drive" : "youtube"
    });
  }
  return json({ success: true, course, modules });
}

// =====================================================
// STUDENT COURSE CATALOG + ENROLMENT + MANUAL PAYMENTS
// =====================================================
async function handleGetCourseCatalog(request, env) {
  const user = await authenticateUser(request, env);
  if (!user) return json({ success:false, error:"Please login to view courses." },401);
  const result = await env.DB.prepare(`
    SELECT c.id,c.name,c.description,c.fee,c.thumbnail_url,c.qr_image_url,
      CASE WHEN EXISTS (
        SELECT 1 FROM enrollments e WHERE e.course_id=c.id AND e.student_id=? AND e.status='active'
      ) THEN 1 ELSE 0 END AS is_enrolled,
      (SELECT p.status FROM payment_requests p WHERE p.course_id=c.id AND p.student_id=? ORDER BY p.submitted_at DESC LIMIT 1) AS payment_status
    FROM courses c WHERE c.status='published' ORDER BY c.created_at DESC
  `).bind(user.id,user.id).all();
  return json({ success:true, courses:result.results||[] });
}

async function handleFreeCourseEnrolment(request, env, courseId) {
  const user=await authenticateUser(request,env);
  if(!user) return json({success:false,error:"Please login to enrol."},401);
  const course=await env.DB.prepare("SELECT id,name,fee,status FROM courses WHERE id=?").bind(courseId).first();
  if(!course || course.status!=='published') return json({success:false,error:"Course not found or not available."},404);
  if(Number(course.fee)!==0) return json({success:false,error:"This is a paid course. Please use Buy Now."},400);
  const existing=await env.DB.prepare("SELECT id FROM enrollments WHERE student_id=? AND course_id=? AND status='active' LIMIT 1").bind(user.id,courseId).first();
  if(existing) return json({success:true,message:"You are already enrolled.",already_enrolled:true});
  const now = new Date().toISOString();
  await env.DB.prepare("INSERT INTO enrollments (id,student_id,course_id,status,access_type,approved_at,approved_by) VALUES (?,?,?,'active','lifetime',?,?)")
    .bind(randomHex(16),user.id,courseId,now,user.id).run();
  return json({success:true,message:"Free course enrolment successful.",course_id:courseId},201);
}

async function handleSubmitCoursePayment(request, env) {
  const user=await authenticateUser(request,env);
  if(!user) return json({success:false,error:"Please login to submit payment."},401);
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
  const duplicate=await env.DB.prepare("SELECT id FROM payment_requests WHERE upper(utr_number)=? LIMIT 1").bind(utr).first();
  if(duplicate) return json({success:false,error:"This UTR / transaction reference has already been submitted."},409);
  const pending=await env.DB.prepare("SELECT id FROM payment_requests WHERE student_id=? AND course_id=? AND status='pending' LIMIT 1").bind(user.id,courseId).first();
  if(pending) return json({success:false,error:"A payment request for this course is already pending approval."},409);
  await env.DB.prepare(`INSERT INTO payment_requests (id,student_id,course_id,amount,utr_number,screenshot_key,status) VALUES (?,?,?,?,?,?,'pending')`)
    .bind(randomHex(16),user.id,courseId,amount,utr,'').run();
  return json({success:true,message:"Payment details submitted. Your request is pending verification."},201);
}

async function handleStudentPaymentHistory(request, env) {
  const user=await authenticateUser(request,env);
  if(!user) return json({success:false,error:"Please login."},401);
  const result=await env.DB.prepare(`SELECT p.id,p.amount,p.utr_number,p.status,p.submitted_at,p.verified_at,p.rejection_reason,c.name AS course_name FROM payment_requests p JOIN courses c ON c.id=p.course_id WHERE p.student_id=? ORDER BY p.submitted_at DESC`).bind(user.id).all();
  return json({success:true,payments:result.results||[]});
}

async function handleAdminPaymentList(request,env){
  const auth=await requireStudentAdmin(request,env); if(auth.error)return auth.error;
  const status=(new URL(request.url).searchParams.get('status')||'').trim();
  const result=await env.DB.prepare(`SELECT p.id,p.student_id,p.course_id,p.amount,p.utr_number,p.status,p.submitted_at,p.verified_at,p.rejection_reason,u.name AS student_name,u.phone AS mobile,u.email,c.name AS course_name FROM payment_requests p JOIN users u ON u.id=p.student_id JOIN courses c ON c.id=p.course_id WHERE (?='' OR p.status=?) ORDER BY p.submitted_at DESC LIMIT 300`).bind(status,status).all();
  return json({success:true,payments:result.results||[]});
}

async function handleAdminVerifyPayment(request,env,paymentId,decision){
  const auth=await requireStudentAdmin(request,env); if(auth.error)return auth.error;
  if(!['approve','reject'].includes(decision)) return json({success:false,error:'Invalid payment action.'},400);
  let data={};try{data=await request.json();}catch{}
  const reason=String(data.reason||'').trim().slice(0,500);
  if(decision==='reject'&&!reason) return json({success:false,error:'Please provide a rejection reason.'},400);
  const payment=await env.DB.prepare(`SELECT p.*,c.name AS course_name,c.fee,c.status AS course_status FROM payment_requests p JOIN courses c ON c.id=p.course_id WHERE p.id=?`).bind(paymentId).first();
  if(!payment) return json({success:false,error:'Payment request not found.'},404);
  if(payment.status!=='pending') return json({success:false,error:'This payment request has already been reviewed.'},409);
  const now=new Date().toISOString();
  if(decision==='approve'){
    if(Number(payment.amount)!==Number(payment.fee)) return json({success:false,error:'Payment amount no longer matches the course fee. Please reject and review manually.'},409);
    const existing=await env.DB.prepare("SELECT id FROM enrollments WHERE student_id=? AND course_id=? AND status='active' LIMIT 1").bind(payment.student_id,payment.course_id).first();
    const statements=[env.DB.prepare("UPDATE payment_requests SET status='approved',verified_at=?,verified_by=? WHERE id=? AND status='pending'").bind(now,auth.user.id,paymentId)];
    if(!existing) statements.push(env.DB.prepare("INSERT INTO enrollments (id,student_id,course_id,status,access_type,approved_at,approved_by) VALUES (?,?,?,'active','lifetime',?,?)").bind(randomHex(16),payment.student_id,payment.course_id,now,auth.user.id));
    await env.DB.batch(statements);
    return json({success:true,message:'Payment approved and course access granted.'});
  }
  await env.DB.prepare("UPDATE payment_requests SET status='rejected',verified_at=?,verified_by=?,rejection_reason=? WHERE id=? AND status='pending'").bind(now,auth.user.id,reason,paymentId).run();
  return json({success:true,message:'Payment rejected.',reason});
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
  const result = await env.DB.prepare(`
    SELECT u.id, u.name, u.email, u.phone, u.status, u.created_at,
      (SELECT COUNT(*) FROM enrollments e WHERE e.student_id=u.id AND e.status='active') AS active_courses,
      (SELECT COUNT(*) FROM test_attempts a WHERE a.student_id=u.id AND a.status='submitted') AS completed_tests,
      (SELECT MAX(s.created_at) FROM sessions s WHERE s.user_id=u.id) AS last_login
    FROM users u
    WHERE u.role='student'
      AND (? = '' OR u.name LIKE ? OR u.email LIKE ? OR u.phone LIKE ?)
      AND (? = '' OR u.status = ?)
    ORDER BY u.created_at DESC
    LIMIT 200
  `).bind(search, like, like, like, status, status).all();
  return json({ success: true, students: result.results || [] });
}

async function handleAdminStudentDetail(request, env, studentId) {
  const auth = await requireStudentAdmin(request, env);
  if (auth.error) return auth.error;
  const student = await env.DB.prepare(`SELECT id,name,email,phone,status,created_at,email_verified FROM users WHERE id=? AND role='student'`).bind(studentId).first();
  if (!student) return json({ success:false, error:"Student not found." },404);
  const [enrollments, results, sessions, attempts] = await Promise.all([
    env.DB.prepare(`SELECT c.id AS course_id,c.name,e.status,e.access_type,e.approved_at FROM enrollments e JOIN courses c ON c.id=e.course_id WHERE e.student_id=? ORDER BY e.approved_at DESC`).bind(studentId).all(),
    env.DB.prepare(`SELECT r.id,r.marks_obtained,r.total_marks,r.correct_count,r.wrong_count,r.rank,r.published_at,mt.title, a.started_at,a.submitted_at FROM results r JOIN mock_tests mt ON mt.id=r.test_id JOIN test_attempts a ON a.id=r.attempt_id WHERE r.student_id=? ORDER BY r.published_at DESC LIMIT 100`).bind(studentId).all(),
    env.DB.prepare(`SELECT created_at,expires_at FROM sessions WHERE user_id=? ORDER BY created_at DESC LIMIT 30`).bind(studentId).all(),
    env.DB.prepare(`SELECT a.id,a.status,a.started_at,a.submitted_at,mt.title FROM test_attempts a JOIN mock_tests mt ON mt.id=a.test_id WHERE a.student_id=? ORDER BY a.started_at DESC LIMIT 100`).bind(studentId).all()
  ]);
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
// MAIN REQUEST HANDLER
// =====================================================
export async function onRequest({ request, env }) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api/, "");

  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        ...HEADERS,
        "access-control-allow-origin": url.origin,
        "access-control-allow-methods": "GET,POST,PUT,DELETE,OPTIONS",
        "access-control-allow-headers": "content-type,authorization"
      }
    });
  }

  try {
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
          phone: user.phone,
          role: user.role
        }
      });
    }

    if (path === "/register" && request.method === "POST") return await handleRegister(request, env);
    if (path === "/verify-email" && request.method === "POST") return await handleVerify(request, env);
    if (path === "/resend-otp" && request.method === "POST") return await handleResend(request, env);
    if (path === "/login" && request.method === "POST") return await handleLogin(request, env);

    if (path === "/developer/settings" && ["GET","PUT"].includes(request.method)) return await handleDeveloperSettings(request, env);
    if (path === "/developer/notifications" && ["GET","POST"].includes(request.method)) return await handleDeveloperNotifications(request, env);
    const developerNotice = path.match(/^\/developer\/notifications\/([a-f0-9]+)$/i);
    if (developerNotice && ["PUT","DELETE"].includes(request.method)) return await handleDeveloperNotifications(request, env, developerNotice[1]);
    if (path === "/public/site-settings" && request.method === "GET") return await handlePublicSiteSettings(request, env);
    if (path === "/public/notifications" && request.method === "GET") return await handlePublicNotifications(request, env);

    if (path === "/courses" && request.method === "GET") return await handleGetCourses(request, env);
    if (path === "/public/courses" && request.method === "GET") {
      const result = await env.DB.prepare(`SELECT id,name,description,fee,thumbnail_url,status,created_at FROM courses ORDER BY created_at DESC`).all();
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
    if (path === "/admin/payments" && request.method === "GET") return await handleAdminPaymentList(request, env);
    const paymentReview = path.match(/^\/admin\/payments\/([a-f0-9]+)\/(approve|reject)$/i);
    if (paymentReview && request.method === "POST") return await handleAdminVerifyPayment(request, env, paymentReview[1], paymentReview[2].toLowerCase());

    if (path === "/student/courses" && request.method === "GET") return await handleGetStudentCourses(request, env);
    const studentCourseContent = path.match(/^\/student\/courses\/([a-f0-9]+)\/content$/i);
    if (studentCourseContent && request.method === "GET") return await handleStudentCourseContent(request, env, studentCourseContent[1]);

    return json({ success: false, error: "API route not found." }, 404);
  } catch (error) {
    console.error("API error:", error?.message || error);
    return json({ success: false, error: String(error?.message || "Internal server error.") }, 500);
  }
}
