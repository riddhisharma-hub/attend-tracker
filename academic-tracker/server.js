"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || "0.0.0.0";
const TRUST_PROXY = process.env.TRUST_PROXY === "1" || process.env.TRUST_PROXY === "true";
const TRUSTED_PROXY_HOPS = Math.max(1, Number(process.env.TRUSTED_PROXY_HOPS || 1));
const FORCE_SECURE_COOKIES = process.env.FORCE_SECURE_COOKIES === "1" || process.env.FORCE_SECURE_COOKIES === "true";

const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(__dirname, "data");
const PDF_DIR = path.join(DATA_DIR, "pdfs");
const PUBLIC_DIR = path.join(__dirname, "public");
const DB_PATH = path.join(DATA_DIR, "classpulse.db");

fs.mkdirSync(PDF_DIR, { recursive: true });
fs.mkdirSync(PUBLIC_DIR, { recursive: true });

const db = new DatabaseSync(DB_PATH);
db.exec("PRAGMA journal_mode = WAL;");
db.exec("PRAGMA foreign_keys = ON;");

/* ==================== Database Schema & Hard Constraints ==================== */
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    roll_no TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name TEXT NOT NULL,
    department TEXT NOT NULL,
    semester TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('admin', 'cr', 'student')),
    avatar_color TEXT NOT NULL,
    default_target_pct INTEGER NOT NULL DEFAULT 75,
    password_hash TEXT NOT NULL,
    signup_ip TEXT,
    semester_data_json TEXT NOT NULL,
    ui_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  -- Enforce strictly ONE Class Representative across the entire system
  CREATE UNIQUE INDEX IF NOT EXISTS idx_single_cr
    ON users(role) WHERE role = 'cr';

  -- Enforce strictly ONE student account per signup IP address
  CREATE UNIQUE INDEX IF NOT EXISTS idx_one_account_per_ip
    ON users(signup_ip) WHERE role != 'admin' AND signup_ip IS NOT NULL;

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    csrf_token TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS server_config (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS cr_board_meta (
    id INTEGER PRIMARY KEY CHECK(id = 1),
    title TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS cr_notes (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    subject_tag TEXT NOT NULL,
    body TEXT NOT NULL,
    pinned INTEGER NOT NULL DEFAULT 0,
    author_id TEXT NOT NULL,
    author_name TEXT NOT NULL,
    pdf_id TEXT,
    pdf_name TEXT,
    pdf_size INTEGER NOT NULL DEFAULT 0,
    link_url TEXT,
    created_at TEXT NOT NULL
  );
`);

/* ==================== Password & Token Helpers ==================== */
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  const parts = String(storedHash || "").split(":");
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(keyHex, "hex");
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function sha256(val) {
  return crypto.createHash("sha256").update(val).digest("hex");
}

function uid(prefix) {
  return `${prefix}-${crypto.randomUUID()}`;
}

function clamp(num, min, max) {
  if (Number.isNaN(num)) return min;
  return Math.min(max, Math.max(min, num));
}

/* ==================== Default User Templates ==================== */
const SUBJECT_COLORS = ["#ff4d6d", "#22d3ee", "#a3e635", "#f59e0b", "#a855f7", "#10b981"];
const VALID_SECTIONS = ["overview", "subjects", "crBoard"];
const VALID_BG_STYLES = ["pop-grid", "retro-dots", "acid-waves", "checker-zine"];
const VALID_CARD_STYLES = ["sticker", "elevated", "glass"];

function defaultUiLayout() {
  return {
    editMode: false,
    theme: "dark",
    bgStyle: "pop-grid",
    accentColor: "#ff4d6d",
    borderRadius: 16,
    cardStyle: "sticker",
    layoutView: "grid",
    density: "comfortable",
    sectionOrder: ["overview", "subjects", "crBoard"],
    modules: {
      semesterOverview: true,
      crBoard: true,
      riskBadges: true,
      safeToSkip: true
    }
  };
}

function defaultSemesterData(semesterName = "Semester 5 • Sec A", targetPct = 75) {
  return {
    dashboardTitle: "My Semester Desk",
    semesterName,
    subjects: [
      {
        id: uid("sub"),
        name: "Algorithms & Data Structures",
        code: "CS301",
        instructor: "Prof. K. Nair",
        color: SUBJECT_COLORS[0],
        targetPct,
        sessions: [
          { id: uid("ses"), type: "Lecture", weight: 1, attended: 22, total: 26 },
          { id: uid("ses"), type: "Tutorial", weight: 0.5, attended: 8, total: 10 }
        ]
      },
      {
        id: uid("sub"),
        name: "Operating Systems",
        code: "CS304",
        instructor: "Dr. R. Menon",
        color: SUBJECT_COLORS[1],
        targetPct,
        sessions: [
          { id: uid("ses"), type: "Lecture", weight: 1, attended: 17, total: 25 },
          { id: uid("ses"), type: "Lab", weight: 1.5, attended: 9, total: 10 }
        ]
      },
      {
        id: uid("sub"),
        name: "Database Systems",
        code: "CS310",
        instructor: "Prof. S. Kulkarni",
        color: SUBJECT_COLORS[2],
        targetPct: Math.min(100, targetPct + 5),
        sessions: [
          { id: uid("ses"), type: "Lecture", weight: 1, attended: 20, total: 24 },
          { id: uid("ses"), type: "Lab", weight: 1, attended: 7, total: 9 }
        ]
      }
    ]
  };
}

function normalizeUi(rawUi) {
  const def = defaultUiLayout();
  const ui = rawUi && typeof rawUi === "object" ? rawUi : {};
  const sectionOrder = Array.isArray(ui.sectionOrder)
    ? ui.sectionOrder.filter((s) => VALID_SECTIONS.includes(s))
    : [];
  for (const s of VALID_SECTIONS) {
    if (!sectionOrder.includes(s)) sectionOrder.push(s);
  }
  const accentColor = typeof ui.accentColor === "string" && /^#[0-9a-fA-F]{6}$/.test(ui.accentColor)
    ? ui.accentColor
    : def.accentColor;

  return {
    editMode: Boolean(ui.editMode),
    theme: ui.theme === "light" ? "light" : "dark",
    bgStyle: VALID_BG_STYLES.includes(ui.bgStyle) ? ui.bgStyle : def.bgStyle,
    accentColor,
    borderRadius: clamp(Math.round(Number(ui.borderRadius ?? def.borderRadius)), 2, 24),
    cardStyle: VALID_CARD_STYLES.includes(ui.cardStyle) ? ui.cardStyle : def.cardStyle,
    layoutView: ui.layoutView === "list" ? "list" : "grid",
    density: ui.density === "compact" ? "compact" : "comfortable",
    sectionOrder,
    modules: {
      semesterOverview: ui.modules?.semesterOverview !== false,
      crBoard: ui.modules?.crBoard !== false,
      riskBadges: ui.modules?.riskBadges !== false,
      safeToSkip: ui.modules?.safeToSkip !== false
    }
  };
}

function normalizeSemester(rawSem) {
  const def = defaultSemesterData();
  const sem = rawSem && typeof rawSem === "object" ? rawSem : {};
  const subjects = Array.isArray(sem.subjects)
    ? sem.subjects.slice(0, 60).map((sub, idx) => {
        const sessions = Array.isArray(sub.sessions)
          ? sub.sessions.slice(0, 20).map((ses) => {
              const total = clamp(Math.round(Number(ses.total ?? 0)), 0, 5000);
              const attended = clamp(Math.round(Number(ses.attended ?? 0)), 0, total);
              return {
                id: typeof ses.id === "string" && ses.id ? ses.id.slice(0, 80) : uid("ses"),
                type: typeof ses.type === "string" && ses.type.trim() ? ses.type.trim().slice(0, 40) : "Session",
                weight: clamp(Number(ses.weight ?? 1), 0, 10),
                attended,
                total
              };
            })
          : [];
        return {
          id: typeof sub.id === "string" && sub.id ? sub.id.slice(0, 80) : uid("sub"),
          name: typeof sub.name === "string" && sub.name.trim() ? sub.name.trim().slice(0, 80) : "Untitled Subject",
          code: typeof sub.code === "string" ? sub.code.trim().slice(0, 24) : `SUB${idx + 1}`,
          instructor: typeof sub.instructor === "string" ? sub.instructor.trim().slice(0, 60) : "TBA",
          color: typeof sub.color === "string" && /^#[0-9a-fA-F]{6}$/.test(sub.color)
            ? sub.color
            : SUBJECT_COLORS[idx % SUBJECT_COLORS.length],
          targetPct: clamp(Number(sub.targetPct ?? 75), 0, 100),
          sessions
        };
      })
    : def.subjects;

  return {
    dashboardTitle: typeof sem.dashboardTitle === "string" && sem.dashboardTitle.trim()
      ? sem.dashboardTitle.trim().slice(0, 80)
      : def.dashboardTitle,
    semesterName: typeof sem.semesterName === "string" && sem.semesterName.trim()
      ? sem.semesterName.trim().slice(0, 80)
      : def.semesterName,
    subjects
  };
}

function normalizeAdminPath(raw) {
  let p = String(raw || "").trim();
  if (!p) return "";
  if (!p.startsWith("/")) p = `/${p}`;
  p = p.replace(/\/+$/, "");
  if (p === "/admin" || p === "/" || p.startsWith("/api")) return "";
  return p;
}

let ADMIN_PATH = "";

/* ==================== Bootstrap Admin, Secret Path & Initial CR Board ==================== */
function bootstrapServerData() {
  db.prepare(`INSERT OR IGNORE INTO cr_board_meta (id, title) VALUES (1, 'Class Rep Board — Notes & PDFs')`).run();

  const envPath = normalizeAdminPath(process.env.ADMIN_PATH);
  const storedPathRow = db.prepare(`SELECT value FROM server_config WHERE key = 'admin_path'`).get();
  if (envPath) {
    ADMIN_PATH = envPath;
    db.prepare(`INSERT OR REPLACE INTO server_config (key, value) VALUES ('admin_path', ?)`).run(ADMIN_PATH);
  } else if (storedPathRow?.value) {
    ADMIN_PATH = storedPathRow.value;
  } else {
    ADMIN_PATH = `/gate-${crypto.randomBytes(6).toString("hex")}`;
    db.prepare(`INSERT INTO server_config (key, value) VALUES ('admin_path', ?)`).run(ADMIN_PATH);
  }

  const existingAdmin = db.prepare(`SELECT id FROM users WHERE role = 'admin' LIMIT 1`).get();
  if (!existingAdmin) {
    const adminRoll = (process.env.ADMIN_ROLL_NO || "ADMIN").trim();
    const envPass = process.env.ADMIN_PASSWORD && process.env.ADMIN_PASSWORD.trim();
    const adminPass = envPass || crypto.randomBytes(12).toString("base64url");
    const adminId = uid("admin");
    db.prepare(`
      INSERT INTO users (id, roll_no, name, department, semester, role, avatar_color, default_target_pct, password_hash, signup_ip, semester_data_json, ui_json, created_at)
      VALUES (?, ?, 'Workspace Admin', 'Administration', 'Admin Console', 'admin', '#6366f1', 75, ?, NULL, ?, ?, ?)
    `).run(
      adminId,
      adminRoll,
      hashPassword(adminPass),
      JSON.stringify(defaultSemesterData("Admin Console", 75)),
      JSON.stringify(defaultUiLayout()),
      new Date().toISOString()
    );

    if (!envPass) {
      console.log("============================================================");
      console.log("[ClassPulse] Initial Admin account created:");
      console.log(`  Portal Path  : ${ADMIN_PATH}`);
      console.log(`  Admin ID     : ${adminRoll}`);
      console.log(`  Password     : ${adminPass}`);
      console.log("  Set ADMIN_PATH & ADMIN_PASSWORD env vars before hosting.");
      console.log("============================================================");
    }
  }
}

bootstrapServerData();

/* ==================== IP Normalization & Rate Limiting ==================== */
function normalizeIp(rawIp) {
  if (!rawIp) return null;
  let ip = String(rawIp).trim();
  if (ip.startsWith("::ffff:")) ip = ip.slice(7);
  if (ip === "::1") ip = "127.0.0.1";
  // Strip zone id if present
  const zoneIdx = ip.indexOf("%");
  if (zoneIdx !== -1) ip = ip.slice(0, zoneIdx);
  return ip || null;
}

function getClientIp(req) {
  if (TRUST_PROXY) {
    const cfIp = req.headers["cf-connecting-ip"];
    if (typeof cfIp === "string" && cfIp.trim()) {
      return normalizeIp(cfIp);
    }
    const xff = req.headers["x-forwarded-for"];
    if (typeof xff === "string" && xff.trim()) {
      // Read from the right based on trusted proxy hops to prevent client header spoofing
      const parts = xff.split(",").map((p) => p.trim()).filter(Boolean);
      if (parts.length > 0) {
        const idx = Math.max(0, parts.length - TRUSTED_PROXY_HOPS);
        return normalizeIp(parts[idx]);
      }
    }
  }
  return normalizeIp(req.socket.remoteAddress);
}

const rateBuckets = new Map();
function checkRateLimit(key, limit = 20, windowMs = 15 * 60 * 1000) {
  const now = Date.now();
  const bucket = rateBuckets.get(key);
  if (!bucket || now > bucket.resetAt) {
    rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  bucket.count += 1;
  return bucket.count <= limit;
}

/* ==================== HTTP Utilities ==================== */
const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png"
};

function setSecurityHeaders(res, req) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "geolocation=(), microphone=(), camera=()");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-src 'self' blob:; object-src 'self' blob:;"
  );
  if (FORCE_SECURE_COOKIES || req.headers["x-forwarded-proto"] === "https") {
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
}

function sendJson(res, req, status, payload) {
  setSecurityHeaders(res, req);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  res.end(JSON.stringify(payload));
}

function parseCookies(req) {
  const header = req.headers.cookie || "";
  const out = {};
  for (const pair of header.split(";")) {
    const idx = pair.indexOf("=");
    if (idx === -1) continue;
    const k = pair.slice(0, idx).trim();
    const v = pair.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

function setSessionCookie(res, req, token, maxAgeSec, cookieName = "cp_session", cookiePath = "/") {
  const isHttps = FORCE_SECURE_COOKIES || req.headers["x-forwarded-proto"] === "https";
  const parts = [
    `${cookieName}=${encodeURIComponent(token)}`,
    `Path=${cookiePath}`,
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAgeSec}`
  ];
  if (isHttps) parts.push("Secure");
  res.setHeader("Set-Cookie", parts.join("; "));
}

function clearSessionCookie(res, req, cookieName = "cp_session", cookiePath = "/") {
  const isHttps = FORCE_SECURE_COOKIES || req.headers["x-forwarded-proto"] === "https";
  const parts = [
    `${cookieName}=`,
    `Path=${cookiePath}`,
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0"
  ];
  if (isHttps) parts.push("Secure");
  res.setHeader("Set-Cookie", parts.join("; "));
}

function readBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(Object.assign(new Error("Payload too large"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function readJsonBody(req, maxBytes = 1024 * 1024) {
  const buf = await readBody(req, maxBytes);
  try {
    return JSON.parse(buf.toString("utf8"));
  } catch {
    throw Object.assign(new Error("Invalid JSON body"), { status: 400 });
  }
}

function createUserSession(userId) {
  const rawToken = crypto.randomBytes(32).toString("base64url");
  const csrfToken = crypto.randomBytes(24).toString("base64url");
  const now = Date.now();
  const ttlMs = 1000 * 60 * 60 * 24 * 7; // 7 days
  db.prepare(`
    INSERT INTO sessions (token_hash, user_id, csrf_token, created_at, expires_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(sha256(rawToken), userId, csrfToken, now, now + ttlMs);
  return { rawToken, csrfToken, maxAgeSec: Math.floor(ttlMs / 1000) };
}

function getAuthContext(req, cookieName = "cp_session") {
  const cookies = parseCookies(req);
  const rawToken = cookies[cookieName];
  if (!rawToken) return null;
  const session = db.prepare(`
    SELECT s.token_hash, s.csrf_token, s.expires_at,
           u.id, u.roll_no, u.name, u.department, u.semester, u.role,
           u.avatar_color, u.default_target_pct, u.semester_data_json, u.ui_json
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ?
  `).get(sha256(rawToken));

  if (!session) return null;
  if (Date.now() > session.expires_at) {
    db.prepare(`DELETE FROM sessions WHERE token_hash = ?`).run(session.token_hash);
    return null;
  }
  return session;
}

function requireCsrf(req, auth) {
  const headerToken = req.headers["x-csrf-token"];
  if (!headerToken || typeof headerToken !== "string") return false;
  const a = Buffer.from(headerToken);
  const b = Buffer.from(auth.csrf_token);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function serializeUser(row) {
  return {
    id: row.id,
    rollNo: row.roll_no,
    name: row.name,
    department: row.department,
    semester: row.semester,
    role: row.role,
    avatarColor: row.avatar_color,
    defaultTargetPct: row.default_target_pct,
    semesterData: JSON.parse(row.semester_data_json),
    ui: JSON.parse(row.ui_json)
  };
}

function getCrBoardPayload() {
  const meta = db.prepare(`SELECT title FROM cr_board_meta WHERE id = 1`).get();
  const rows = db.prepare(`
    SELECT id, title, subject_tag, body, pinned, author_id, author_name, pdf_id, pdf_name, pdf_size, link_url, created_at
    FROM cr_notes
    ORDER BY pinned DESC, created_at DESC
  `).all();
  const currentCr = db.prepare(`SELECT id, name, roll_no FROM users WHERE role = 'cr' LIMIT 1`).get();

  return {
    title: meta?.title || "Class Rep Board — Notes & PDFs",
    currentCr: currentCr ? { id: currentCr.id, name: currentCr.name, rollNo: currentCr.roll_no } : null,
    notes: rows.map((r) => ({
      id: r.id,
      title: r.title,
      subjectTag: r.subject_tag,
      body: r.body,
      pinned: Boolean(r.pinned),
      authorId: r.author_id,
      authorName: r.author_name,
      pdfId: r.pdf_id,
      pdfName: r.pdf_name || "",
      pdfSize: r.pdf_size || 0,
      linkUrl: r.link_url || "",
      createdAt: r.created_at
    }))
  };
}

function sanitizeHttpUrl(url) {
  if (!url) return "";
  try {
    const parsed = new URL(String(url).trim());
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.toString();
    }
    return "";
  } catch {
    return "";
  }
}

/* ==================== API Route Handler ==================== */
async function handleApi(req, res, urlPath) {
  const method = req.method || "GET";
  const clientIp = getClientIp(req);

  // Health endpoint
  if (method === "GET" && urlPath === "/api/health") {
    return sendJson(res, req, 200, { ok: true });
  }

  // Auth: current session (students/CR only; admin never uses student screen)
  if (method === "GET" && urlPath === "/api/auth/me") {
    const auth = getAuthContext(req, "cp_session");
    if (!auth || auth.role === "admin") {
      return sendJson(res, req, 200, { authenticated: false });
    }
    return sendJson(res, req, 200, {
      authenticated: true,
      csrfToken: auth.csrf_token,
      user: serializeUser(auth),
      crBoard: getCrBoardPayload()
    });
  }

  // Auth: Register (ALWAYS student role, strictly 1 account per IP)
  if (method === "POST" && urlPath === "/api/auth/register") {
    if (!clientIp) {
      return sendJson(res, req, 400, { error: "Could not verify client IP address." });
    }
    if (!checkRateLimit(`reg:${clientIp}`, 12, 15 * 60 * 1000)) {
      return sendJson(res, req, 429, { error: "Too many registration attempts. Please wait and try again." });
    }

    const body = await readJsonBody(req);
    const name = String(body.name || "").trim().slice(0, 60);
    const rollNo = String(body.rollNo || "").trim().slice(0, 32);
    const department = String(body.department || "General").trim().slice(0, 60) || "General";
    const semester = String(body.semester || "Semester 1").trim().slice(0, 60) || "Semester 1";
    const password = String(body.password || "");
    const avatarColor = /^#[0-9a-fA-F]{6}$/.test(String(body.avatarColor || "")) ? body.avatarColor : "#ff4d6d";
    const defaultTargetPct = clamp(Math.round(Number(body.defaultTargetPct ?? 75)), 0, 100);

    if (!name || !rollNo) {
      return sendJson(res, req, 400, { error: "Full name and Roll No / Student ID are required." });
    }
    if (password.length < 8 || password.length > 128) {
      return sendJson(res, req, 400, { error: "Password must be between 8 and 128 characters." });
    }

    // Explicit IP check before insert
    const ipExists = db.prepare(`SELECT id FROM users WHERE signup_ip = ? AND role != 'admin' LIMIT 1`).get(clientIp);
    if (ipExists) {
      return sendJson(res, req, 409, {
        error: "An account has already been created from this IP address. Only one account per IP is allowed."
      });
    }

    const rollExists = db.prepare(`SELECT id FROM users WHERE roll_no = ? LIMIT 1`).get(rollNo);
    if (rollExists) {
      return sendJson(res, req, 409, { error: "That Roll No / Student ID is already registered." });
    }

    const userId = uid("stu");
    const semesterData = defaultSemesterData(semester, defaultTargetPct);
    const ui = defaultUiLayout();

    try {
      db.prepare(`
        INSERT INTO users (id, roll_no, name, department, semester, role, avatar_color, default_target_pct, password_hash, signup_ip, semester_data_json, ui_json, created_at)
        VALUES (?, ?, ?, ?, ?, 'student', ?, ?, ?, ?, ?, ?, ?)
      `).run(
        userId,
        rollNo,
        name,
        department,
        semester,
        avatarColor,
        defaultTargetPct,
        hashPassword(password),
        clientIp,
        JSON.stringify(semesterData),
        JSON.stringify(ui),
        new Date().toISOString()
      );
    } catch (err) {
      if (String(err.message).includes("idx_one_account_per_ip") || String(err.message).includes("UNIQUE")) {
        return sendJson(res, req, 409, {
          error: "Registration blocked: duplicate IP address or Roll No."
        });
      }
      throw err;
    }

    const session = createUserSession(userId);
    setSessionCookie(res, req, session.rawToken, session.maxAgeSec);

    const created = db.prepare(`SELECT * FROM users WHERE id = ?`).get(userId);
    return sendJson(res, req, 201, {
      authenticated: true,
      csrfToken: session.csrfToken,
      user: serializeUser(created),
      crBoard: getCrBoardPayload()
    });
  }

  // Auth: Student/CR Login (blocks admin login from student screen)
  if (method === "POST" && urlPath === "/api/auth/login") {
    if (!checkRateLimit(`login:${clientIp || "unknown"}`, 20, 15 * 60 * 1000)) {
      return sendJson(res, req, 429, { error: "Too many login attempts. Try again later." });
    }
    const body = await readJsonBody(req);
    const rollNo = String(body.rollNo || "").trim();
    const password = String(body.password || "");
    if (!rollNo || !password) {
      return sendJson(res, req, 400, { error: "Roll No and password are required." });
    }

    const user = db.prepare(`SELECT * FROM users WHERE roll_no = ? LIMIT 1`).get(rollNo);
    if (!user || user.role === "admin" || !verifyPassword(password, user.password_hash)) {
      return sendJson(res, req, 401, { error: "Invalid Roll No or password." });
    }

    const session = createUserSession(user.id);
    setSessionCookie(res, req, session.rawToken, session.maxAgeSec);

    return sendJson(res, req, 200, {
      authenticated: true,
      csrfToken: session.csrfToken,
      user: serializeUser(user),
      crBoard: getCrBoardPayload()
    });
  }

  // Auth: Logout
  if (method === "POST" && urlPath === "/api/auth/logout") {
    const cookies = parseCookies(req);
    if (cookies.cp_session) {
      db.prepare(`DELETE FROM sessions WHERE token_hash = ?`).run(sha256(cookies.cp_session));
    }
    clearSessionCookie(res, req);
    return sendJson(res, req, 200, { ok: true });
  }

  // All routes below require authentication
  const auth = getAuthContext(req);
  if (!auth) {
    return sendJson(res, req, 401, { error: "Authentication required." });
  }

  // CSRF check for all mutating endpoints
  if (["POST", "PUT", "PATCH", "DELETE"].includes(method) && !requireCsrf(req, auth)) {
    return sendJson(res, req, 403, { error: "Invalid or missing CSRF token." });
  }

  // Profile details update (never allows changing role!)
  if (method === "PATCH" && urlPath === "/api/me/profile") {
    const body = await readJsonBody(req);
    const name = String(body.name || auth.name).trim().slice(0, 60) || auth.name;
    const department = String(body.department ?? auth.department).trim().slice(0, 60) || "General";
    const semester = String(body.semester ?? auth.semester).trim().slice(0, 60) || "Semester 1";
    const defaultTargetPct = clamp(Math.round(Number(body.defaultTargetPct ?? auth.default_target_pct)), 0, 100);
    const avatarColor = /^#[0-9a-fA-F]{6}$/.test(String(body.avatarColor || "")) ? body.avatarColor : auth.avatar_color;

    db.prepare(`
      UPDATE users
      SET name = ?, department = ?, semester = ?, default_target_pct = ?, avatar_color = ?
      WHERE id = ?
    `).run(name, department, semester, defaultTargetPct, avatarColor, auth.id);

    const updated = db.prepare(`SELECT * FROM users WHERE id = ?`).get(auth.id);
    return sendJson(res, req, 200, { user: serializeUser(updated) });
  }

  // Save user's semester data and UI preferences
  if (method === "PUT" && urlPath === "/api/me/state") {
    const body = await readJsonBody(req);
    const nextSem = body.semesterData ? normalizeSemester(body.semesterData) : JSON.parse(auth.semester_data_json);
    const nextUi = body.ui ? normalizeUi(body.ui) : JSON.parse(auth.ui_json);

    db.prepare(`
      UPDATE users SET semester_data_json = ?, ui_json = ?, semester = ? WHERE id = ?
    `).run(JSON.stringify(nextSem), JSON.stringify(nextUi), nextSem.semesterName, auth.id);

    return sendJson(res, req, 200, { ok: true, semesterData: nextSem, ui: nextUi });
  }

  // CR Board: Update title (CR or Admin only)
  if (method === "PATCH" && urlPath === "/api/cr/title") {
    if (auth.role !== "cr" && auth.role !== "admin") {
      return sendJson(res, req, 403, { error: "Only the Class Representative or Admin can rename the board." });
    }
    const body = await readJsonBody(req);
    const title = String(body.title || "").trim().slice(0, 80);
    if (!title) return sendJson(res, req, 400, { error: "Board title cannot be empty." });
    db.prepare(`UPDATE cr_board_meta SET title = ? WHERE id = 1`).run(title);
    return sendJson(res, req, 200, { crBoard: getCrBoardPayload() });
  }

  // CR Board: Upload PDF (ONLY the single Class Representative)
  if (method === "POST" && urlPath === "/api/cr/pdfs") {
    if (auth.role !== "cr") {
      return sendJson(res, req, 403, { error: "Only the Admin-assigned Class Representative can upload PDFs." });
    }
    const rawName = String(req.headers["x-file-name"] || "class-notes.pdf");
    const safeName = path.basename(rawName).replace(/[^\w.\- ()]/g, "_").slice(0, 120) || "class-notes.pdf";
    const buf = await readBody(req, 15 * 1024 * 1024); // 15MB max
    if (buf.length < 5 || buf.subarray(0, 5).toString("ascii") !== "%PDF-") {
      return sendJson(res, req, 400, { error: "Uploaded file must be a valid PDF (%PDF- header check failed)." });
    }
    const pdfId = crypto.randomUUID();
    fs.writeFileSync(path.join(PDF_DIR, `${pdfId}.pdf`), buf);
    return sendJson(res, req, 201, { pdfId, pdfName: safeName, pdfSize: buf.length });
  }

  // CR Board: Serve PDF securely (Any authenticated user)
  if (method === "GET" && urlPath.startsWith("/api/cr/pdfs/")) {
    const rest = urlPath.slice("/api/cr/pdfs/".length);
    const isDownloadPath = rest.endsWith("/download");
    const pdfId = isDownloadPath ? rest.slice(0, -"/download".length) : rest;
    if (!/^[0-9a-fA-F-]{36}$/.test(pdfId)) {
      return sendJson(res, req, 400, { error: "Invalid PDF ID." });
    }
    const note = db.prepare(`SELECT pdf_name FROM cr_notes WHERE pdf_id = ? LIMIT 1`).get(pdfId);
    const filePath = path.join(PDF_DIR, `${pdfId}.pdf`);
    if (!fs.existsSync(filePath)) {
      return sendJson(res, req, 404, { error: "PDF file not found." });
    }
    const fname = (note?.pdf_name || "class-notes.pdf").replace(/"/g, "");
    setSecurityHeaders(res, req);
    res.writeHead(200, {
      "Content-Type": "application/pdf",
      "Content-Disposition": `${isDownloadPath ? "attachment" : "inline"}; filename="${fname}"`
    });
    fs.createReadStream(filePath).pipe(res);
    return;
  }

  // CR Board: Create Note (ONLY the single Class Representative)
  if (method === "POST" && urlPath === "/api/cr/notes") {
    if (auth.role !== "cr") {
      return sendJson(res, req, 403, { error: "Only the Admin-assigned Class Representative can post notes." });
    }
    const body = await readJsonBody(req);
    const title = String(body.title || "").trim().slice(0, 120);
    if (!title) return sendJson(res, req, 400, { error: "Note title is required." });

    const subjectTag = String(body.subjectTag || "General").trim().slice(0, 32) || "General";
    const noteBody = String(body.body || "").trim().slice(0, 4000);
    const pinned = body.pinned ? 1 : 0;
    const linkUrl = sanitizeHttpUrl(body.linkUrl);
    const pdfId = typeof body.pdfId === "string" && /^[0-9a-fA-F-]{36}$/.test(body.pdfId) ? body.pdfId : null;
    const pdfName = pdfId ? String(body.pdfName || "notes.pdf").slice(0, 120) : "";
    const pdfSize = pdfId ? Math.max(0, Number(body.pdfSize || 0)) : 0;

    const noteId = uid("note");
    db.prepare(`
      INSERT INTO cr_notes (id, title, subject_tag, body, pinned, author_id, author_name, pdf_id, pdf_name, pdf_size, link_url, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(noteId, title, subjectTag, noteBody, pinned, auth.id, auth.name, pdfId, pdfName, pdfSize, linkUrl, new Date().toISOString());

    return sendJson(res, req, 201, { crBoard: getCrBoardPayload() });
  }

  // CR Board: Update / Pin / Rename Note (CR only)
  if (method === "PATCH" && urlPath.startsWith("/api/cr/notes/")) {
    if (auth.role !== "cr") {
      return sendJson(res, req, 403, { error: "Only the Class Representative can edit notes." });
    }
    const noteId = urlPath.slice("/api/cr/notes/".length);
    const existing = db.prepare(`SELECT * FROM cr_notes WHERE id = ?`).get(noteId);
    if (!existing) return sendJson(res, req, 404, { error: "Note not found." });

    const body = await readJsonBody(req);
    const title = body.title !== undefined ? String(body.title).trim().slice(0, 120) || existing.title : existing.title;
    const pinned = body.pinned !== undefined ? (body.pinned ? 1 : 0) : existing.pinned;
    db.prepare(`UPDATE cr_notes SET title = ?, pinned = ? WHERE id = ?`).run(title, pinned, noteId);
    return sendJson(res, req, 200, { crBoard: getCrBoardPayload() });
  }

  // CR Board: Delete Note (CR or Admin)
  if (method === "DELETE" && urlPath.startsWith("/api/cr/notes/")) {
    if (auth.role !== "cr" && auth.role !== "admin") {
      return sendJson(res, req, 403, { error: "Forbidden." });
    }
    const noteId = urlPath.slice("/api/cr/notes/".length);
    const existing = db.prepare(`SELECT pdf_id FROM cr_notes WHERE id = ?`).get(noteId);
    if (!existing) return sendJson(res, req, 404, { error: "Note not found." });

    db.prepare(`DELETE FROM cr_notes WHERE id = ?`).run(noteId);
    if (existing.pdf_id) {
      const p = path.join(PDF_DIR, `${existing.pdf_id}.pdf`);
      if (fs.existsSync(p)) fs.unlinkSync(p);
    }
    return sendJson(res, req, 200, { crBoard: getCrBoardPayload() });
  }

  return sendJson(res, req, 404, { error: "API route not found." });
}

/* ==================== Secret Admin Portal Handler ==================== */
async function handleSecretAdminRoute(req, res, urlPath) {
  const method = req.method || "GET";
  const subPath = urlPath.slice(ADMIN_PATH.length) || "/";
  const clientIp = getClientIp(req);

  if (method === "GET" && (subPath === "/" || subPath === "")) {
    const html = fs.readFileSync(path.join(__dirname, "admin-portal.html"), "utf8")
      .replace(/__ADMIN_BASE__/g, ADMIN_PATH);
    setSecurityHeaders(res, req);
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    res.end(html);
    return;
  }

  if (method === "GET" && subPath === "/portal.js") {
    const js = fs.readFileSync(path.join(__dirname, "admin-portal.js"), "utf8");
    setSecurityHeaders(res, req);
    res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8", "Cache-Control": "no-store" });
    res.end(js);
    return;
  }

  if (method === "GET" && subPath === "/api/me") {
    const auth = getAuthContext(req, "cp_admin_session");
    if (!auth || auth.role !== "admin") {
      return sendJson(res, req, 200, { authenticated: false });
    }
    return sendJson(res, req, 200, { authenticated: true, csrfToken: auth.csrf_token });
  }

  if (method === "POST" && subPath === "/api/login") {
    if (!checkRateLimit(`admin-login:${clientIp || "unknown"}`, 15, 15 * 60 * 1000)) {
      return sendJson(res, req, 429, { error: "Too many login attempts." });
    }
    const body = await readJsonBody(req);
    const rollNo = String(body.rollNo || "").trim();
    const password = String(body.password || "");
    const user = db.prepare(`SELECT * FROM users WHERE roll_no = ? AND role = 'admin' LIMIT 1`).get(rollNo);
    if (!user || !verifyPassword(password, user.password_hash)) {
      return sendJson(res, req, 401, { error: "Invalid credentials." });
    }
    const session = createUserSession(user.id);
    setSessionCookie(res, req, session.rawToken, session.maxAgeSec, "cp_admin_session", ADMIN_PATH);
    return sendJson(res, req, 200, { authenticated: true, csrfToken: session.csrfToken });
  }

  if (method === "POST" && subPath === "/api/logout") {
    const cookies = parseCookies(req);
    if (cookies.cp_admin_session) {
      db.prepare(`DELETE FROM sessions WHERE token_hash = ?`).run(sha256(cookies.cp_admin_session));
    }
    clearSessionCookie(res, req, "cp_admin_session", ADMIN_PATH);
    return sendJson(res, req, 200, { ok: true });
  }

  const auth = getAuthContext(req, "cp_admin_session");
  if (!auth || auth.role !== "admin") {
    return sendJson(res, req, 401, { error: "Admin authentication required." });
  }
  if (["POST", "PUT", "PATCH", "DELETE"].includes(method) && !requireCsrf(req, auth)) {
    return sendJson(res, req, 403, { error: "Invalid or missing CSRF token." });
  }

  if (method === "GET" && subPath === "/api/users") {
    const users = db.prepare(`
      SELECT id, roll_no, name, department, semester, role, signup_ip, created_at
      FROM users
      ORDER BY CASE role WHEN 'admin' THEN 0 WHEN 'cr' THEN 1 ELSE 2 END, created_at ASC
    `).all();
    return sendJson(res, req, 200, { users });
  }

  if (method === "POST" && subPath === "/api/assign-cr") {
    const body = await readJsonBody(req);
    const targetUserId = String(body.userId || "").trim();
    const target = db.prepare(`SELECT id, role, name FROM users WHERE id = ?`).get(targetUserId);
    if (!target) return sendJson(res, req, 404, { error: "Target user not found." });
    if (target.role === "admin") return sendJson(res, req, 400, { error: "Admin account cannot be assigned CR." });

    db.exec("BEGIN IMMEDIATE;");
    try {
      db.prepare(`UPDATE users SET role = 'student' WHERE role = 'cr'`).run();
      db.prepare(`UPDATE users SET role = 'cr' WHERE id = ?`).run(targetUserId);
      db.exec("COMMIT;");
    } catch (err) {
      db.exec("ROLLBACK;");
      throw err;
    }

    return sendJson(res, req, 200, { ok: true, assignedName: target.name });
  }

  if (method === "POST" && subPath === "/api/revoke-cr") {
    db.prepare(`UPDATE users SET role = 'student' WHERE role = 'cr'`).run();
    return sendJson(res, req, 200, { ok: true });
  }

  return sendJson(res, req, 404, { error: "Not found." });
}

/* ==================== Static File Server ==================== */
function serveStatic(req, res, urlPath) {
  let cleanPath = urlPath === "/" ? "/index.html" : urlPath;
  const resolved = path.resolve(PUBLIC_DIR, `.${cleanPath}`);
  if (!resolved.startsWith(PUBLIC_DIR + path.sep) && resolved !== path.join(PUBLIC_DIR, "index.html")) {
    setSecurityHeaders(res, req);
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }

  if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    setSecurityHeaders(res, req);
    res.writeHead(404);
    res.end("Not Found");
    return;
  }

  const ext = path.extname(resolved).toLowerCase();
  const mime = MIME_TYPES[ext] || "application/octet-stream";
  setSecurityHeaders(res, req);
  res.writeHead(200, { "Content-Type": mime });
  fs.createReadStream(resolved).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    const parsedUrl = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    const urlPath = parsedUrl.pathname;

    if (urlPath === ADMIN_PATH || urlPath.startsWith(`${ADMIN_PATH}/`)) {
      await handleSecretAdminRoute(req, res, urlPath);
    } else if (urlPath.startsWith("/api/")) {
      await handleApi(req, res, urlPath);
    } else if (req.method === "GET" || req.method === "HEAD") {
      serveStatic(req, res, urlPath);
    } else {
      sendJson(res, req, 405, { error: "Method not allowed." });
    }
  } catch (err) {
    const status = err.status || 500;
    sendJson(res, req, status, { error: status >= 500 ? "Internal server error." : err.message });
  }
});

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log(`[ClassPulse] Server running on http://${HOST}:${PORT}`);
    console.log(`[ClassPulse] Secret Admin Portal active at ${ADMIN_PATH}`);
  });
}

module.exports = { server, db, getClientIp, normalizeIp, getAdminPath: () => ADMIN_PATH };
