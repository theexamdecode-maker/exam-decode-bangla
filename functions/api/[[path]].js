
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
              ${code}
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
// LOGIN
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

  const token = randomHex(32);

  const tokenHash = await sha256(token);

  const expires = new Date(
    Date.now() + 30 * 24 * 60 * 60 * 1000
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

    // Health check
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

    // Current logged-in user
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

    // Registration
    if (path === "/register" && request.method === "POST") {
      return await handleRegister(request, env);
    }

    // Email verification
    if (path === "/verify-email" && request.method === "POST") {
      return await handleVerify(request, env);
    }

    // Resend OTP
    if (path === "/resend-otp" && request.method === "POST") {
      return await handleResend(request, env);
    }

    // Login
    if (path === "/login" && request.method === "POST") {
      return await handleLogin(request, env);
    }

    // Course list
    if (path === "/courses" && request.method === "GET") {
      return await handleGetCourses(request, env);
    }

    // Create course
    if (path === "/courses" && request.method === "POST") {
      return await handleCreateCourse(request, env);
    }

    // Update course
    const courseUpdateMatch = path.match(
      /^\/courses\/([a-f0-9]+)$/i
    );

    if (courseUpdateMatch && request.method === "PUT") {
      return await handleUpdateCourse(
        request,
        env,
        courseUpdateMatch[1]
      );
    }

if (courseUpdateMatch && request.method === "DELETE") {
  return await handleDeleteCourse(
    request,
    env,
    courseUpdateMatch[1]
  );
}

    return json({
      success: false,
      error: "API route not found."
    }, 404);

  } catch (error) {
    console.error(
      "API error:",
      error?.message || error
    );

    return json({
      success: false,
      error: String(error?.message || "Internal server error.")
    }, 500);
  }
}
