
async function post(path, data) {
  const response = await fetch("/api" + path, {
    method: "POST",
    headers: {
      "content-type": "application/json"
    },
    body: JSON.stringify(data)
  });

  const result = await response.json().catch(() => ({
    error: "Unexpected server response."
  }));

  if (!response.ok) {
    throw new Error(result.error || "Request failed.");
  }

  return result;
}

function showMessage(element, message, success = false) {
  if (!element) return;

  element.textContent = message;
  element.style.color = success ? "#16834a" : "#c0392b";
}

// =====================================================
// EMAIL VERIFICATION
// =====================================================

function showVerificationForm(form, email) {
  const safeEmail = String(email).replace(/[&<>"']/g, "");

  form.innerHTML = `
    <h2>Verify Your Email</h2>

    <p>
      Enter the 6-digit code sent to
      <strong>${safeEmail}</strong>.
    </p>

    <label>
      Verification Code
      <input
        id="otpCode"
        type="text"
        inputmode="numeric"
        maxlength="6"
        pattern="[0-9]{6}"
        required
        placeholder="Enter 6-digit code"
      >
    </label>

    <button class="button full" id="verifyOTP" type="submit">
      Verify Email
    </button>

    <button class="button full" id="resendOTP" type="button">
      Resend OTP
    </button>

    <p class="form-message" id="otpMessage"></p>
  `;

  const message = form.querySelector("#otpMessage");

  form.onsubmit = async event => {
    event.preventDefault();

    const button = form.querySelector("#verifyOTP");
    const code = form.querySelector("#otpCode").value.trim();

    if (!/^[0-9]{6}$/.test(code)) {
      showMessage(message, "Enter a valid 6-digit verification code.");
      return;
    }

    button.disabled = true;
    showMessage(message, "Verifying...");

    try {
      const result = await post("/verify-email", {
        email,
        code
      });

      showMessage(
        message,
        result.message || "Email verified successfully.",
        true
      );

      setTimeout(() => {
        window.location.href = "/login.html";
      }, 1500);

    } catch (error) {
      showMessage(message, error.message);
      button.disabled = false;
    }
  };

  form.querySelector("#resendOTP").addEventListener(
    "click",
    async event => {
      const button = event.currentTarget;

      button.disabled = true;
      showMessage(message, "Sending new code...");

      try {
        const result = await post("/resend-otp", {
          email
        });

        showMessage(message, result.message, true);

      } catch (error) {
        showMessage(message, error.message);

      } finally {
        button.disabled = false;
      }
    }
  );
}

// =====================================================
// REGISTRATION
// =====================================================

const registerForm = document.getElementById("registerForm");

if (registerForm) {
  registerForm.onsubmit = async event => {
    event.preventDefault();

    const message = document.getElementById("registerMessage");
    const button = registerForm.querySelector(
      'button[type="submit"]'
    );

    button.disabled = true;

    showMessage(message, "Creating your account...");

    try {
      const data = Object.fromEntries(
        new FormData(registerForm)
      );

      const result = await post("/register", data);

      if (result.email) {
        showVerificationForm(registerForm, result.email);

        if (result.message) {
          showMessage(
            registerForm.querySelector("#otpMessage"),
            result.message,
            true
          );
        }

      } else {
        showMessage(
          message,
          result.message || "Registration submitted.",
          true
        );

        button.disabled = false;
      }

    } catch (error) {
      showMessage(message, error.message);
      button.disabled = false;
    }
  };
}

// =====================================================
// STUDENT / ADMIN LOGIN
// =====================================================

const loginForm = document.getElementById("loginForm");

if (loginForm) {
  loginForm.addEventListener("submit", async event => {
    event.preventDefault();

    const message = document.getElementById("loginMessage");

    const button = loginForm.querySelector(
      'button[type="submit"]'
    );

    button.disabled = true;

    showMessage(message, "Signing in...");

    try {
      const data = Object.fromEntries(
        new FormData(loginForm)
      );

      const result = await post("/login", data);

      if (!result.token || !result.user) {
        throw new Error("Invalid login response.");
      }

      // Save login token
      sessionStorage.setItem(
        "edb_token",
        result.token
      );

      showMessage(
        message,
        "Login successful. Redirecting...",
        true
      );

      // Role-based dashboard redirect
      const role = result.user.role;

      setTimeout(() => {
        if (
          role === "super_admin" ||
          role === "admin"
        ) {
          window.location.replace("/admin.html");

        } else if (role === "teacher") {
          window.location.replace("/teacher.html");
        } else {
          window.location.replace("/student.html");
        }
      }, 800);

    } catch (error) {
      showMessage(message, error.message);
      button.disabled = false;
    }
  });
}

// =====================================================
// STAFF LOGIN
// =====================================================

const staffForm = document.getElementById("staffLoginForm");

if (staffForm) {
  staffForm.addEventListener("submit", event => {
    event.preventDefault();

    showMessage(
      document.getElementById("staffMessage"),
      "Staff login is not enabled yet."
    );
  });
}

// =====================================================
// INITIALIZATION
// =====================================================

console.log("Exam Decode Bangla Auth JS Loaded");
