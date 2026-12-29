# Exam Decode Bangla — Website Starter

This is a fresh English-language public website and Cloudflare Pages project scaffold.

## Included
- Responsive public-facing homepage with Courses, Mock Tests, Notifications, Offers, About and Contact sections
- Student login and registration screens
- Staff portal entry screen
- Cloudflare Pages Functions API placeholder
- Fresh D1 schema for students, staff roles, permissions, courses, enrollments, payments, notices, offers, mock tests, materials and activity logs

## Important status
This is a **starter project**, not a production-ready LMS yet. The public website pages are usable as a visual starting point. The API intentionally returns HTTP 501 for authentication until secure password hashing, email OTP delivery/verification, sessions, role checks, payment proof storage and admin provisioning are implemented and tested. Do not advertise registration as live or accept payments through this starter yet. There is no default admin password.

## Deploy outline
1. Create a new Cloudflare Pages project and upload/connect this project.
2. Create a NEW D1 database, then execute `schema.sql` in its console.
3. In Pages Settings → Functions, bind the D1 database with binding name `DB`.
4. Add secrets only after the backend implementation is complete: `BREVO_API_KEY` and any other required secrets.
5. Test `/api/health`. It should return `success: true` once D1 is correctly bound.
6. Configure your domain `examdecodebangla.online` in Pages.

## Security design
- First Super Admin must be provisioned through a one-time secure setup process, not a public signup route.
- Only Super Admin can create another Super Admin.
- Admin and staff actions must be enforced server-side, not merely hidden in the UI.
- Student login must be blocked until email verification is complete.
- Store password hashes and session token hashes only; never store plain-text passwords or OTPs.
- Restrict file uploads and serve paid course materials only after checking enrollment.

## Current role plan
- `super_admin`: all permissions and staff provisioning
- `admin`: operational management
- `content_manager`: homepage, offers, news and notifications
- `academic_staff`: courses, mock tests, questions and materials
- `support_staff`: student support and permitted student lookups

## Local preview
Serve this folder with any static web server. The `/api/*` routes require Cloudflare Pages Functions and a D1 binding to work.

## Free installable PWA
The website includes a Progressive Web App layer. See [PWA-DEPLOYMENT.md](PWA-DEPLOYMENT.md) for installation, existing-project deployment and safe offline/update behavior.
