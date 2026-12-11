// FinTrack server: Node built-ins only (http, crypto, sqlite). Requires Node 22.5+.
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");

const PORT = process.env.PORT || 3000;
const PROD = process.env.NODE_ENV === "production";
const DB_FILE = process.env.DB_FILE || path.join(__dirname, "fintrack.db");
const PUBLIC = path.join(__dirname, "public");
const SESSION_DAYS = 7;
const CATEGORIES = ["Food", "Transport", "Bills", "Shopping", "Health", "Salary", "Other"];

// ---------- Database ----------
const db = new DatabaseSync(DB_FILE);
db.exec(`
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    name          TEXT NOT NULL,
    email         TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    salt          TEXT NOT NULL,
    created_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS transactions (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id  INTEGER REFERENCES users(id) ON DELETE CASCADE,
    type     TEXT NOT NULL CHECK (type IN ('income','expense')),
    desc     TEXT NOT NULL,
    amount   REAL NOT NULL CHECK (amount > 0),
    category TEXT NOT NULL,
    date     TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS budgets (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    amount  REAL NOT NULL DEFAULT 0
  );
`);
// Upgrade databases created before accounts existed (old rows stay hidden, owned by no one)
if (!db.prepare("PRAGMA table_info(transactions)").all().some(c => c.name === "user_id")) {
  db.exec("ALTER TABLE transactions ADD COLUMN user_id INTEGER REFERENCES users(id) ON DELETE CASCADE");
}
db.exec("CREATE INDEX IF NOT EXISTS idx_tx_user_date ON transactions(user_id, date)");

const q = {
  userByEmail: db.prepare("SELECT * FROM users WHERE email = ?"),
  addUser: db.prepare("INSERT INTO users (name, email, password_hash, salt) VALUES (?, ?, ?, ?)"),
  addSession: db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)"),
  getSession: db.prepare(`SELECT u.id, u.name, u.email FROM sessions s JOIN users u ON u.id = s.user_id
                          WHERE s.token_hash = ? AND s.expires_at > ?`),
  delSession: db.prepare("DELETE FROM sessions WHERE token_hash = ?"),
  purgeSessions: db.prepare("DELETE FROM sessions WHERE expires_at <= ?"),
  all: db.prepare("SELECT id, type, desc, amount, category, date FROM transactions WHERE user_id = ? ORDER BY date DESC, id DESC"),
  one: db.prepare("SELECT id, type, desc, amount, category, date FROM transactions WHERE id = ? AND user_id = ?"),
  insert: db.prepare("INSERT INTO transactions (user_id, type, desc, amount, category, date) VALUES (?, ?, ?, ?, ?, ?)"),
  remove: db.prepare("DELETE FROM transactions WHERE id = ? AND user_id = ?"),
  monthBalance: db.prepare(`SELECT COALESCE(SUM(CASE WHEN type = 'income' THEN amount ELSE -amount END), 0) AS bal
                            FROM transactions WHERE user_id = ? AND substr(date, 1, 7) = ?`),
  getBudget: db.prepare("SELECT amount FROM budgets WHERE user_id = ?"),
  setBudget: db.prepare("INSERT INTO budgets (user_id, amount) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET amount = excluded.amount"),
};
q.purgeSessions.run(Date.now());

// ---------- Auth helpers ----------
const sha256 = s => crypto.createHash("sha256").update(s).digest("hex");
const hashPassword = (pw, salt) =>
  new Promise((resolve, reject) =>
    crypto.scrypt(pw, salt, 64, (err, key) => (err ? reject(err) : resolve(key.toString("hex")))));
const DUMMY_SALT = crypto.randomBytes(16).toString("hex");

function getCookie(req, name) {
  const part = (req.headers.cookie || "").split(";").map(s => s.trim()).find(s => s.startsWith(name + "="));
  return part ? decodeURIComponent(part.slice(name.length + 1)) : null;
}

function startSession(res, userId) {
  const token = crypto.randomBytes(32).toString("hex");
  q.addSession.run(sha256(token), userId, Date.now() + SESSION_DAYS * 864e5);
  res.setHeader("Set-Cookie",
    `sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_DAYS * 86400}${PROD ? "; Secure" : ""}`);
}

function currentUser(req) {
  const token = getCookie(req, "sid");
  return token ? q.getSession.get(sha256(token), Date.now()) || null : null;
}

// Simple in-memory limiter: 10 failed logins per 15 minutes per IP + email
const fails = new Map();
const recent = key => { const t = (fails.get(key) || []).filter(x => Date.now() - x < 15 * 60e3); fails.set(key, t); return t; };

// ---------- HTTP helpers ----------
function send(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", chunk => {
      data += chunk;
      if (data.length > 1e5) { reject(new Error("Request too large.")); req.destroy(); }
    });
    req.on("end", () => {
      try { resolve(data ? JSON.parse(data) : {}); } catch { reject(new Error("Invalid request.")); }
    });
  });
}

const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
const isEmail = s => s.length <= 120 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);

// ---------- API ----------
async function handleApi(req, res, url) {
  const route = req.method + " " + url.pathname;

  // --- Accounts (public) ---
  if (route === "POST /api/register") {
    const b = await readBody(req);
    const name = String(b.name || "").trim();
    const email = String(b.email || "").trim().toLowerCase();
    const password = String(b.password || "");
    if (!name || name.length > 60) return send(res, 400, { error: "Enter your name (max 60 characters)." });
    if (!isEmail(email)) return send(res, 400, { error: "Enter a valid email address." });
    if (password.length < 8 || password.length > 200) return send(res, 400, { error: "Password must be at least 8 characters." });
    if (q.userByEmail.get(email)) return send(res, 409, { error: "An account with this email already exists." });

    const salt = crypto.randomBytes(16).toString("hex");
    const hash = await hashPassword(password, salt);
    let id;
    try { id = Number(q.addUser.run(name, email, hash, salt).lastInsertRowid); }
    catch { return send(res, 409, { error: "An account with this email already exists." }); }
    startSession(res, id);
    return send(res, 201, { user: { id, name, email } });
  }

  if (route === "POST /api/login") {
    const b = await readBody(req);
    const email = String(b.email || "").trim().toLowerCase();
    const password = String(b.password || "");
    const key = req.socket.remoteAddress + "|" + email;
    if (recent(key).length >= 10) return send(res, 429, { error: "Too many attempts. Try again in a few minutes." });

    const user = q.userByEmail.get(email);
    // Always run scrypt so response time doesn't reveal whether the email exists
    const hash = await hashPassword(password.slice(0, 200), user ? user.salt : DUMMY_SALT);
    const ok = user && crypto.timingSafeEqual(Buffer.from(hash, "hex"), Buffer.from(user.password_hash, "hex"));
    if (!ok) {
      recent(key).push(Date.now());
      return send(res, 401, { error: "Incorrect email or password." });
    }
    fails.delete(key);
    startSession(res, user.id);
    return send(res, 200, { user: { id: user.id, name: user.name, email: user.email } });
  }

  if (route === "POST /api/logout") {
    const token = getCookie(req, "sid");
    if (token) q.delSession.run(sha256(token));
    res.setHeader("Set-Cookie", "sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0");
    return send(res, 200, { ok: true });
  }

  // --- Everything below needs a logged-in user ---
  const user = currentUser(req);
  if (!user) return send(res, 401, { error: "Please log in." });

  if (route === "GET /api/data") {
    const row = q.getBudget.get(user.id);
    return send(res, 200, { user, transactions: q.all.all(user.id), budget: row ? row.amount : 0 });
  }

  if (route === "POST /api/transactions") {
    const b = await readBody(req);
    const type = b.type, desc = String(b.desc || "").trim();
    const amount = Number(b.amount), category = String(b.category || ""), date = String(b.date || "");

    if (!["income", "expense"].includes(type)) return send(res, 400, { error: "Invalid type." });
    if (!desc || desc.length > 120) return send(res, 400, { error: "Enter a description (max 120 characters)." });
    if (!Number.isFinite(amount) || amount <= 0 || amount > 1e12) return send(res, 400, { error: "Enter a valid amount greater than zero." });
    if (!CATEGORIES.includes(category)) return send(res, 400, { error: "Choose a category." });
    if (!isDate(date)) return send(res, 400, { error: "Enter a valid date." });

    // Reject expenses that would push that month's balance below zero
    if (type === "expense") {
      const { bal } = q.monthBalance.get(user.id, date.slice(0, 7));
      if (amount > bal) {
        return send(res, 400, { error: "Not enough balance. Available for this month: ₹" + Math.max(0, bal).toFixed(2) + "." });
      }
    }
    const info = q.insert.run(user.id, type, desc, amount, category, date);
    return send(res, 201, q.one.get(Number(info.lastInsertRowid), user.id));
  }

  if (req.method === "DELETE" && url.pathname.startsWith("/api/transactions/")) {
    const id = Number(url.pathname.split("/")[3]);
    if (!q.one.get(id, user.id)) return send(res, 404, { error: "Transaction not found." });
    q.remove.run(id, user.id);
    return send(res, 200, { ok: true });
  }

  if (route === "PUT /api/budget") {
    const budget = Number((await readBody(req)).budget);
    if (!Number.isFinite(budget) || budget < 0 || budget > 1e12) return send(res, 400, { error: "Budget must be zero or more." });
    q.setBudget.run(user.id, budget);
    return send(res, 200, { budget });
  }

  send(res, 404, { error: "Not found." });
}

// ---------- Static files ----------
const MIME = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml" };

function serveStatic(req, res, url) {
  const rel = url.pathname === "/" ? "/index.html" : url.pathname;
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end("Forbidden"); }
  fs.readFile(file, (err, content) => {
    if (err) { res.writeHead(404); return res.end("Not found"); }
    res.writeHead(200, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream" });
    res.end(content);
  });
}

// ---------- Server ----------
http.createServer(async (req, res) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "same-origin");
  res.setHeader("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:");
  const url = new URL(req.url, "http://localhost");
  try {
    if (url.pathname.startsWith("/api/")) await handleApi(req, res, url);
    else serveStatic(req, res, url);
  } catch (e) {
    send(res, 400, { error: e.message || "Bad request." });
  }
}).listen(PORT, () => console.log("FinTrack running at http://localhost:" + PORT));
