  // ---------- State ----------
  let state = { user: null, transactions: [], budget: 0 };

  // Talk to the server; throws an Error with the server's message on failure
  async function api(url, method = "GET", body) {
    const res = await fetch(url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && !url.startsWith("/api/login")) {
      showAuth(); // session expired or not logged in
      const err = new Error(data.error || "Please log in.");
      err.silent = true;
      throw err;
    }
    if (!res.ok) throw new Error(data.error || "Something went wrong.");
    return data;
  }

  async function load() {
    state = await api("/api/data");
  }

  // ---------- Helpers ----------
  const $ = id => document.getElementById(id);
  const money = n => "₹" + n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const monthKey = d => d.slice(0, 7); // "YYYY-MM"
  const thisMonth = () => new Date().toISOString().slice(0, 7);

  // ---------- Render ----------
  function render() {
    const month = thisMonth();
    const monthTx = state.transactions.filter(t => monthKey(t.date) === month);

    const income = monthTx.filter(t => t.type === "income").reduce((s, t) => s + t.amount, 0);
    const expense = monthTx.filter(t => t.type === "expense").reduce((s, t) => s + t.amount, 0);

    $("totalIncome").textContent = money(income);
    $("totalExpense").textContent = money(expense);
    const bal = Math.max(0, income - expense); // never show a negative balance
    $("balance").textContent = money(bal);
    $("balance").className = "figure income";

    // Budget
    const bar = $("budgetBar");
    if (state.budget > 0) {
      const pct = Math.min(100, (expense / state.budget) * 100);
      bar.style.width = pct + "%";
      bar.className = expense > state.budget ? "over" : "";
      const left = state.budget - expense;
      $("budgetText").textContent = left >= 0
        ? money(expense) + " spent of " + money(state.budget) + ". " + money(left) + " left."
        : "Over budget by " + money(-left) + ".";
    } else {
      bar.style.width = "0";
      $("budgetText").textContent = "No budget set yet.";
    }

    // Category report (expenses this month)
    const byCat = {};
    monthTx.filter(t => t.type === "expense").forEach(t => {
      byCat[t.category] = (byCat[t.category] || 0) + t.amount;
    });
    const rows = Object.entries(byCat).sort((a, b) => b[1] - a[1]);
    $("report").innerHTML = rows.length
      ? rows.map(([c, v]) =>
          `<div class="cat-row"><span>${escapeHtml(c)}</span><span>${money(v)} (${Math.round(v / expense * 100)}%)</span></div>`
        ).join("")
      : '<div class="empty">No expenses recorded this month.</div>';

    // Transactions table
    const sorted = [...state.transactions].sort((a, b) => b.date.localeCompare(a.date));
    $("txBody").innerHTML = sorted.map(t => `
      <tr>
        <td>${t.date}</td>
        <td>${escapeHtml(t.desc)}</td>
        <td>${escapeHtml(t.category)}</td>
        <td class="${t.type}">${t.type === "income" ? "+" : "−"}${money(t.amount)}</td>
        <td><button class="link" data-id="${t.id}" aria-label="Delete ${escapeHtml(t.desc)}">Delete</button></td>
      </tr>`).join("");
    $("txEmpty").style.display = sorted.length ? "none" : "block";
    drawChart();
  }

  function escapeHtml(s) {
    return s.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  // ---------- Chart ----------
  function drawChart() {
    const canvas = $("chart");
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const css = getComputedStyle(document.documentElement);
    const cIncome = css.getPropertyValue("--income").trim();
    const cExpense = css.getPropertyValue("--expense").trim();
    const cLine = css.getPropertyValue("--line").trim();
    const cMuted = css.getPropertyValue("--muted").trim();

    // Build the last 6 months
    const months = [];
    const now = new Date();
    for (let i = 5; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const key = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0");
      months.push({ key, label: d.toLocaleString("en-IN", { month: "short" }), income: 0, expense: 0 });
    }
    state.transactions.forEach(t => {
      const m = months.find(m => m.key === monthKey(t.date));
      if (m) m[t.type] += t.amount;
    });

    const max = Math.max(1, ...months.map(m => Math.max(m.income, m.expense)));
    const pad = { l: 56, r: 12, t: 12, b: 28 };
    const plotW = w - pad.l - pad.r, plotH = h - pad.t - pad.b;

    ctx.font = "12px system-ui, sans-serif";
    ctx.textBaseline = "middle";

    // Gridlines and y labels
    for (let i = 0; i <= 4; i++) {
      const y = pad.t + plotH - (plotH * i) / 4;
      ctx.strokeStyle = cLine;
      ctx.beginPath(); ctx.moveTo(pad.l, y); ctx.lineTo(w - pad.r, y); ctx.stroke();
      ctx.fillStyle = cMuted;
      ctx.textAlign = "right";
      ctx.fillText("₹" + Math.round((max * i) / 4).toLocaleString("en-IN"), pad.l - 8, y);
    }

    // Bars
    const group = plotW / months.length;
    const barW = Math.min(28, group / 3);
    months.forEach((m, i) => {
      const cx = pad.l + group * i + group / 2;
      const hi = (m.income / max) * plotH, he = (m.expense / max) * plotH;
      ctx.fillStyle = cIncome;
      ctx.fillRect(cx - barW - 2, pad.t + plotH - hi, barW, hi);
      ctx.fillStyle = cExpense;
      ctx.fillRect(cx + 2, pad.t + plotH - he, barW, he);
      ctx.fillStyle = cMuted;
      ctx.textAlign = "center";
      ctx.fillText(m.label, cx, h - 12);
    });
  }
  window.addEventListener("resize", drawChart);
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", drawChart);

  // ---------- Events ----------
  $("txForm").addEventListener("submit", async e => {
    e.preventDefault();
    try {
      await api("/api/transactions", "POST", {
        type: $("type").value,
        desc: $("desc").value.trim(),
        amount: parseFloat($("amount").value),
        category: $("category").value,
        date: $("date").value
      });
      $("formError").hidden = true;
      e.target.reset();
      $("date").value = new Date().toISOString().slice(0, 10);
      await load();
      render();
    } catch (err) {
      $("formError").textContent = err.message;
      $("formError").hidden = false;
    }
  });

  $("budgetForm").addEventListener("submit", async e => {
    e.preventDefault();
    try {
      await api("/api/budget", "PUT", { budget: parseFloat($("budgetInput").value) || 0 });
      await load();
      render();
    } catch (err) {
      if (!err.silent) alert(err.message);
    }
  });

  $("txBody").addEventListener("click", async e => {
    const id = e.target.dataset.id;
    if (!id) return;
    const tx = state.transactions.find(t => String(t.id) === id);
    if (!tx) return;
    const ok = confirm(
      'Delete "' + tx.desc + '" (' + money(tx.amount) + ")?\nOnly delete it if the entry is wrong."
    );
    if (!ok) return; // cancelled: nothing changes, totals stay as they are
    try {
      await api("/api/transactions/" + id, "DELETE");
      await load();
      render();
    } catch (err) {
      if (!err.silent) alert(err.message);
    }
  });

  // ---------- Login / sign-up ----------
  let mode = "login";

  function setMode(m) {
    mode = m;
    const signup = m === "signup";
    $("tabLogin").classList.toggle("active", !signup);
    $("tabSignup").classList.toggle("active", signup);
    $("tabLogin").setAttribute("aria-selected", String(!signup));
    $("tabSignup").setAttribute("aria-selected", String(signup));
    $("nameField").hidden = !signup;
    $("authHint").hidden = !signup;
    $("authSubmit").textContent = signup ? "Create account" : "Log in";
    $("authPassword").autocomplete = signup ? "new-password" : "current-password";
    $("authError").hidden = true;
  }

  function showAuth() {
    state = { user: null, transactions: [], budget: 0 };
    $("app").hidden = true;
    $("auth").hidden = false;
    $("authForm").reset();
    setMode(mode);
  }

  async function showApp() {
    await load();
    $("auth").hidden = true;
    $("app").hidden = false;
    $("greeting").textContent = "Hi, " + state.user.name;
    $("date").value = new Date().toISOString().slice(0, 10);
    $("budgetInput").value = state.budget || "";
    $("formError").hidden = true;
    render();
  }

  function authError(msg) {
    $("authError").textContent = msg;
    $("authError").hidden = false;
  }

  $("tabLogin").addEventListener("click", () => setMode("login"));
  $("tabSignup").addEventListener("click", () => setMode("signup"));

  $("authForm").addEventListener("submit", async e => {
    e.preventDefault();
    const name = $("authName").value.trim();
    const email = $("authEmail").value.trim();
    const password = $("authPassword").value;
    const signup = mode === "signup";

    if (signup && !name) return authError("Enter your name.");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return authError("Enter a valid email address.");
    if (signup && password.length < 8) return authError("Password must be at least 8 characters.");
    if (!password) return authError("Enter your password.");

    $("authError").hidden = true;
    $("authSubmit").disabled = true;
    try {
      await api(signup ? "/api/register" : "/api/login", "POST", { name, email, password });
      $("authForm").reset();
      await showApp();
    } catch (err) {
      if (!err.silent) authError(err.message);
    } finally {
      $("authSubmit").disabled = false;
    }
  });

  $("logoutBtn").addEventListener("click", async () => {
    try { await api("/api/logout", "POST"); } catch (e) {}
    showAuth();
  });

  // ---------- Init ----------
  (async () => {
    try { await showApp(); } catch (e) { showAuth(); }
  })();
