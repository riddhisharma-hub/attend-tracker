(() => {
  "use strict";

  const ACCENT_PRESETS = [
    { name: "Electric Rose", hex: "#ff4d6d" },
    { name: "Hyper Indigo", hex: "#6366f1" },
    { name: "Acid Lime", hex: "#84cc16" },
    { name: "Cyber Cyan", hex: "#06b6d4" },
    { name: "Tangerine", hex: "#f97316" },
    { name: "Ultraviolet", hex: "#a855f7" }
  ];

  const AVATAR_COLORS = ["#ff4d6d", "#6366f1", "#10b981", "#f97316", "#06b6d4", "#a855f7"];
  const SUBJECT_COLORS = ["#ff4d6d", "#22d3ee", "#a3e635", "#f59e0b", "#a855f7", "#10b981"];

  let sessionState = {
    authenticated: false,
    csrfToken: null,
    user: null,
    crBoard: { title: "Class Rep Board — Notes & PDFs", currentCr: null, notes: [] }
  };

  let subjectFilter = "all";
  let subjectSearch = "";
  let noteFilter = "all";
  let noteSearch = "";
  let pendingPdfFile = null;
  let dragPayload = null;
  let activeDragKind = null;
  let selectedRegColor = AVATAR_COLORS[0];
  let saveTimer = null;

  /* ==================== Utilities ==================== */
  function uid(prefix) {
    return `${prefix}-${Math.random().toString(36).slice(2, 8)}-${Date.now().toString(36).slice(-4)}`;
  }

  function clamp(num, min, max) {
    if (Number.isNaN(num)) return min;
    return Math.min(max, Math.max(min, num));
  }

  function roundTo(num, decimals = 2) {
    const f = 10 ** decimals;
    return Math.round((num + Number.EPSILON) * f) / f;
  }

  function formatBytes(bytes) {
    if (!bytes || bytes <= 0) return "0 KB";
    if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function getInitials(name) {
    const parts = String(name || "ST").trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return "ST";
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  async function apiFetch(url, options = {}) {
    const method = (options.method || "GET").toUpperCase();
    const headers = new Headers(options.headers || {});
    if (["POST", "PUT", "PATCH", "DELETE"].includes(method) && sessionState.csrfToken) {
      headers.set("X-CSRF-Token", sessionState.csrfToken);
    }
    if (options.json !== undefined) {
      headers.set("Content-Type", "application/json");
    }

    const res = await fetch(url, {
      method,
      headers,
      credentials: "same-origin",
      body: options.json !== undefined ? JSON.stringify(options.json) : options.body
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data.error || `Request failed (${res.status})`);
    }
    return data;
  }

  function setSaveStatus(text, ok = true) {
    const txt = document.querySelector(".save-text");
    const dot = document.querySelector(".save-dot");
    if (txt) txt.textContent = text;
    if (dot) dot.style.background = ok ? "var(--safe)" : "var(--warn)";
  }

  function persistUserState({ immediate = false } = {}) {
    if (!sessionState.authenticated || !sessionState.user) return;
    setSaveStatus("Saving...", false);

    const runSave = async () => {
      try {
        await apiFetch("/api/me/state", {
          method: "PUT",
          json: {
            semesterData: sessionState.user.semesterData,
            ui: sessionState.user.ui
          }
        });
        setSaveStatus("Saved", true);
      } catch (err) {
        setSaveStatus("Sync error", false);
        showToast(err.message, "error");
      }
    };

    if (saveTimer) clearTimeout(saveTimer);
    if (immediate) {
      runSave();
    } else {
      saveTimer = setTimeout(runSave, 180);
    }
  }

  function mutateUser(mutator, { render = true, immediate = false } = {}) {
    if (!sessionState.user) return;
    mutator(sessionState.user);
    applyVisualPreferences();
    if (render) renderApp();
    persistUserState({ immediate });
  }

  /* ==================== Visual & Theme Sync ==================== */
  function hexToRgbTuple(hex) {
    const clean = hex.replace("#", "");
    const n = parseInt(clean, 16);
    return `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`;
  }

  function applyVisualPreferences() {
    const ui = sessionState.user?.ui || {
      editMode: false,
      theme: "dark",
      bgStyle: "pop-grid",
      accentColor: "#ff4d6d",
      borderRadius: 16,
      cardStyle: "sticker",
      layoutView: "grid",
      density: "comfortable"
    };
    const html = document.documentElement;
    html.setAttribute("data-theme", ui.theme);
    html.setAttribute("data-bg-style", ui.bgStyle);
    html.setAttribute("data-card-style", ui.cardStyle);
    html.setAttribute("data-density", ui.density);
    html.setAttribute("data-layout", ui.layoutView);

    const rgb = hexToRgbTuple(ui.accentColor);
    html.style.setProperty("--accent", ui.accentColor);
    html.style.setProperty("--accent-rgb", rgb);
    html.style.setProperty("--accent-soft", `rgba(${rgb}, 0.16)`);
    html.style.setProperty("--accent-border", `rgba(${rgb}, 0.48)`);
    html.style.setProperty("--radius", `${ui.borderRadius}px`);

    document.body.classList.toggle("edit-mode", Boolean(sessionState.authenticated && ui.editMode));
  }

  /* ==================== Attendance Calculations ==================== */
  function computeSubjectMetrics(sub) {
    let weightedAtt = 0;
    let weightedTot = 0;
    let rawAtt = 0;
    let rawTot = 0;
    let hasFractionalWeight = false;

    for (const s of sub.sessions) {
      const w = Number(s.weight) || 0;
      if (w !== 1 && w > 0) hasFractionalWeight = true;
      weightedAtt += s.attended * w;
      weightedTot += s.total * w;
      rawAtt += s.attended;
      rawTot += s.total;
    }

    const hasData = weightedTot > 0;
    const pct = hasData ? (weightedAtt / weightedTot) * 100 : null;
    const target = sub.targetPct;

    let risk = { key: "neutral", label: "No Data", cls: "badge-neutral", color: "var(--text-muted)" };
    if (hasData) {
      if (pct >= target) {
        risk = { key: "safe", label: "Safe", cls: "badge-safe", color: "var(--safe)" };
      } else if (pct >= target - 5) {
        risk = { key: "warn", label: "Caution", cls: "badge-warn", color: "var(--warn)" };
      } else {
        risk = { key: "danger", label: "At Risk", cls: "badge-danger", color: "var(--danger)" };
      }
    }

    let safeSkip = { status: "neutral", text: "Log classes to calculate" };
    if (hasData) {
      const p = target / 100;
      const unitLabel = hasFractionalWeight ? "weighted hrs" : "classes";
      if (p <= 0) {
        safeSkip = { status: "safe", text: "0% target — any misses safe" };
      } else if (p >= 1) {
        safeSkip = weightedAtt >= weightedTot
          ? { status: "safe", text: "Can skip 0 (100% target)" }
          : { status: "danger", text: "100% target unreachable" };
      } else if (pct >= target) {
        const canMiss = Math.max(0, Math.floor(weightedAtt / p - weightedTot + 1e-9));
        safeSkip = {
          status: canMiss > 0 ? "safe" : "warn",
          text: canMiss > 0 ? `Safe to skip ${canMiss} ${unitLabel}` : "At threshold — skip 0"
        };
      } else {
        const needAttend = Math.max(1, Math.ceil((p * weightedTot - weightedAtt) / (1 - p) - 1e-9));
        safeSkip = {
          status: "danger",
          text: `Attend ${needAttend} next to hit ${target}%`
        };
      }
    }

    return { weightedAtt, weightedTot, rawAtt, rawTot, hasData, pct, risk, safeSkip };
  }

  function computeSemesterOverview(user) {
    let totalWeightedAtt = 0;
    let totalWeightedTot = 0;
    let totalRawAtt = 0;
    let totalRawTot = 0;
    let safeCount = 0;
    let warnCount = 0;
    let dangerCount = 0;

    const subjectMetrics = new Map();
    for (const sub of user.semesterData.subjects) {
      const m = computeSubjectMetrics(sub);
      subjectMetrics.set(sub.id, m);
      totalWeightedAtt += m.weightedAtt;
      totalWeightedTot += m.weightedTot;
      totalRawAtt += m.rawAtt;
      totalRawTot += m.rawTot;
      if (m.risk.key === "safe") safeCount++;
      else if (m.risk.key === "warn") warnCount++;
      else if (m.risk.key === "danger") dangerCount++;
    }

    const overallPct = totalWeightedTot > 0 ? (totalWeightedAtt / totalWeightedTot) * 100 : null;
    return {
      subjectMetrics,
      overallPct,
      totalWeightedAtt,
      totalWeightedTot,
      totalRawAtt,
      totalRawTot,
      safeCount,
      warnCount,
      dangerCount
    };
  }

  /* ==================== Inline Editors ==================== */
  function startInlineTextInput(targetSpan, currentValue, placeholder, onCommit) {
    const input = document.createElement("input");
    input.type = "text";
    input.className = "inline-text-input";
    input.value = currentValue;
    input.placeholder = placeholder;
    input.size = Math.max(10, Math.min(34, (currentValue || placeholder).length + 2));

    let finished = false;
    const finish = (commit) => {
      if (finished) return;
      finished = true;
      const nextVal = input.value.trim();
      if (commit && nextVal && nextVal !== currentValue) {
        onCommit(nextVal);
      } else {
        renderApp();
      }
    };

    input.addEventListener("keydown", (ke) => {
      if (ke.key === "Enter") {
        ke.preventDefault();
        finish(true);
      } else if (ke.key === "Escape") {
        ke.preventDefault();
        finish(false);
      }
    });
    input.addEventListener("blur", () => finish(true));

    targetSpan.replaceWith(input);
    input.focus();
    input.select();
  }

  function createInlineText(value, placeholder, onCommit, extraClass = "") {
    const span = document.createElement("span");
    span.className = `inline-text ${extraClass}`.trim();
    span.textContent = value || placeholder;
    span.title = "Click to edit inline";

    span.addEventListener("click", (e) => {
      e.stopPropagation();
      startInlineTextInput(span, value, placeholder, onCommit);
    });

    return span;
  }

  function createNumericStepper({
    value,
    min = 0,
    max = 9999,
    step = 1,
    decimals = 0,
    ariaLabel = "Numeric value",
    onCommit
  }) {
    const wrap = document.createElement("div");
    wrap.className = "stepper";

    const decBtn = document.createElement("button");
    decBtn.type = "button";
    decBtn.className = "step-btn";
    decBtn.textContent = "−";
    decBtn.setAttribute("aria-label", `Decrease ${ariaLabel}`);
    decBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      onCommit(roundTo(clamp(Number(value) - step, min, max), decimals));
    });

    const input = document.createElement("input");
    input.type = "number";
    input.className = "inline-num-input";
    input.value = decimals > 0 ? Number(value).toFixed(decimals) : String(value);
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.setAttribute("aria-label", ariaLabel);

    input.addEventListener("click", (e) => e.stopPropagation());
    input.addEventListener("change", () => {
      const parsed = parseFloat(input.value);
      const next = Number.isNaN(parsed) ? value : roundTo(clamp(parsed, min, max), decimals);
      onCommit(next);
    });
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") input.blur();
    });

    const incBtn = document.createElement("button");
    incBtn.type = "button";
    incBtn.className = "step-btn";
    incBtn.textContent = "+";
    incBtn.setAttribute("aria-label", `Increase ${ariaLabel}`);
    incBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      onCommit(roundTo(clamp(Number(value) + step, min, max), decimals));
    });

    wrap.append(decBtn, input, incBtn);
    return wrap;
  }

  /* ==================== Drag and Drop ==================== */
  function reorderArray(arr, fromId, toId) {
    const fromIdx = arr.findIndex((item) => (typeof item === "string" ? item : item.id) === fromId);
    const toIdx = arr.findIndex((item) => (typeof item === "string" ? item : item.id) === toId);
    if (fromIdx === -1 || toIdx === -1 || fromIdx === toIdx) return false;
    const [moved] = arr.splice(fromIdx, 1);
    arr.splice(toIdx, 0, moved);
    return true;
  }

  function shiftItem(arr, id, delta) {
    const idx = arr.findIndex((item) => (typeof item === "string" ? item : item.id) === id);
    const nextIdx = idx + delta;
    if (idx === -1 || nextIdx < 0 || nextIdx >= arr.length) return;
    const [moved] = arr.splice(idx, 1);
    arr.splice(nextIdx, 0, moved);
  }

  function attachDraggable(el, kind, id, handleEl) {
    el.draggable = false;

    handleEl.addEventListener("mousedown", () => {
      activeDragKind = kind;
      el.draggable = true;
    });

    handleEl.addEventListener("mouseup", () => {
      if (!dragPayload) {
        activeDragKind = null;
        el.draggable = false;
      }
    });

    el.addEventListener("dragstart", (e) => {
      if (activeDragKind !== kind) {
        if (kind === "section" && dragPayload?.kind === "subject") return;
        e.preventDefault();
        return;
      }
      e.stopPropagation();
      dragPayload = { kind, id };
      el.classList.add("dragging");
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", `${kind}:${id}`);
      }
    });

    el.addEventListener("dragend", () => {
      activeDragKind = null;
      dragPayload = null;
      el.draggable = false;
      el.classList.remove("dragging");
      document.querySelectorAll(".drag-over").forEach((n) => n.classList.remove("drag-over"));
    });

    el.addEventListener("dragover", (e) => {
      if (!dragPayload || dragPayload.kind !== kind || dragPayload.id === id) return;
      e.preventDefault();
      e.stopPropagation();
      el.classList.add("drag-over");
    });

    el.addEventListener("dragleave", () => el.classList.remove("drag-over"));

    el.addEventListener("drop", (e) => {
      if (!dragPayload || dragPayload.kind !== kind || dragPayload.id === id) return;
      e.preventDefault();
      e.stopPropagation();
      el.classList.remove("drag-over");
      const sourceId = dragPayload.id;
      dragPayload = null;
      activeDragKind = null;

      mutateUser((u) => {
        if (kind === "section") reorderArray(u.ui.sectionOrder, sourceId, id);
        else if (kind === "subject") reorderArray(u.semesterData.subjects, sourceId, id);
      });
    });
  }

  /* ==================== Section Builders ==================== */
  function buildSectionShell(sectionKey, titleElOrText, extraActions = []) {
    const section = document.createElement("section");
    section.className = "dashboard-section";
    section.dataset.section = sectionKey;

    const header = document.createElement("div");
    header.className = "section-header";

    const titleRow = document.createElement("div");
    titleRow.className = "section-title-row";

    const handle = document.createElement("span");
    handle.className = "drag-handle";
    handle.title = "Drag section to reorder";
    handle.textContent = "⋮⋮";

    const h2 = document.createElement("h2");
    h2.className = "section-title";
    if (typeof titleElOrText === "string") {
      h2.textContent = titleElOrText;
    } else {
      h2.appendChild(titleElOrText);
    }

    titleRow.append(handle, h2);

    const actions = document.createElement("div");
    actions.className = "section-actions";
    for (const act of extraActions) actions.appendChild(act);

    const arrows = document.createElement("div");
    arrows.className = "reorder-arrows";

    const upBtn = document.createElement("button");
    upBtn.type = "button";
    upBtn.className = "icon-btn icon-btn-sm";
    upBtn.textContent = "↑";
    upBtn.title = "Move section up";
    upBtn.addEventListener("click", () => {
      mutateUser((u) => shiftItem(u.ui.sectionOrder, sectionKey, -1));
    });

    const downBtn = document.createElement("button");
    downBtn.type = "button";
    downBtn.className = "icon-btn icon-btn-sm";
    downBtn.textContent = "↓";
    downBtn.title = "Move section down";
    downBtn.addEventListener("click", () => {
      mutateUser((u) => shiftItem(u.ui.sectionOrder, sectionKey, 1));
    });

    arrows.append(upBtn, downBtn);
    actions.appendChild(arrows);

    header.append(titleRow, actions);
    section.appendChild(header);

    attachDraggable(section, "section", sectionKey, handle);
    return section;
  }

  function renderSemesterOverviewSection(user, overview) {
    if (!user.ui.modules.semesterOverview && !user.ui.editMode) return null;

    const section = buildSectionShell("overview", "Semester Overview");
    if (!user.ui.modules.semesterOverview) {
      const hiddenCard = document.createElement("div");
      hiddenCard.className = "card";
      hiddenCard.innerHTML = `<span class="overview-sub">Semester Overview is hidden. Enable <strong>Semester Overview</strong> in Customize UI to show it.</span>`;
      section.appendChild(hiddenCard);
      return section;
    }

    const grid = document.createElement("div");
    grid.className = "overview-grid";

    const attStr = overview.overallPct !== null ? `${overview.overallPct.toFixed(1)}%` : "—";
    const pdfCount = sessionState.crBoard.notes.filter((n) => n.pdfId || n.linkUrl).length;
    const crLabel = sessionState.crBoard.currentCr
      ? `${sessionState.crBoard.currentCr.name} (${sessionState.crBoard.currentCr.rollNo})`
      : "Not assigned yet";

    const cards = [
      {
        kicker: "Overall Attendance",
        val: attStr,
        sub: `${overview.totalRawAtt} / ${overview.totalRawTot} sessions attended`
      },
      {
        kicker: "Subjects Standing",
        val: `${overview.safeCount} / ${user.semesterData.subjects.length}`,
        sub: user.ui.modules.riskBadges
          ? `${overview.safeCount} Safe • ${overview.warnCount} Caution • ${overview.dangerCount} At Risk`
          : `${user.semesterData.subjects.length} active subjects`
      },
      {
        kicker: "Your Account",
        val: user.rollNo,
        sub: `${user.department} • ${user.role === "cr" ? "Sole Class Rep" : "Student"}`
      },
      {
        kicker: "Class Rep Notes",
        val: `${sessionState.crBoard.notes.length}`,
        sub: `CR: ${crLabel} • ${pdfCount} attachments`
      }
    ];

    for (const c of cards) {
      const el = document.createElement("div");
      el.className = "card overview-card";
      el.innerHTML = `
        <span class="overview-kicker"></span>
        <span class="overview-val"></span>
        <span class="overview-sub"></span>
      `;
      el.querySelector(".overview-kicker").textContent = c.kicker;
      el.querySelector(".overview-val").textContent = c.val;
      el.querySelector(".overview-sub").textContent = c.sub;
      grid.appendChild(el);
    }

    section.appendChild(grid);
    return section;
  }

  /* ==================== Quick Attendance Punch ==================== */
  function punchAttendance(subId, isPresent) {
    const user = sessionState.user;
    if (!user) return;
    const sub = user.semesterData.subjects.find((x) => x.id === subId);
    if (!sub || sub.sessions.length === 0) {
      showToast("Add a session type to this subject first.", "error");
      return;
    }

    const ses = sub.sessions[0];
    const prevAtt = ses.attended;
    const prevTot = ses.total;
    const beforeMetrics = computeSubjectMetrics(sub);

    mutateUser((u) => {
      const targetSub = u.semesterData.subjects.find((x) => x.id === subId);
      const targetSes = targetSub?.sessions[0];
      if (!targetSes) return;
      targetSes.total += 1;
      if (isPresent) targetSes.attended += 1;
    });

    const updatedSub = sessionState.user.semesterData.subjects.find((x) => x.id === subId);
    const afterMetrics = computeSubjectMetrics(updatedSub);

    const recovered = beforeMetrics.risk.key !== "safe" && afterMetrics.risk.key === "safe";
    const msg = recovered
      ? `${sub.code}: Back to Safe (${afterMetrics.pct.toFixed(1)}%)!`
      : `${sub.code} (${ses.type}): Marked ${isPresent ? "Present" : "Absent"}`;

    showToast(msg, isPresent ? "success" : "info", () => {
      mutateUser((u) => {
        const targetSub = u.semesterData.subjects.find((x) => x.id === subId);
        const targetSes = targetSub?.sessions[0];
        if (!targetSes) return;
        targetSes.attended = prevAtt;
        targetSes.total = prevTot;
      });
    });
  }

  /* ==================== Subjects Section ==================== */
  function renderSubjectsSection(user, overview) {
    const addSubBtn = document.createElement("button");
    addSubBtn.type = "button";
    addSubBtn.className = "btn btn-primary btn-sm";
    addSubBtn.textContent = "+ Add Subject";
    addSubBtn.addEventListener("click", () => {
      mutateUser((u) => {
        const idx = u.semesterData.subjects.length;
        u.semesterData.subjects.push({
          id: uid("sub"),
          name: "Custom Subject",
          code: `SUB${idx + 101}`,
          instructor: "Instructor Name",
          color: SUBJECT_COLORS[idx % SUBJECT_COLORS.length],
          targetPct: u.defaultTargetPct ?? 75,
          sessions: [{ id: uid("ses"), type: "Lecture", weight: 1, attended: 0, total: 0 }]
        });
      });
      showToast("Added new customizable subject.", "success");
    });

    const section = buildSectionShell(
      "subjects",
      `Subjects & Attendance (${user.semesterData.subjects.length})`,
      [addSubBtn]
    );

    const toolbar = document.createElement("div");
    toolbar.className = "toolbar-strip";

    const pills = document.createElement("div");
    pills.className = "filter-pills";
    const filterOpts = [
      { id: "all", label: "All" },
      { id: "safe", label: "Safe" },
      { id: "warn", label: "Caution" },
      { id: "danger", label: "At Risk" }
    ];
    for (const opt of filterOpts) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `filter-pill ${subjectFilter === opt.id ? "active" : ""}`.trim();
      btn.textContent = opt.label;
      btn.addEventListener("click", () => {
        subjectFilter = opt.id;
        renderApp();
      });
      pills.appendChild(btn);
    }

    const search = document.createElement("input");
    search.type = "search";
    search.className = "search-input";
    search.placeholder = "Filter subjects or prof...";
    search.value = subjectSearch;
    search.addEventListener("input", () => {
      subjectSearch = search.value;
      renderSubjectsOnly();
    });

    toolbar.append(pills, search);
    section.appendChild(toolbar);

    const container = document.createElement("div");
    container.id = "subjects-container";
    container.className = "subjects-container";
    container.setAttribute("data-layout", user.ui.layoutView);

    populateSubjectsContainer(container, user, overview);
    section.appendChild(container);
    return section;
  }

  function renderSubjectsOnly() {
    const user = sessionState.user;
    const container = document.getElementById("subjects-container");
    if (!user || !container) return;
    const overview = computeSemesterOverview(user);
    container.replaceChildren();
    populateSubjectsContainer(container, user, overview);
  }

  function populateSubjectsContainer(container, user, overview) {
    const q = subjectSearch.trim().toLowerCase();
    const filtered = user.semesterData.subjects.filter((sub) => {
      const m = overview.subjectMetrics.get(sub.id);
      if (subjectFilter !== "all" && m.risk.key !== subjectFilter) return false;
      if (q) {
        const hay = `${sub.name} ${sub.code} ${sub.instructor}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (filtered.length === 0) {
      const empty = document.createElement("div");
      empty.className = "card";
      empty.innerHTML = `<span class="overview-sub">No matching subjects. Click <strong>+ Add Subject</strong> or clear your filter.</span>`;
      container.appendChild(empty);
      return;
    }

    const ringRadius = 23;
    const ringCircumference = 2 * Math.PI * ringRadius;

    for (const sub of filtered) {
      const m = overview.subjectMetrics.get(sub.id);
      const card = document.createElement("article");
      card.className = "card subject-card";
      card.style.setProperty("--sub-color", sub.color || user.ui.accentColor);

      const ribbon = document.createElement("div");
      ribbon.className = "subject-ribbon";
      card.appendChild(ribbon);

      const top = document.createElement("div");
      top.className = "subject-top";

      const identity = document.createElement("div");
      identity.className = "subject-identity";

      const titleLine = document.createElement("div");
      titleLine.className = "subject-title-line";

      const dragHandle = document.createElement("span");
      dragHandle.className = "drag-handle";
      dragHandle.title = "Drag subject card to reorder";
      dragHandle.textContent = "⋮⋮";

      const commitName = (next) => {
        mutateUser((u) => {
          const target = u.semesterData.subjects.find((x) => x.id === sub.id);
          if (target) target.name = next;
        });
      };

      const nameEl = createInlineText(sub.name, "Subject Name", commitName, "subject-name");

      // Dedicated Edit Icon on EVERY subject card to edit subject name anytime
      const editNameBtn = document.createElement("button");
      editNameBtn.type = "button";
      editNameBtn.className = "subject-edit-btn";
      editNameBtn.title = `Edit "${sub.name}" name`;
      editNameBtn.setAttribute("aria-label", `Edit subject name for ${sub.name}`);
      editNameBtn.innerHTML = `
        <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M12 20h9"/>
          <path d="M16.5 3.5a2.121 2.121 0 1 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/>
        </svg>
      `;
      editNameBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        startInlineTextInput(nameEl, sub.name, "Subject Name", commitName);
      });

      const codeEl = createInlineText(sub.code, "CODE", (next) => {
        mutateUser((u) => {
          const target = u.semesterData.subjects.find((x) => x.id === sub.id);
          if (target) target.code = next;
        });
      }, "subject-code");

      titleLine.append(dragHandle, nameEl, editNameBtn, codeEl);

      const metaRow = document.createElement("div");
      metaRow.className = "subject-meta-row";

      const profChip = document.createElement("span");
      profChip.className = "meta-chip";
      profChip.append("Prof: ");
      profChip.appendChild(createInlineText(sub.instructor || "TBA", "Instructor", (next) => {
        mutateUser((u) => {
          const target = u.semesterData.subjects.find((x) => x.id === sub.id);
          if (target) target.instructor = next;
        });
      }));

      const targetChip = document.createElement("span");
      targetChip.className = "meta-chip";
      targetChip.append("Target % ");
      targetChip.appendChild(createNumericStepper({
        value: sub.targetPct,
        min: 0,
        max: 100,
        step: 1,
        ariaLabel: `${sub.name} target percentage`,
        onCommit: (v) => mutateUser((u) => {
          const target = u.semesterData.subjects.find((x) => x.id === sub.id);
          if (target) target.targetPct = v;
        })
      }));

      metaRow.append(profChip, targetChip);
      identity.append(titleLine, metaRow);

      const rightBadges = document.createElement("div");
      rightBadges.className = "subject-right-badges";

      if (user.ui.modules.riskBadges) {
        const rBadge = document.createElement("span");
        rBadge.className = `badge ${m.risk.cls}`;
        rBadge.textContent = m.risk.label;
        rightBadges.appendChild(rBadge);
      }

      const arrows = document.createElement("div");
      arrows.className = "reorder-arrows";
      const prevBtn = document.createElement("button");
      prevBtn.type = "button";
      prevBtn.className = "icon-btn icon-btn-sm";
      prevBtn.textContent = "←";
      prevBtn.title = "Move subject earlier";
      prevBtn.addEventListener("click", () => mutateUser((u) => shiftItem(u.semesterData.subjects, sub.id, -1)));

      const nextBtn = document.createElement("button");
      nextBtn.type = "button";
      nextBtn.className = "icon-btn icon-btn-sm";
      nextBtn.textContent = "→";
      nextBtn.title = "Move subject later";
      nextBtn.addEventListener("click", () => mutateUser((u) => shiftItem(u.semesterData.subjects, sub.id, 1)));
      arrows.append(prevBtn, nextBtn);

      const delSubBtn = document.createElement("button");
      delSubBtn.type = "button";
      delSubBtn.className = "icon-btn icon-btn-sm icon-btn-danger edit-only";
      delSubBtn.title = "Delete subject";
      delSubBtn.innerHTML = "&times;";
      delSubBtn.addEventListener("click", () => {
        mutateUser((u) => {
          u.semesterData.subjects = u.semesterData.subjects.filter((x) => x.id !== sub.id);
        });
        showToast(`Deleted ${sub.name}.`);
      });

      rightBadges.append(arrows, delSubBtn);
      top.append(identity, rightBadges);

      // Interactive Ring + Quick Punch Row
      const pulseRow = document.createElement("div");
      pulseRow.className = "subject-pulse-row";

      const pulseLeft = document.createElement("div");
      pulseLeft.className = "pulse-left";

      const pctClamped = m.hasData ? clamp(m.pct, 0, 100) : 0;
      const dashOffset = ringCircumference * (1 - pctClamped / 100);
      const ringWrap = document.createElement("div");
      ringWrap.className = "att-ring-wrap";
      ringWrap.innerHTML = `
        <svg class="att-ring-svg" width="58" height="58" viewBox="0 0 58 58">
          <circle class="att-ring-bg" cx="29" cy="29" r="${ringRadius}"></circle>
          <circle class="att-ring-fill" cx="29" cy="29" r="${ringRadius}"
            stroke="${m.risk.color}"
            stroke-dasharray="${ringCircumference.toFixed(2)}"
            stroke-dashoffset="${dashOffset.toFixed(2)}"></circle>
        </svg>
        <span class="att-ring-text">${m.hasData ? `${Math.round(m.pct)}%` : "—"}</span>
      `;

      const pulseInfo = document.createElement("div");
      pulseInfo.className = "pulse-info";

      if (user.ui.modules.safeToSkip) {
        const skipPill = document.createElement("span");
        const pillCls = m.safeSkip.status === "safe"
          ? "badge-safe"
          : m.safeSkip.status === "warn"
            ? "badge-warn"
            : m.safeSkip.status === "danger"
              ? "badge-danger"
              : "badge-neutral";
        skipPill.className = `safe-skip-pill ${pillCls}`;
        skipPill.textContent = m.safeSkip.text;
        pulseInfo.appendChild(skipPill);
      }

      const subText = document.createElement("span");
      subText.className = "pulse-subtext";
      subText.textContent = m.hasData
        ? `${m.pct.toFixed(1)}% weighted (${m.rawAtt}/${m.rawTot} sessions)`
        : "No sessions logged yet";
      pulseInfo.appendChild(subText);

      pulseLeft.append(ringWrap, pulseInfo);

      const punchBtns = document.createElement("div");
      punchBtns.className = "quick-punch-btns";
      const firstSesName = sub.sessions[0]?.type || "Class";

      const presBtn = document.createElement("button");
      presBtn.type = "button";
      presBtn.className = "punch-btn punch-present";
      presBtn.textContent = "+ Present";
      presBtn.title = `Mark +1 Present for ${firstSesName}`;
      presBtn.addEventListener("click", () => punchAttendance(sub.id, true));

      const absBtn = document.createElement("button");
      absBtn.type = "button";
      absBtn.className = "punch-btn punch-absent";
      absBtn.textContent = "+ Absent";
      absBtn.title = `Mark +1 Absent for ${firstSesName}`;
      absBtn.addEventListener("click", () => punchAttendance(sub.id, false));

      punchBtns.append(presBtn, absBtn);
      pulseRow.append(pulseLeft, punchBtns);

      // Sessions
      const sesList = document.createElement("div");
      sesList.className = "sessions-list";

      for (const ses of sub.sessions) {
        const row = document.createElement("div");
        row.className = "session-row";

        const left = document.createElement("div");
        left.className = "session-left";

        const sesTypeEl = createInlineText(ses.type, "Session Type", (next) => {
          mutateUser((u) => {
            const targetSub = u.semesterData.subjects.find((x) => x.id === sub.id);
            const targetSes = targetSub?.sessions.find((y) => y.id === ses.id);
            if (targetSes) targetSes.type = next;
          });
        }, "session-type-name");

        const weightTag = document.createElement("span");
        weightTag.className = "weight-tag";
        weightTag.append("Wt ");
        weightTag.appendChild(createNumericStepper({
          value: ses.weight,
          min: 0,
          max: 10,
          step: 0.5,
          decimals: ses.weight % 1 === 0 ? 0 : 1,
          ariaLabel: `${ses.type} weight`,
          onCommit: (v) => mutateUser((u) => {
            const targetSub = u.semesterData.subjects.find((x) => x.id === sub.id);
            const targetSes = targetSub?.sessions.find((y) => y.id === ses.id);
            if (targetSes) targetSes.weight = v;
          })
        }));

        left.append(sesTypeEl, weightTag);

        const controls = document.createElement("div");
        controls.className = "session-controls";

        const attGroup = document.createElement("div");
        attGroup.className = "count-group";
        attGroup.innerHTML = `<span class="count-label">Att</span>`;
        attGroup.appendChild(createNumericStepper({
          value: ses.attended,
          min: 0,
          max: 999,
          step: 1,
          ariaLabel: `${sub.name} ${ses.type} attended`,
          onCommit: (v) => mutateUser((u) => {
            const targetSub = u.semesterData.subjects.find((x) => x.id === sub.id);
            const targetSes = targetSub?.sessions.find((y) => y.id === ses.id);
            if (targetSes) {
              targetSes.attended = v;
              if (targetSes.total < v) targetSes.total = v;
            }
          })
        }));

        const totGroup = document.createElement("div");
        totGroup.className = "count-group";
        totGroup.innerHTML = `<span class="count-label">Tot</span>`;
        totGroup.appendChild(createNumericStepper({
          value: ses.total,
          min: 0,
          max: 999,
          step: 1,
          ariaLabel: `${sub.name} ${ses.type} total`,
          onCommit: (v) => mutateUser((u) => {
            const targetSub = u.semesterData.subjects.find((x) => x.id === sub.id);
            const targetSes = targetSub?.sessions.find((y) => y.id === ses.id);
            if (targetSes) {
              targetSes.total = v;
              if (targetSes.attended > v) targetSes.attended = v;
            }
          })
        }));

        const delSesBtn = document.createElement("button");
        delSesBtn.type = "button";
        delSesBtn.className = "icon-btn icon-btn-sm icon-btn-danger edit-only";
        delSesBtn.title = "Delete session type";
        delSesBtn.innerHTML = "&times;";
        delSesBtn.addEventListener("click", () => {
          mutateUser((u) => {
            const targetSub = u.semesterData.subjects.find((x) => x.id === sub.id);
            if (targetSub) {
              targetSub.sessions = targetSub.sessions.filter((y) => y.id !== ses.id);
            }
          });
        });

        controls.append(attGroup, totGroup, delSesBtn);
        row.append(left, controls);
        sesList.appendChild(row);
      }

      const footer = document.createElement("div");
      footer.className = "subject-footer-actions edit-only";

      const addSesBtn = document.createElement("button");
      addSesBtn.type = "button";
      addSesBtn.className = "btn btn-ghost btn-xs";
      addSesBtn.textContent = "+ Add Session Type";
      addSesBtn.addEventListener("click", () => {
        mutateUser((u) => {
          const targetSub = u.semesterData.subjects.find((x) => x.id === sub.id);
          if (targetSub) {
            targetSub.sessions.push({ id: uid("ses"), type: "Lab", weight: 1, attended: 0, total: 0 });
          }
        });
      });

      const colorWrap = document.createElement("label");
      colorWrap.className = "control-label";
      colorWrap.style.fontSize = "0.74rem";
      colorWrap.append("Ribbon ");
      const colorPick = document.createElement("input");
      colorPick.type = "color";
      colorPick.className = "sub-color-input";
      colorPick.value = sub.color || user.ui.accentColor;
      colorPick.addEventListener("change", () => {
        mutateUser((u) => {
          const targetSub = u.semesterData.subjects.find((x) => x.id === sub.id);
          if (targetSub) targetSub.color = colorPick.value;
        });
      });
      colorWrap.appendChild(colorPick);

      footer.append(addSesBtn, colorWrap);

      card.append(top, pulseRow, sesList, footer);
      attachDraggable(card, "subject", sub.id, dragHandle);
      container.appendChild(card);
    }
  }

  /* ==================== Class Rep Notes & PDFs Board ==================== */
  function renderCrBoardSection(user) {
    if (!user.ui.modules.crBoard && !user.ui.editMode) return null;

    const canRename = user.role === "cr";
    const boardTitleEl = canRename
      ? createInlineText(sessionState.crBoard.title, "Class Rep Board Title", async (next) => {
          try {
            const res = await apiFetch("/api/cr/title", { method: "PATCH", json: { title: next } });
            sessionState.crBoard = res.crBoard;
            renderApp();
          } catch (err) {
            showToast(err.message, "error");
            renderApp();
          }
        })
      : sessionState.crBoard.title;

    const crInfo = sessionState.crBoard.currentCr;
    const roleChip = document.createElement("span");
    roleChip.className = `badge ${user.role === "cr" ? "badge-safe" : "badge-neutral"}`;
    roleChip.textContent = user.role === "cr"
      ? "You are the Sole Class Rep"
      : crInfo
        ? `Sole CR: ${crInfo.name} (${crInfo.rollNo})`
        : "No Class Rep Assigned Yet";

    const section = buildSectionShell("crBoard", boardTitleEl, [roleChip]);

    if (!user.ui.modules.crBoard) {
      const hiddenCard = document.createElement("div");
      hiddenCard.className = "card";
      hiddenCard.innerHTML = `<span class="overview-sub">CR Notes &amp; PDFs is hidden. Check <strong>CR Notes &amp; PDFs</strong> in Customize UI to show it.</span>`;
      section.appendChild(hiddenCard);
      return section;
    }

    const card = document.createElement("div");
    card.className = "card cr-hub-card";

    if (user.role === "cr") {
      card.appendChild(buildCrComposer(user));
    } else {
      const notice = document.createElement("div");
      notice.className = "toolbar-strip";
      const txt = document.createElement("span");
      txt.className = "overview-sub";
      txt.textContent = "Only the designated Class Representative can upload PDFs or post notices here.";
      notice.appendChild(txt);
      card.appendChild(notice);
    }

    // Filter & Search
    const toolbar = document.createElement("div");
    toolbar.className = "toolbar-strip";

    const tagSet = new Set(["All", "Pinned", "PDFs"]);
    for (const n of sessionState.crBoard.notes) {
      if (n.subjectTag) tagSet.add(n.subjectTag);
    }

    const pills = document.createElement("div");
    pills.className = "filter-pills";
    for (const tag of tagSet) {
      const key = tag.toLowerCase();
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `filter-pill ${noteFilter === key ? "active" : ""}`.trim();
      btn.textContent = tag;
      btn.addEventListener("click", () => {
        noteFilter = key;
        renderApp();
      });
      pills.appendChild(btn);
    }

    const search = document.createElement("input");
    search.type = "search";
    search.className = "search-input";
    search.placeholder = "Search notes or PDFs...";
    search.value = noteSearch;
    search.addEventListener("input", () => {
      noteSearch = search.value;
      renderNotesGridOnly();
    });

    toolbar.append(pills, search);
    card.appendChild(toolbar);

    const grid = document.createElement("div");
    grid.id = "cr-notes-grid";
    grid.className = "notes-grid";
    populateNotesGrid(grid, user);

    card.appendChild(grid);
    section.appendChild(card);
    return section;
  }

  function buildCrComposer(user) {
    const form = document.createElement("form");
    form.className = "cr-composer";

    const topRow = document.createElement("div");
    topRow.className = "cr-composer-top";

    const titleIn = document.createElement("input");
    titleIn.type = "text";
    titleIn.className = "field-input";
    titleIn.placeholder = "Note / PDF headline (e.g. Unit 4 Lecture Slides)";
    titleIn.required = true;

    const tagIn = document.createElement("input");
    tagIn.type = "text";
    tagIn.className = "field-input";
    tagIn.placeholder = "Subject tag (e.g. CS301 or General)";
    tagIn.setAttribute("list", "cr-subject-tags");

    const datalist = document.createElement("datalist");
    datalist.id = "cr-subject-tags";
    const genOpt = document.createElement("option");
    genOpt.value = "General";
    datalist.appendChild(genOpt);
    for (const sub of user.semesterData.subjects) {
      const opt = document.createElement("option");
      opt.value = sub.code || sub.name;
      datalist.appendChild(opt);
    }

    const pinLabel = document.createElement("label");
    pinLabel.className = "toggle-check";
    const pinChk = document.createElement("input");
    pinChk.type = "checkbox";
    pinLabel.append(pinChk, document.createTextNode("Pin"));

    topRow.append(titleIn, tagIn, datalist, pinLabel);

    const bodyIn = document.createElement("textarea");
    bodyIn.className = "field-textarea";
    bodyIn.rows = 2;
    bodyIn.placeholder = "Write key instructions, exam dates, or study notes for the class...";

    const linkIn = document.createElement("input");
    linkIn.type = "url";
    linkIn.className = "field-input";
    linkIn.placeholder = "Optional external PDF / Drive link (https://...)";

    const dropZone = document.createElement("div");
    dropZone.className = "file-drop-zone";
    const dropLabel = document.createElement("span");
    dropLabel.className = "file-drop-label";
    dropLabel.textContent = pendingPdfFile
      ? `Attached PDF: ${pendingPdfFile.name} (${formatBytes(pendingPdfFile.size)})`
      : "Drop a PDF file here, or click Choose PDF (max 15 MB)";

    const fileInput = document.createElement("input");
    fileInput.type = "file";
    fileInput.accept = "application/pdf,.pdf";
    fileInput.hidden = true;

    const dropBtns = document.createElement("div");
    dropBtns.className = "pdf-actions";
    const chooseBtn = document.createElement("button");
    chooseBtn.type = "button";
    chooseBtn.className = "btn btn-secondary btn-xs";
    chooseBtn.textContent = pendingPdfFile ? "Change PDF" : "Choose PDF";
    chooseBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      fileInput.click();
    });

    const clearPdfBtn = document.createElement("button");
    clearPdfBtn.type = "button";
    clearPdfBtn.className = "btn btn-ghost btn-xs";
    clearPdfBtn.textContent = "Clear";
    clearPdfBtn.hidden = !pendingPdfFile;
    clearPdfBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      pendingPdfFile = null;
      fileInput.value = "";
      dropLabel.textContent = "Drop a PDF file here, or click Choose PDF (max 15 MB)";
      chooseBtn.textContent = "Choose PDF";
      clearPdfBtn.hidden = true;
    });

    dropBtns.append(chooseBtn, clearPdfBtn);
    dropZone.append(dropLabel, dropBtns, fileInput);

    const acceptPdf = (file) => {
      if (!file) return;
      if (file.type && file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf")) {
        showToast("Please select a .pdf file.", "error");
        return;
      }
      pendingPdfFile = file;
      dropLabel.textContent = `Attached PDF: ${file.name} (${formatBytes(file.size)})`;
      chooseBtn.textContent = "Change PDF";
      clearPdfBtn.hidden = false;
    };

    dropZone.addEventListener("click", () => fileInput.click());
    fileInput.addEventListener("change", () => acceptPdf(fileInput.files?.[0]));
    dropZone.addEventListener("dragover", (e) => {
      e.preventDefault();
      dropZone.classList.add("drag-active");
    });
    dropZone.addEventListener("dragleave", () => dropZone.classList.remove("drag-active"));
    dropZone.addEventListener("drop", (e) => {
      e.preventDefault();
      dropZone.classList.remove("drag-active");
      acceptPdf(e.dataTransfer?.files?.[0]);
    });

    const submitRow = document.createElement("div");
    submitRow.style.display = "flex";
    submitRow.style.justifyContent = "flex-end";
    const postBtn = document.createElement("button");
    postBtn.type = "submit";
    postBtn.className = "btn btn-primary btn-sm";
    postBtn.textContent = "Post to Class Board";
    submitRow.appendChild(postBtn);

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const title = titleIn.value.trim();
      if (!title) return;
      postBtn.disabled = true;
      postBtn.textContent = "Uploading...";

      try {
        let pdfId = null;
        let pdfName = "";
        let pdfSize = 0;

        if (pendingPdfFile) {
          const uploaded = await apiFetch("/api/cr/pdfs", {
            method: "POST",
            headers: {
              "Content-Type": "application/pdf",
              "X-File-Name": encodeURIComponent(pendingPdfFile.name)
            },
            body: pendingPdfFile
          });
          pdfId = uploaded.pdfId;
          pdfName = decodeURIComponent(uploaded.pdfName);
          pdfSize = uploaded.pdfSize;
          pendingPdfFile = null;
        }

        const res = await apiFetch("/api/cr/notes", {
          method: "POST",
          json: {
            title,
            subjectTag: tagIn.value.trim() || "General",
            body: bodyIn.value.trim(),
            pinned: pinChk.checked,
            linkUrl: linkIn.value.trim(),
            pdfId,
            pdfName,
            pdfSize
          }
        });
        sessionState.crBoard = res.crBoard;
        renderApp();
        showToast("Posted note to Class Rep Board.", "success");
      } catch (err) {
        showToast(err.message, "error");
        postBtn.disabled = false;
        postBtn.textContent = "Post to Class Board";
      }
    });

    form.append(topRow, bodyIn, linkIn, dropZone, submitRow);
    return form;
  }

  function renderNotesGridOnly() {
    const user = sessionState.user;
    const grid = document.getElementById("cr-notes-grid");
    if (!user || !grid) return;
    grid.replaceChildren();
    populateNotesGrid(grid, user);
  }

  function populateNotesGrid(grid, user) {
    const q = noteSearch.trim().toLowerCase();
    const filtered = sessionState.crBoard.notes.filter((n) => {
      if (noteFilter === "pinned" && !n.pinned) return false;
      if (noteFilter === "pdfs" && !n.pdfId && !n.linkUrl) return false;
      if (!["all", "pinned", "pdfs"].includes(noteFilter) && n.subjectTag.toLowerCase() !== noteFilter) return false;
      if (q) {
        const hay = `${n.title} ${n.body} ${n.subjectTag} ${n.pdfName}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (filtered.length === 0) {
      const empty = document.createElement("div");
      empty.className = "note-card";
      empty.innerHTML = `<span class="overview-sub">No class notes or PDFs posted yet.</span>`;
      grid.appendChild(empty);
      return;
    }

    for (const note of filtered) {
      const card = document.createElement("article");
      card.className = `note-card ${note.pinned ? "pinned" : ""}`.trim();

      const head = document.createElement("div");
      head.className = "note-head";

      const tags = document.createElement("div");
      tags.className = "note-tags";

      const subTag = document.createElement("span");
      subTag.className = "subject-code";
      subTag.textContent = note.subjectTag || "General";
      tags.appendChild(subTag);

      if (note.pinned) {
        const pinTag = document.createElement("span");
        pinTag.className = "badge badge-warn";
        pinTag.textContent = "Pinned";
        tags.appendChild(pinTag);
      }

      head.appendChild(tags);

      if (user.role === "cr") {
        const crTools = document.createElement("div");
        crTools.className = "pdf-actions";

        const pinBtn = document.createElement("button");
        pinBtn.type = "button";
        pinBtn.className = "btn btn-ghost btn-xs";
        pinBtn.textContent = note.pinned ? "Unpin" : "Pin";
        pinBtn.addEventListener("click", async () => {
          try {
            const res = await apiFetch(`/api/cr/notes/${encodeURIComponent(note.id)}`, {
              method: "PATCH",
              json: { pinned: !note.pinned }
            });
            sessionState.crBoard = res.crBoard;
            renderApp();
          } catch (err) {
            showToast(err.message, "error");
          }
        });
        crTools.appendChild(pinBtn);

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "icon-btn icon-btn-sm icon-btn-danger";
        delBtn.innerHTML = "&times;";
        delBtn.title = "Delete note";
        delBtn.addEventListener("click", async () => {
          try {
            const res = await apiFetch(`/api/cr/notes/${encodeURIComponent(note.id)}`, { method: "DELETE" });
            sessionState.crBoard = res.crBoard;
            renderApp();
            showToast("Removed note.");
          } catch (err) {
            showToast(err.message, "error");
          }
        });

        crTools.appendChild(delBtn);
        head.appendChild(crTools);
      }

      const h3 = document.createElement("h3");
      h3.className = "note-title";
      h3.textContent = note.title;

      card.append(head, h3);

      if (note.body) {
        const bodyP = document.createElement("p");
        bodyP.className = "note-body";
        bodyP.textContent = note.body;
        card.appendChild(bodyP);
      }

      if (note.pdfId) {
        const pdfBar = document.createElement("div");
        pdfBar.className = "pdf-attachment-bar";

        const meta = document.createElement("div");
        meta.className = "pdf-meta";
        meta.innerHTML = `<span class="pdf-badge">PDF</span>`;
        const fname = document.createElement("span");
        fname.className = "pdf-filename";
        fname.textContent = `${note.pdfName} (${formatBytes(note.pdfSize)})`;
        meta.appendChild(fname);

        const acts = document.createElement("div");
        acts.className = "pdf-actions";

        const prevBtn = document.createElement("button");
        prevBtn.type = "button";
        prevBtn.className = "btn btn-secondary btn-xs";
        prevBtn.textContent = "Preview";
        prevBtn.addEventListener("click", () => openPdfPreview(note));

        const dlLink = document.createElement("a");
        dlLink.href = `/api/cr/pdfs/${encodeURIComponent(note.pdfId)}/download`;
        dlLink.className = "btn btn-primary btn-xs";
        dlLink.textContent = "Download";

        acts.append(prevBtn, dlLink);
        pdfBar.append(meta, acts);
        card.appendChild(pdfBar);
      }

      if (note.linkUrl) {
        const linkEl = document.createElement("a");
        linkEl.href = note.linkUrl;
        linkEl.target = "_blank";
        linkEl.rel = "noopener noreferrer";
        linkEl.className = "btn btn-secondary btn-xs";
        linkEl.style.alignSelf = "flex-start";
        linkEl.textContent = "Open Resource Link ↗";
        card.appendChild(linkEl);
      }

      const foot = document.createElement("div");
      foot.className = "note-footer";
      const dateStr = new Date(note.createdAt).toLocaleDateString(undefined, { month: "short", day: "numeric" });
      foot.textContent = `By ${note.authorName} • ${dateStr}`;
      card.appendChild(foot);

      grid.appendChild(card);
    }
  }

  function openPdfPreview(note) {
    const frame = document.createElement("iframe");
    frame.className = "pdf-preview-frame";
    frame.src = `/api/cr/pdfs/${encodeURIComponent(note.pdfId)}`;
    frame.title = note.pdfName;

    const dlLink = document.createElement("a");
    dlLink.href = `/api/cr/pdfs/${encodeURIComponent(note.pdfId)}/download`;
    dlLink.className = "btn btn-primary btn-sm";
    dlLink.textContent = "Download PDF";

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "btn btn-secondary btn-sm";
    closeBtn.textContent = "Close";
    closeBtn.addEventListener("click", closeModal);

    openModal({
      title: note.pdfName || note.title,
      bodyEl: frame,
      actions: [dlLink, closeBtn],
      wide: true
    });
  }

  /* ==================== Profile Modal & Sign Out ==================== */
  function openAccountModal() {
    const user = sessionState.user;
    if (!user) return;

    const form = document.createElement("form");
    form.className = "auth-form";
    form.innerHTML = `
      <div class="form-grid-2">
        <label class="field-group">
          <span class="field-label">Full Name</span>
          <input type="text" id="prof-name" class="field-input" required />
        </label>
        <label class="field-group">
          <span class="field-label">Roll No (Locked)</span>
          <input type="text" id="prof-roll" class="field-input" disabled />
        </label>
      </div>
      <div class="form-grid-2">
        <label class="field-group">
          <span class="field-label">Department</span>
          <input type="text" id="prof-dept" class="field-input" />
        </label>
        <label class="field-group">
          <span class="field-label">Role</span>
          <input type="text" id="prof-role" class="field-input" disabled />
        </label>
      </div>
      <div class="form-grid-2">
        <label class="field-group">
          <span class="field-label">Default Target %</span>
          <input type="number" id="prof-target" class="field-input" min="0" max="100" />
        </label>
        <label class="field-group">
          <span class="field-label">Avatar Color</span>
          <input type="color" id="prof-color" class="field-input" style="height:40px;padding:3px;" />
        </label>
      </div>
    `;

    form.querySelector("#prof-name").value = user.name;
    form.querySelector("#prof-roll").value = user.rollNo;
    form.querySelector("#prof-dept").value = user.department;
    form.querySelector("#prof-role").value = user.role === "cr" ? "Class Representative (Sole CR)" : "Student";
    form.querySelector("#prof-target").value = String(user.defaultTargetPct);
    form.querySelector("#prof-color").value = user.avatarColor;

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "btn btn-secondary btn-sm";
    closeBtn.textContent = "Close";
    closeBtn.addEventListener("click", closeModal);

    const saveBtn = document.createElement("button");
    saveBtn.type = "button";
    saveBtn.className = "btn btn-primary btn-sm";
    saveBtn.textContent = "Save Details";
    saveBtn.addEventListener("click", async () => {
      try {
        const res = await apiFetch("/api/me/profile", {
          method: "PATCH",
          json: {
            name: form.querySelector("#prof-name").value.trim(),
            department: form.querySelector("#prof-dept").value.trim(),
            defaultTargetPct: Number(form.querySelector("#prof-target").value),
            avatarColor: form.querySelector("#prof-color").value
          }
        });
        sessionState.user = res.user;
        closeModal();
        renderApp();
        showToast("Updated profile details.", "success");
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    openModal({
      title: "Account & Profile Details",
      bodyEl: form,
      actions: [closeBtn, saveBtn]
    });
  }

  /* ==================== Top Bar & Studio Sync ==================== */
  function renderAuthGate() {
    document.getElementById("auth-gate").hidden = false;
    document.getElementById("app-shell").hidden = true;

    const colorsRow = document.getElementById("reg-avatar-colors");
    colorsRow.replaceChildren();
    for (const hex of AVATAR_COLORS) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `avatar-color-btn ${selectedRegColor === hex ? "active" : ""}`.trim();
      b.style.background = hex;
      b.setAttribute("aria-label", `Pick color ${hex}`);
      b.addEventListener("click", () => {
        selectedRegColor = hex;
        renderAuthGate();
      });
      colorsRow.appendChild(b);
    }
  }

  function renderTopBarAndStudio(user) {
    const titleMount = document.getElementById("dashboard-title-mount");
    const semMount = document.getElementById("semester-name-mount");

    titleMount.replaceChildren(createInlineText(user.semesterData.dashboardTitle, "Dashboard Title", (next) => {
      mutateUser((u) => { u.semesterData.dashboardTitle = next; });
    }, "dashboard-title"));

    semMount.replaceChildren(createInlineText(user.semesterData.semesterName, "Semester Name", (next) => {
      mutateUser((u) => {
        u.semesterData.semesterName = next;
        u.semester = next;
      });
    }, "semester-name"));

    const avatarEl = document.getElementById("account-avatar");
    avatarEl.textContent = getInitials(user.name);
    avatarEl.style.background = user.avatarColor;
    document.getElementById("account-pill-name").textContent = user.name;
    document.getElementById("account-pill-role").textContent = user.role === "cr" ? "CR" : "Student";

    document.getElementById("theme-sun-icon").hidden = user.ui.theme !== "dark";
    document.getElementById("theme-moon-icon").hidden = user.ui.theme !== "light";
  }

  function renderApp() {
    applyVisualPreferences();
    if (!sessionState.authenticated || !sessionState.user) {
      renderAuthGate();
      return;
    }

    document.getElementById("auth-gate").hidden = true;
    document.getElementById("app-shell").hidden = false;

    const user = sessionState.user;
    renderTopBarAndStudio(user);

    const overview = computeSemesterOverview(user);
    const main = document.getElementById("dashboard-main");
    main.replaceChildren();

    const builders = {
      overview: () => renderSemesterOverviewSection(user, overview),
      subjects: () => renderSubjectsSection(user, overview),
      crBoard: () => renderCrBoardSection(user)
    };

    for (const key of user.ui.sectionOrder) {
      const fn = builders[key];
      if (!fn) continue;
      const el = fn();
      if (el) main.appendChild(el);
    }
  }

  /* ==================== Modal & Toast Helpers ==================== */
  function showToast(message, type = "info", onUndo = null) {
    const container = document.getElementById("toast-container");
    const toast = document.createElement("div");
    toast.className = `toast ${type === "error" ? "toast-error" : type === "success" ? "toast-success" : ""}`.trim();

    const msgSpan = document.createElement("span");
    msgSpan.textContent = message;
    toast.appendChild(msgSpan);

    if (onUndo) {
      const undoBtn = document.createElement("button");
      undoBtn.type = "button";
      undoBtn.className = "btn btn-ghost btn-xs";
      undoBtn.textContent = "Undo";
      undoBtn.addEventListener("click", () => {
        onUndo();
        toast.remove();
      });
      toast.appendChild(undoBtn);
    }

    container.appendChild(toast);
    setTimeout(() => toast.remove(), 3600);
  }

  function openModal({ title, bodyEl, actions, wide = false }) {
    const backdrop = document.getElementById("modal-backdrop");
    const dialog = document.getElementById("modal-dialog");
    dialog.classList.toggle("modal-wide", wide);
    document.getElementById("modal-title").textContent = title;
    document.getElementById("modal-body").replaceChildren(bodyEl);
    document.getElementById("modal-footer").replaceChildren(...actions);
    backdrop.hidden = false;
  }

  function closeModal() {
    document.getElementById("modal-backdrop").hidden = true;
  }

  function confirmAction({ title, message, confirmLabel, confirmClass = "btn-primary", onConfirm }) {
    const p = document.createElement("p");
    p.style.margin = "0";
    p.textContent = message;

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "btn btn-secondary btn-sm";
    cancelBtn.textContent = "Cancel";
    cancelBtn.addEventListener("click", closeModal);

    const okBtn = document.createElement("button");
    okBtn.type = "button";
    okBtn.className = `btn ${confirmClass} btn-sm`;
    okBtn.textContent = confirmLabel;
    okBtn.addEventListener("click", () => {
      closeModal();
      onConfirm();
    });

    openModal({ title, bodyEl: p, actions: [cancelBtn, okBtn] });
  }

  function openImportModal() {
    const wrap = document.createElement("div");
    wrap.style.display = "flex";
    wrap.style.flexDirection = "column";
    wrap.style.gap = "10px";

    const info = document.createElement("p");
    info.style.margin = "0";
    info.textContent = "Import your exported JSON backup to restore subjects, attendance, and UI layout preferences.";

    const pickBtn = document.createElement("button");
    pickBtn.type = "button";
    pickBtn.className = "btn btn-secondary btn-sm";
    pickBtn.style.alignSelf = "flex-start";
    pickBtn.textContent = "Choose .json File";
    pickBtn.addEventListener("click", () => document.getElementById("import-file-input").click());

    const textarea = document.createElement("textarea");
    textarea.className = "modal-textarea";
    textarea.placeholder = '{ "semesterData": { ... }, "ui": { ... } }';

    wrap.append(info, pickBtn, textarea);

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "btn btn-secondary btn-sm";
    cancelBtn.textContent = "Cancel";
    cancelBtn.addEventListener("click", closeModal);

    const applyBtn = document.createElement("button");
    applyBtn.type = "button";
    applyBtn.className = "btn btn-primary btn-sm";
    applyBtn.textContent = "Restore Backup";
    applyBtn.addEventListener("click", () => applyImportedJson(textarea.value));

    openModal({ title: "Import Personal JSON Backup", bodyEl: wrap, actions: [cancelBtn, applyBtn] });
  }

  async function applyImportedJson(text) {
    try {
      const parsed = JSON.parse(text);
      if (!parsed || typeof parsed !== "object" || (!parsed.semesterData && !parsed.ui)) {
        throw new Error("Expected semesterData and/or ui keys.");
      }
      const res = await apiFetch("/api/me/state", {
        method: "PUT",
        json: {
          semesterData: parsed.semesterData,
          ui: parsed.ui
        }
      });
      sessionState.user.semesterData = res.semesterData;
      sessionState.user.ui = res.ui;
      closeModal();
      renderApp();
      showToast("Restored backup to your account.", "success");
    } catch (err) {
      showToast(`Import failed: ${err.message}`, "error");
    }
  }

  /* ==================== Event Wiring & Init ==================== */
  function showAuthError(msg) {
    const el = document.getElementById("auth-error");
    el.textContent = msg;
    el.hidden = !msg;
  }

  function bindEvents() {
    const glow = document.getElementById("pointer-glow");
    window.addEventListener("pointermove", (e) => {
      if (!glow) return;
      glow.style.left = `${e.clientX}px`;
      glow.style.top = `${e.clientY}px`;
    }, { passive: true });

    document.getElementById("register-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      showAuthError("");
      try {
        const res = await apiFetch("/api/auth/register", {
          method: "POST",
          json: {
            name: document.getElementById("reg-name").value.trim(),
            rollNo: document.getElementById("reg-roll").value.trim(),
            department: document.getElementById("reg-dept").value.trim(),
            semester: document.getElementById("reg-sem").value.trim(),
            password: document.getElementById("reg-password").value,
            defaultTargetPct: Number(document.getElementById("reg-target").value),
            avatarColor: selectedRegColor
          }
        });
        sessionState = res;
        e.target.reset();
        renderApp();
        showToast(`Welcome, ${res.user.name}!`, "success");
      } catch (err) {
        showAuthError(err.message);
      }
    });

    document.getElementById("account-pill-btn").addEventListener("click", openAccountModal);

    document.getElementById("quick-theme-btn").addEventListener("click", () => {
      mutateUser((u) => { u.ui.theme = u.ui.theme === "dark" ? "light" : "dark"; });
    });

    document.getElementById("modal-close-btn").addEventListener("click", closeModal);
    document.getElementById("modal-backdrop").addEventListener("click", (e) => {
      if (e.target.id === "modal-backdrop") closeModal();
    });
  }

  async function init() {
    bindEvents();
    try {
      const me = await apiFetch("/api/auth/me");
      if (me.authenticated) {
        sessionState = me;
      }
    } catch {
      sessionState.authenticated = false;
    }
    renderApp();
  }

  init();
})();
