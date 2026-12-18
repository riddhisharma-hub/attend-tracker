(() => {
  "use strict";

  const base = window.location.pathname.replace(/\/+$/, "");
  let csrfToken = null;

  async function admFetch(subPath, options = {}) {
    const method = (options.method || "GET").toUpperCase();
    const headers = new Headers(options.headers || {});
    if (["POST", "PUT", "PATCH", "DELETE"].includes(method) && csrfToken) {
      headers.set("X-CSRF-Token", csrfToken);
    }
    if (options.json !== undefined) {
      headers.set("Content-Type", "application/json");
    }
    const res = await fetch(`${base}${subPath}`, {
      method,
      headers,
      credentials: "same-origin",
      body: options.json !== undefined ? JSON.stringify(options.json) : options.body
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }

  function showErr(id, msg) {
    const el = document.getElementById(id);
    el.textContent = msg;
    el.hidden = !msg;
  }

  async function loadUsers() {
    showErr("admin-msg", "");
    const res = await admFetch("/api/users");
    const tbody = document.getElementById("admin-users-tbody");
    tbody.replaceChildren();

    for (const u of res.users) {
      const tr = document.createElement("tr");

      const tdRoll = document.createElement("td");
      tdRoll.textContent = u.roll_no;

      const tdName = document.createElement("td");
      tdName.textContent = u.name;

      const tdDept = document.createElement("td");
      tdDept.textContent = `${u.department} • ${u.semester}`;

      const tdRole = document.createElement("td");
      const badge = document.createElement("span");
      badge.className = `badge ${u.role === "cr" ? "badge-safe" : u.role === "admin" ? "badge-warn" : "badge-neutral"}`;
      badge.textContent = u.role.toUpperCase();
      tdRole.appendChild(badge);

      const tdIp = document.createElement("td");
      tdIp.textContent = u.signup_ip || "—";

      const tdAct = document.createElement("td");
      if (u.role === "student") {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "btn btn-primary btn-xs";
        btn.textContent = "Assign Sole CR";
        btn.addEventListener("click", async () => {
          try {
            await admFetch("/api/assign-cr", { method: "POST", json: { userId: u.id } });
            await loadUsers();
          } catch (err) {
            showErr("admin-msg", err.message);
          }
        });
        tdAct.appendChild(btn);
      } else if (u.role === "cr") {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "btn btn-outline-danger btn-xs";
        btn.textContent = "Revoke CR";
        btn.addEventListener("click", async () => {
          try {
            await admFetch("/api/revoke-cr", { method: "POST", json: {} });
            await loadUsers();
          } catch (err) {
            showErr("admin-msg", err.message);
          }
        });
        tdAct.appendChild(btn);
      } else {
        tdAct.textContent = "Admin";
      }

      tr.append(tdRoll, tdName, tdDept, tdRole, tdIp, tdAct);
      tbody.appendChild(tr);
    }
  }

  async function init() {
    document.getElementById("admin-login-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      showErr("admin-error", "");
      try {
        const res = await admFetch("/api/login", {
          method: "POST",
          json: {
            rollNo: document.getElementById("adm-roll").value.trim(),
            password: document.getElementById("adm-pass").value
          }
        });
        csrfToken = res.csrfToken;
        document.getElementById("admin-login-box").hidden = true;
        document.getElementById("admin-console").hidden = false;
        await loadUsers();
      } catch (err) {
        showErr("admin-error", err.message);
      }
    });

    document.getElementById("refresh-users-btn").addEventListener("click", loadUsers);
    document.getElementById("admin-logout-btn").addEventListener("click", async () => {
      await admFetch("/api/logout", { method: "POST", json: {} }).catch(() => {});
      csrfToken = null;
      document.getElementById("admin-console").hidden = true;
      document.getElementById("admin-login-box").hidden = false;
    });

    try {
      const me = await admFetch("/api/me");
      if (me.authenticated) {
        csrfToken = me.csrfToken;
        document.getElementById("admin-login-box").hidden = true;
        document.getElementById("admin-console").hidden = false;
        await loadUsers();
        return;
      }
    } catch {}
    document.getElementById("admin-login-box").hidden = false;
  }

  init();
})();
