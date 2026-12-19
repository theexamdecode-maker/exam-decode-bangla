PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS users (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
 phone TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,
 role TEXT NOT NULL DEFAULT 'student' CHECK(role IN ('student','super_admin','admin','content_manager','academic_staff','support_staff')),
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','active','suspended')),
 email_verified INTEGER NOT NULL DEFAULT 0,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS email_verification_codes (
 id TEXT PRIMARY KEY, user_id TEXT NOT NULL, code_hash TEXT NOT NULL,
 expires_at TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
 last_sent_at TEXT NOT NULL, verified_at TEXT,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_email_verification_user ON email_verification_codes(user_id);
CREATE INDEX IF NOT EXISTS idx_email_verification_expiry ON email_verification_codes(expires_at);
CREATE TABLE IF NOT EXISTS sessions (
 id TEXT PRIMARY KEY, user_id TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE,
 expires_at TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS staff_permissions (
 id TEXT PRIMARY KEY, role TEXT NOT NULL, permission TEXT NOT NULL,
 UNIQUE(role,permission)
);
CREATE TABLE IF NOT EXISTS courses (
 id TEXT PRIMARY KEY, title TEXT NOT NULL, slug TEXT NOT NULL UNIQUE,
 description TEXT, price_paise INTEGER NOT NULL DEFAULT 0,
 offer_price_paise INTEGER, status TEXT NOT NULL DEFAULT 'draft',
 thumbnail_url TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS course_enrollments (
 id TEXT PRIMARY KEY, user_id TEXT NOT NULL, course_id TEXT NOT NULL,
 payment_status TEXT NOT NULL DEFAULT 'pending',
 access_type TEXT NOT NULL DEFAULT 'lifetime',
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(user_id) REFERENCES users(id),
 FOREIGN KEY(course_id) REFERENCES courses(id)
);
CREATE TABLE IF NOT EXISTS payments (
 id TEXT PRIMARY KEY, user_id TEXT NOT NULL, course_id TEXT NOT NULL,
 amount_paise INTEGER NOT NULL, upi_reference TEXT, proof_url TEXT,
 status TEXT NOT NULL DEFAULT 'pending', reviewed_by TEXT, reviewed_at TEXT,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(user_id) REFERENCES users(id), FOREIGN KEY(course_id) REFERENCES courses(id)
);
CREATE TABLE IF NOT EXISTS notifications (
 id TEXT PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL,
 category TEXT NOT NULL DEFAULT 'exam', published INTEGER NOT NULL DEFAULT 0,
 published_at TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS offers (
 id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT,
 code TEXT, starts_at TEXT, ends_at TEXT, published INTEGER NOT NULL DEFAULT 0,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS posts (
 id TEXT PRIMARY KEY, title TEXT NOT NULL, slug TEXT NOT NULL UNIQUE,
 body TEXT NOT NULL, category TEXT NOT NULL DEFAULT 'news',
 published INTEGER NOT NULL DEFAULT 0, published_at TEXT,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS mock_tests (
 id TEXT PRIMARY KEY, title TEXT NOT NULL, course_id TEXT,
 duration_minutes INTEGER NOT NULL, total_marks INTEGER NOT NULL,
 status TEXT NOT NULL DEFAULT 'draft', starts_at TEXT, ends_at TEXT,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(course_id) REFERENCES courses(id)
);
CREATE TABLE IF NOT EXISTS questions (
 id TEXT PRIMARY KEY, test_id TEXT NOT NULL, question_text TEXT NOT NULL,
 options_json TEXT NOT NULL, correct_option INTEGER, explanation TEXT,
 marks REAL NOT NULL DEFAULT 1, sort_order INTEGER NOT NULL DEFAULT 0,
 FOREIGN KEY(test_id) REFERENCES mock_tests(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS test_attempts (
 id TEXT PRIMARY KEY, test_id TEXT NOT NULL, user_id TEXT NOT NULL,
 answers_json TEXT NOT NULL, score REAL, submitted_at TEXT,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(test_id) REFERENCES mock_tests(id), FOREIGN KEY(user_id) REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS materials (
 id TEXT PRIMARY KEY, title TEXT NOT NULL, course_id TEXT,
 file_key TEXT NOT NULL, downloadable INTEGER NOT NULL DEFAULT 1,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(course_id) REFERENCES courses(id)
);
CREATE TABLE IF NOT EXISTS site_settings (
 key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS activity_logs (
 id TEXT PRIMARY KEY, actor_user_id TEXT, action TEXT NOT NULL,
 target_type TEXT, target_id TEXT, details_json TEXT,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(actor_user_id) REFERENCES users(id)
);
