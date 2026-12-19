
// Exam Decode Bangla - Cloudflare Pages Authentication API
// Required bindings: DB (D1), BREVO_API_KEY (Secret), OTP_SECRET (Secret)

const HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store"
};

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: HEADERS });

const randomHex = (length = 32) => {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return [...bytes].map(x => x.toString(16).padStart(2, "0")).join("");
};

const randomOTP = () => {
  const bytes = new Uint32Array(1);
  crypto.getRandomValues(bytes);
  return String(bytes[0] % 1000000).padStart(6, "0");
};

const toBase64 = bytes =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)));

async function sha256(value) {
  const result = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value)
  );
  return toBase64(result);
}

async function otpHash(code, secret) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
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

async function hashPassword(password, salt = randomHex(16)) {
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
      iterations: 310000,
      hash: "SHA-256"
    },
    key,
    256
  );

  return `pbkdf2$310000$${salt}$${toBase64(bits)}`;
}

async function verifyPassword(password, stored) {
  try {
    const [algorithm, iterations, salt, expected] = stored.split("$");
    if (algorithm !== "pbkdf2") return false;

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
        iterations: Number(iterations),
        hash: "SHA-256"
      },
      key,
      256
    );

    const actual = toBase64(bits);
    return actual === expected;
  } catch {
    return false;
  }
}

async function sendOTP(env, email, code) {
  if (!env.BREVO_API_KEY) throw new Error("Email service is not configured.");

  const response = await fetch("https://api.brevo.com/v3/smtp/email", {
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
          <div style="font-size:32px;font-weight:bold;letter-spacing:8px;color:#168bd2;padding:15px 0">${code}</div>
          <p>This code expires in 10 minutes.</p>
          <p>If you did not request this code, please ignore this email.</p>
          <p>Exam Decode Bangla</p>
        </div>`
    })
  });

  if (!response.ok) {
    throw new Error("Unable to send verification email.");
  }
}

async function createOTP(env, user) {
  const code = randomOTP();
  const now = new Date();
  const expires = new Date(now.getTime() + 10 * 60 * 1000);

  await env.DB.prepare(`
    INSERT INTO email_verification_codes
    (id,user_id,code_hash,expires_at,attempts,last_sent_at)
    VALUES (?,?,?,?,0,?)
  `).bind(
    randomHex(16),
    user.id,
    await otpHash(code, env.OTP_SECRET),
    expires.toISOString(),
    now.toISOString()
  ).run();

  await sendOTP(env, user.email, code);
}

async function handleRegister(request, env) {
  const data = await request.json();

  const name = String(data.name || "").trim();
  const email = String(data.email || "").trim().toLowerCase();
  const phone = String(data.phone || "").trim();
  const password = String(data.password || "");

  if (!name || name.length > 100) {
    return json({ error: "Please enter a valid full name." }, 400);
  }

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    return json({ error: "Please enter a valid email address." }, 400);
  }

  if (!/^\+?[0-9]{10,15}$/.test(phone)) {
    return json({ error: "Please enter a valid mobile number." }, 400);
  }

  if (password.length < 8 || password.length > 128) {
    return json({ error: "Password must be between 8 and 128 characters." }, 400);
  }

  if (!env.OTP_SECRET || env.OTP_SECRET.length < 32) {
    return json({ error: "OTP security is not configured." }, 500);
  }

  const existing = await env.DB.prepare(
    "SELECT id FROM users WHERE email = ? OR phone = ? LIMIT 1"
  ).bind(email, phone).first();

  if (existing) {
    return json({ error: "An account with this email or mobile number already exists." }, 409);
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
    (id,name,email,phone,password_hash,role,status,email_verified)
    VALUES (?,?,?,?,?,'student','pending',0)
  `).bind(
    user.id,
    user.name,
    user.email,
    user.phone,
    user.password_hash
  ).run();

  try {
    await createOTP(env, user);
  } catch {
    return json({
      success: true,
      email: user.email,
      message: "Account created. Email delivery failed. Please use Resend OTP."
    }, 201);
  }

  return json({
    success: true,
    email: user.email,
    message: "Registration successful. Please check your email for the verification code."
  }, 201);
}

async function handleVerify(request, env) {
  const data = await request.json();
  const email = String(data.email || "").trim().toLowerCase();
  const code = String(data.code || "").trim();

  if (!email || !/^\d{6}$/.test(code)) {
    return json({ error: "Enter your email and the 6-digit verification code." }, 400);
  }

  const user = await env.DB.prepare(
    "SELECT id,email_verified,status FROM users WHERE email = ?"
  ).bind(email).first();

  if (!user) return json({ error: "Invalid verification request." }, 400);
  if (user.email_verified === 1) {
    return json({ success: true, message: "Email is already verified. Please sign in." });
  }

  const record = await env.DB.prepare(`
    SELECT id,code_hash,expires_at,attempts
    FROM email_verification_codes
    WHERE user_id = ?
    ORDER BY created_at DESC
    LIMIT 1
  `).bind(user.id).first();

  if (!record) return json({ error: "No verification code found. Please request a new one." }, 400);

  if (record.attempts >= 5) {
    return json({ error: "Too many incorrect attempts. Please request a new code." }, 429);
  }

  if (Date.now() > Date.parse(record.expires_at)) {
    return json({ error: "Verification code has expired. Please request a new one." }, 400);
  }

  const submittedHash = await otpHash(code, env.OTP_SECRET);

  if (submittedHash !== record.code_hash) {
    await env.DB.prepare(
      "UPDATE email_verification_codes SET attempts = attempts + 1 WHERE id = ?"
    ).bind(record.id).run();

    return json({ error: "Incorrect verification code." }, 400);
  }

  await env.DB.batch([
    env.DB.prepare(
      "UPDATE users SET email_verified = 1, status = 'active' WHERE id = ?"
    ).bind(user.id),
    env.DB.prepare(
      "UPDATE email_verification_codes SET verified_at = ? WHERE id = ?"
    ).bind(new Date().toISOString(), record.id)
  ]);

  return json({
    success: true,
    message: "Email verified successfully. You can now sign in."
  });
}

async function handleResend(request, env) {
  const data = await request.json();
  const email = String(data.email || "").trim().toLowerCase();

  if (!email) return json({ error: "Email address is required." }, 400);

  const user = await env.DB.prepare(
    "SELECT id,email,status,email_verified FROM users WHERE email = ?"
  ).bind(email).first();

  if (!user) return json({ error: "Account not found." }, 404);
  if (user.email_verified === 1) {
    return json({ error: "This email is already verified. Please sign in." }, 400);
  }

  const latest = await env.DB.prepare(`
    SELECT last_sent_at FROM email_verification_codes
    WHERE user_id = ?
    ORDER BY created_at DESC LIMIT 1
  `).bind(user.id).first();

  if (latest && Date.now() - Date.parse(latest.last_sent_at) < 60000) {
    return json({ error: "Please wait 60 seconds before requesting another code." }, 429);
  }

  try {
    await createOTP(env, user);
    return json({ success: true, message: "A new verification code has been sent." });
  } catch {
    return json({ error: "Unable to send email. Please try again later." }, 502);
  }
}

async function handleLogin(request, env) {
  const data = await request.json();
  const identifier = String(data.identifier || "").trim();
  const password = String(data.password || "");

  if (!identifier || !password) {
    return json({ error: "Enter your email/mobile number and password." }, 400);
  }

  const user = await env.DB.prepare(`
    SELECT id,name,email,phone,password_hash,role,status,email_verified
    FROM users
    WHERE lower(email) = lower(?) OR phone = ?
    LIMIT 1
  `).bind(identifier, identifier).first();

  if (!user || !(await verifyPassword(password, user.password_hash))) {
    return json({ error: "Invalid login credentials." }, 401);
  }

  if (user.email_verified !== 1 || user.status !== "active") {
    return json({
      error: "Please verify your email address before signing in."
    }, 403);
  }

  const token = randomHex(32);
  const tokenHash = await sha256(token);
  const expires = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

  await env.DB.prepare(`
    INSERT INTO sessions (id,user_id,token_hash,expires_at)
    VALUES (?,?,?,?)
  `).bind(randomHex(16), user.id, tokenHash, expires).run();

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

export async function onRequest({ request, env }) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api/, "");

  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        ...HEADERS,
        "access-control-allow-origin": url.origin,
        "access-control-allow-methods": "GET,POST,OPTIONS",
        "access-control-allow-headers": "content-type,authorization"
      }
    });
  }

  try {
    if (path === "/health" && request.method === "GET") {
      const row = await env.DB.prepare(
        "SELECT COUNT(*) AS n FROM users"
      ).first();
      return json({ success: true, database: "Connected", users: row.n });
    }

    if (!env.DB) return json({ error: "Database binding DB is missing." }, 500);

    if (request.method !== "POST") {
      return json({ error: "Method not allowed." }, 405);
    }

    if (path === "/register") return await handleRegister(request, env);
    if (path === "/verify-email") return await handleVerify(request, env);
    if (path === "/resend-otp") return await handleResend(request, env);
    if (path === "/login") return await handleLogin(request, env);

    return json({ error: "API route not found." }, 404);
  } catch (error) {
    console.error("Authentication API error:", error);
    return json({ error: "Something went wrong. Please try again later." }, 500);
  }
}
