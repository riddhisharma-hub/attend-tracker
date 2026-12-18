# ClassPulse — Academic Attendance & GPA Tracker

A self-hosted, full-stack web application for tracking weighted college attendance, forecasting semester-end standing, and calculating 10-point SGPA/CGPA—built with a fully editable UI, SQLite persistence, and a hardened Node.js backend.

---

## Features

### Attendance Survival
- **"Safe-to-Skip" Calculator:** Displays exactly how many weighted sessions you can miss above your target cutoff (default: 75%) or how many consecutive sessions you must attend to recover.
- **Weighted Sessions:** Tracks Theory, Tutorials, and Practicals with custom hour weights so a 2-hour lab carries its proper weight.
- **Color-Coded Risk Alerts:** Automatic Green / Amber / Red status indicators per subject as attendance approaches the threshold.
- **Semester-End Projection:** Forecasts final standing based on remaining weeks in the term.

### Academic & Export
- **SGPA / CGPA Calculator:** Credit-weighted 10-point scale calculator with a **Target GPA Estimator** to calculate required semester grades.
- **Fully Editable UI:** Inline editing for subjects, weights, credits, targets, and layout preferences—backed by a single synced state.
- **Export & PDFs:** Export clean CSV/PDF attendance reports and store uploaded PDFs persistently.

### Security & Hardening
- **Hidden Admin Console:** Accessible only via a custom, unpredictable `ADMIN_PATH` (never `/admin`).
- **Reverse-Proxy IP Protection:** Parses `X-Forwarded-For` from the right using `TRUSTED_PROXY_HOPS` to prevent IP spoofing.
- **Container Hardening:** Runs as a non-root user on `node:24-alpine` with forced secure cookies and a `/api/health` endpoint.

---

## Tech Stack
- **Runtime:** Node.js 24 (`server.js`)
- **Database:** SQLite (`$DATA_DIR/classpulse.db`)
- **File Storage:** Local persistent volume (`$DATA_DIR/pdfs`)
- **Deployment:** Docker (`Dockerfile`), Render Blueprint (`render.yaml`), or any Docker-compatible PaaS/VPS.

---

## Local Setup

1. **Clone the repository**
   ```bash
   git clone <your-repo-url>
   cd academic-tracker
