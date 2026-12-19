/* Static client-side renderer for AI Governance Workbench (no backend or API calls) */

const STORAGE_STUDIED_KEY = "ai_gov_studied_modules_v1";
const STORAGE_CASES_KEY = "ai_gov_completed_cases_v1";

const FRAMEWORK_META = {
  "EU-AIA": { code: "EU-AIA", name: "EU AI Act", cls: "fw-eu-aia" },
  "NIST-RMF": { code: "NIST-RMF", name: "NIST AI RMF 1.0", cls: "fw-nist-rmf" },
  "NIST-600-1": { code: "NIST-600-1", name: "NIST AI 600-1", cls: "fw-nist-600-1" },
  "SG-IMDA": { code: "SG-IMDA", name: "Singapore IMDA", cls: "fw-sg-imda" },
  "HK-PCPD": { code: "HK-PCPD", name: "HK PCPD", cls: "fw-hk-pcpd" },
};

const CASE_RISK_TIERS = [
  "Prohibited",
  "High-risk",
  "Transparency",
  "Minimal",
  "GPAI systemic risk",
];
const CASE_ROLES = ["Provider", "Deployer"];
const RISK_BADGE_MAP = {
  "Prohibited": "badge-prohibited",
  "High-risk": "badge-high-risk",
  "Transparency": "badge-transparency",
  "Minimal": "badge-minimal",
  "Systemic": "badge-systemic",
  "Privacy": "badge-privacy",
};

const state = {
  page: document.body.dataset.page || "home",
  modules: [],
  clausesMap: new Map(),
  scenarios: [],
  activeScenarioId: null,
  caseWork: new Map(),
  completedCases: new Set(JSON.parse(localStorage.getItem(STORAGE_CASES_KEY) || "[]")),
  resources: [],
  directory: [],
  activeResourceCategory: "All",
  activeDirectoryType: "All",
  resourceQuery: "",
  openPrompts: new Set(),
  comparePrompts: new Set(),
  quizAnswers: new Map(),
  studiedModules: new Set(JSON.parse(localStorage.getItem(STORAGE_STUDIED_KEY) || "[]")),
};

function getFrameworkCodesForText(label) {
  const txt = String(label || "").toLowerCase();
  const codes = [];
  if (txt.includes("eu ai act")) codes.push("EU-AIA");
  if (txt.includes("rmf")) codes.push("NIST-RMF");
  if (txt.includes("600-1") || txt.includes("genai profile")) codes.push("NIST-600-1");
  if (txt.includes("imda") || txt.includes("singapore")) codes.push("SG-IMDA");
  if (txt.includes("pcpd") || txt.includes("hong kong")) codes.push("HK-PCPD");
  return codes;
}

function renderFrameworkChips(label) {
  return getFrameworkCodesForText(label)
    .map((code) => {
      const fw = FRAMEWORK_META[code];
      return `<span class="fw-chip ${fw.cls}" title="${escapeHtml(fw.name)}">${escapeHtml(fw.code)}</span>`;
    })
    .join("");
}

function getFrameworkClass(code) {
  return FRAMEWORK_META[code]?.cls || "fw-eu-aia";
}

async function copyCitationText(text) {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      /* fallback below */
    }
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  document.body.removeChild(ta);
  return ok;
}

function formatCitation(clause) {
  const pageStr = clause.page ? ` (p. ${clause.page})` : "";
  return `${clause.framework} (${clause.code}), ${clause.ref} — "${clause.title}"${pageStr}: ${clause.source_url}`;
}

function renderClauseCard(clause) {
  const fwCls = getFrameworkClass(clause.code);
  const pagePill = clause.page ? `<span class="clause-page">p. ${escapeHtml(clause.page)}</span>` : "";
  const inForcePill = clause.in_force
    ? `<span class="clause-inforce">Applies: ${escapeHtml(clause.in_force)}</span>`
    : "";
  const citeText = formatCitation(clause);

  return `
    <article class="clause-card ${fwCls}">
      <div class="clause-card-head">
        <div class="clause-card-id">
          <span class="fw-chip ${fwCls}">${escapeHtml(clause.code)}</span>
          <span class="clause-ref">§ ${escapeHtml(clause.ref)}</span>
        </div>
        <div class="clause-card-id">
          ${inForcePill}
          ${pagePill}
        </div>
      </div>
      <h3 class="clause-title">${escapeHtml(clause.title)}</h3>
      <blockquote class="clause-quote">“${escapeHtml(clause.excerpt)}”</blockquote>
      <p class="clause-plain"><strong>What this means:</strong> ${escapeHtml(clause.plain_english)}</p>
      <div class="clause-actions">
        <a class="clause-source-link" href="${escapeHtml(clause.source_url)}" target="_blank" rel="noopener noreferrer">Read full clause ↗</a>
        <button type="button" class="copy-cite-btn" data-cite="${escapeHtml(citeText)}">Copy citation</button>
      </div>
    </article>
  `;
}

function renderClausePromptItem(promptObj, key) {
  const clauses = (promptObj.clause_ids || [])
    .map((id) => state.clausesMap.get(id))
    .filter(Boolean);
  if (!clauses.length) return "";

  const uniqueFrameworks = new Set(clauses.map((c) => c.code));
  const canCompare = uniqueFrameworks.size >= 2;
  const isOpen = state.openPrompts.has(key);
  const isCompare = canCompare && state.comparePrompts.has(key);
  const panelId = `clause-panel-${key.replace(/[^a-zA-Z0-9_-]/g, "_")}`;

  const toolbarHtml = `
    <div class="clause-toolbar">
      <span class="clause-toolbar-meta">${clauses.length} clause${clauses.length > 1 ? "s" : ""} · ${uniqueFrameworks.size} framework${uniqueFrameworks.size > 1 ? "s" : ""}</span>
      ${
        canCompare
          ? `<button type="button" class="compare-toggle" data-compare-key="${escapeHtml(key)}" aria-pressed="${isCompare}">Compare</button>`
          : ""
      }
    </div>
  `;

  return `
    <div class="prompt-item">
      <button
        type="button"
        class="clause-trigger"
        data-prompt-key="${escapeHtml(key)}"
        aria-expanded="${isOpen}"
        aria-controls="${escapeHtml(panelId)}"
      >
        <span class="clause-trigger-text">${escapeHtml(promptObj.label)}</span>
        <span class="clause-trigger-cta">
          <span class="cta-word">${isOpen ? "Hide clause" : "Show the clause"}</span>
          <span class="clause-chevron" aria-hidden="true">▸</span>
        </span>
      </button>
      <div id="${escapeHtml(panelId)}" class="clause-drawer ${isOpen ? "is-open" : ""}" aria-hidden="${!isOpen}">
        <div class="clause-drawer-inner">
          <div class="clause-drawer-body">
            ${toolbarHtml}
            <div class="clause-cards ${isCompare ? "is-compare" : ""}">
              ${clauses.map(renderClauseCard).join("")}
            </div>
          </div>
        </div>
      </div>
    </div>
  `;
}

function wireClauseInteractions(root) {
  if (!root) return;

  root.querySelectorAll(".clause-trigger").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.dataset.promptKey;
      const drawer = document.getElementById(btn.getAttribute("aria-controls"));
      const willOpen = btn.getAttribute("aria-expanded") !== "true";
      btn.setAttribute("aria-expanded", String(willOpen));
      const wordEl = btn.querySelector(".cta-word");
      if (wordEl) wordEl.textContent = willOpen ? "Hide clause" : "Show the clause";
      if (drawer) {
        drawer.classList.toggle("is-open", willOpen);
        drawer.setAttribute("aria-hidden", String(!willOpen));
      }
      if (willOpen) state.openPrompts.add(key);
      else state.openPrompts.delete(key);
    });
  });

  root.querySelectorAll(".compare-toggle").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.dataset.compareKey;
      const next = btn.getAttribute("aria-pressed") !== "true";
      btn.setAttribute("aria-pressed", String(next));
      const cardsEl = btn.closest(".clause-drawer-body")?.querySelector(".clause-cards");
      if (cardsEl) cardsEl.classList.toggle("is-compare", next);
      if (next) state.comparePrompts.add(key);
      else state.comparePrompts.delete(key);
    });
  });

  root.querySelectorAll(".copy-cite-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const ok = await copyCitationText(btn.dataset.cite || "");
      btn.textContent = ok ? "Copied ✓" : "Copy failed";
      if (ok) btn.classList.add("copied");
      window.setTimeout(() => {
        btn.textContent = "Copy citation";
        btn.classList.remove("copied");
      }, 1800);
    });
  });
}

async function loadClauses() {
  if (state.clausesMap.size) return;
  const res = await fetch("/content/clauses.json");
  const list = await res.json();
  state.clausesMap = new Map(list.map((c) => [c.id, c]));
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function getModuleShortId(mod) {
  return `m${mod.number}`;
}

function findModuleByParam(param, modules) {
  if (!param) return modules[0] || null;
  const clean = param.trim().toLowerCase();
  return (
    modules.find(
      (m) => m.id.toLowerCase() === clean || getModuleShortId(m) === clean
    ) || modules[0] || null
  );
}

function saveStudiedModules() {
  localStorage.setItem(
    STORAGE_STUDIED_KEY,
    JSON.stringify(Array.from(state.studiedModules))
  );
}

function toggleStudied(modId) {
  if (state.studiedModules.has(modId)) {
    state.studiedModules.delete(modId);
  } else {
    state.studiedModules.add(modId);
  }
  saveStudiedModules();
}

function initMobileNav() {
  const toggleBtn = document.getElementById("navToggle");
  const navMenu = document.getElementById("primaryNav");
  if (!toggleBtn || !navMenu) return;

  toggleBtn.addEventListener("click", () => {
    const isOpen = navMenu.classList.toggle("open");
    toggleBtn.setAttribute("aria-expanded", String(isOpen));
  });

  document.addEventListener("click", (e) => {
    if (!navMenu.classList.contains("open")) return;
    if (!navMenu.contains(e.target) && !toggleBtn.contains(e.target)) {
      navMenu.classList.remove("open");
      toggleBtn.setAttribute("aria-expanded", "false");
    }
  });
}

/* ==================== COURSE OVERVIEW (/course/) ==================== */
function renderCourseOverview() {
  const grid = document.getElementById("courseOverviewGrid");
  const textEl = document.getElementById("progressText");
  const fillEl = document.getElementById("progressFill");
  if (!grid) return;

  const total = state.modules.length || 6;
  const studiedCount = state.modules.filter((m) =>
    state.studiedModules.has(m.id)
  ).length;

  if (textEl) textEl.textContent = `${studiedCount} / ${total} studied`;
  if (fillEl) fillEl.style.width = `${Math.round((studiedCount / total) * 100)}%`;

  grid.innerHTML = state.modules
    .map((m) => {
      const studied = state.studiedModules.has(m.id);
      const shortId = getModuleShortId(m);
      const tags = (m.inspired_by || [])
        .map((s) => `<span class="source-tag">${escapeHtml(s)}</span>`)
        .join("");

      return `
        <article class="module-card">
          <div>
            <div class="module-header">
              <div class="module-meta">
                <span class="module-num">Module ${escapeHtml(m.number)} · ${escapeHtml(m.estimated_minutes)} min</span>
                ${tags}
              </div>
              <button type="button" class="study-toggle ${studied ? "studied" : ""}" data-study-id="${escapeHtml(m.id)}" aria-pressed="${studied}">
                ${studied ? "✓ Studied" : "Mark studied"}
              </button>
            </div>
            <h2>${escapeHtml(m.title)}</h2>
            <p class="module-subtitle">${escapeHtml(m.subtitle)}</p>
          </div>
          <div style="display:flex; flex-direction:column; align-items:flex-start; gap:10px; padding-top:8px; border-top:1px solid var(--border);">
            <div class="fw-chip-row">
              ${renderFrameworkChips((m.policy_context || []).map((p) => p.framework).join(" "))}
            </div>
            <a class="btn btn-primary" href="/course/module.html?id=${encodeURIComponent(shortId)}">
              Open module →
            </a>
          </div>
        </article>
      `;
    })
    .join("");

  grid.querySelectorAll(".study-toggle").forEach((btn) => {
    btn.addEventListener("click", () => {
      toggleStudied(btn.dataset.studyId);
      renderCourseOverview();
    });
  });
}

async function initCourseOverviewPage() {
  const res = await fetch("/content/modules.json");
  state.modules = await res.json();
  renderCourseOverview();
}

/* ==================== SINGLE MODULE (/course/module.html) ==================== */
function getModuleQuizMap(modId) {
  if (!state.quizAnswers.has(modId)) {
    state.quizAnswers.set(modId, new Map());
  }
  return state.quizAnswers.get(modId);
}

function renderModuleQuizHtml(mod) {
  const qs = mod.quiz || [];
  if (!qs.length) return "";
  const ansMap = getModuleQuizMap(mod.id);
  const correctCount = qs.filter((q, qi) => ansMap.get(qi) === q.correct_index).length;
  const answeredCount = ansMap.size;

  const cardsHtml = qs
    .map((q, qi) => {
      const picked = ansMap.has(qi) ? ansMap.get(qi) : -1;
      const isRight = picked === q.correct_index;

      const optsHtml = (q.options || [])
        .map((opt, oi) => {
          let cls = "";
          if (picked >= 0) {
            if (oi === q.correct_index) cls = "is-correct";
            else if (oi === picked) cls = "is-wrong";
          }
          return `
            <button
              type="button"
              class="quiz-opt-btn ${cls}"
              data-qi="${qi}"
              data-oi="${oi}"
              aria-pressed="${picked === oi}"
            >
              ${escapeHtml(opt)}
            </button>`;
        })
        .join("");

      const expHtml =
        picked >= 0
          ? `<p class="quiz-exp ${isRight ? "ok" : "bad"}" role="status"><strong>${isRight ? "Correct:" : "Not quite:"}</strong> ${escapeHtml(q.explanation)}</p>`
          : "";

      return `
        <div class="quiz-card">
          <p class="quiz-question">${qi + 1}. ${escapeHtml(q.question)}</p>
          <div class="quiz-options" role="group" aria-label="Question ${qi + 1}">${optsHtml}</div>
          ${expHtml}
        </div>
      `;
    })
    .join("");

  return `
    <div id="moduleQuizWrap">
      <div class="quiz-header">
        <div class="section-label" style="margin:18px 0 0;">Quick check (3 questions)</div>
        <div style="display:flex; align-items:center; gap:8px; margin-top:14px;">
          <span class="quiz-score-pill">${correctCount} / ${qs.length} correct (${answeredCount}/${qs.length} answered)</span>
          ${answeredCount > 0 ? `<button type="button" id="resetQuizBtn" class="copy-cite-btn">Reset quiz</button>` : ""}
        </div>
      </div>
      <div class="quiz-list">${cardsHtml}</div>
    </div>
  `;
}

function wireModuleQuiz(mod, container) {
  const wrap = container.querySelector("#moduleQuizWrap");
  if (!wrap) return;

  const rerenderQuiz = () => {
    const html = renderModuleQuizHtml(mod);
    wrap.outerHTML = html;
    wireModuleQuiz(mod, container);
  };

  wrap.querySelectorAll(".quiz-opt-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const qi = Number(btn.dataset.qi);
      const oi = Number(btn.dataset.oi);
      getModuleQuizMap(mod.id).set(qi, oi);
      rerenderQuiz();
    });
  });

  wrap.querySelector("#resetQuizBtn")?.addEventListener("click", () => {
    getModuleQuizMap(mod.id).clear();
    rerenderQuiz();
  });
}

function renderModuleDetail(mod) {
  const container = document.getElementById("moduleDetailContainer");
  if (!container || !mod) return;

  document.title = `Module ${mod.number}: ${mod.title} — AI Governance Workbench`;
  const descMeta = document.querySelector('meta[name="description"]');
  if (descMeta) descMeta.setAttribute("content", `${mod.title} — ${mod.subtitle}`);

  const studied = state.studiedModules.has(mod.id);
  const sourcesHtml = (mod.inspired_by || [])
    .map((s) => `<span class="source-tag">${escapeHtml(s)}</span>`)
    .join("");

  const objectivesHtml = (mod.learning_objectives || []).length
    ? `
      <div class="objectives-box">
        <div class="objectives-title">Learning objectives</div>
        <ul class="objectives-list">
          ${mod.learning_objectives.map((o) => `<li>${escapeHtml(o)}</li>`).join("")}
        </ul>
      </div>`
    : "";

  const conceptsHtml = (mod.key_concepts || [])
    .map(
      (c) => `
      <div class="concept-item">
        <strong>${escapeHtml(c.term)}:</strong>
        <span>${escapeHtml(c.plain_english)}</span>
      </div>`
    )
    .join("");

  const policiesHtml = (mod.policy_context || [])
    .map(
      (p) => `
      <div class="policy-row">
        <div class="policy-row-chips">${renderFrameworkChips(p.framework)}</div>
        <div class="policy-row-text">
          <strong>${escapeHtml(p.framework)}:</strong> ${escapeHtml(p.summary)}
          <span class="policy-hint">(${escapeHtml(p.reference_hint)})</span>
        </div>
      </div>`
    )
    .join("");

  const promptsHtml = (mod.clause_prompts || [])
    .map((p, idx) => renderClausePromptItem(p, `${mod.id}-p${idx}`))
    .join("");

  const quizHtml = renderModuleQuizHtml(mod);

  const idx = state.modules.findIndex((x) => x.id === mod.id);
  const prev = idx > 0 ? state.modules[idx - 1] : null;
  const next = idx >= 0 && idx < state.modules.length - 1 ? state.modules[idx + 1] : null;

  container.innerHTML = `
    <div style="margin-bottom:16px;">
      <a href="/course/" style="font-size:0.86rem; font-weight:500;">← All modules</a>
    </div>
    <div class="module-layout">
      <aside class="module-toc" aria-label="On this page">
        <div class="module-toc-title">On this page</div>
        <nav class="module-toc-nav">
          <a href="#mod-overview">Overview</a>
          <a href="#mod-why">Why it matters</a>
          <a href="#mod-concepts">Key ideas</a>
          <a href="#mod-rules">What the rules say</a>
          <a href="#mod-clauses">See the clause</a>
          <a href="#mod-takeaway">Takeaway</a>
          <a href="#mod-quiz">Quick check</a>
        </nav>
      </aside>

      <article class="module-monograph">
        <header class="monograph-section monograph-header" id="mod-overview">
          <div class="module-header">
            <div>
              <div class="module-meta">
                <span class="module-num">Module ${escapeHtml(mod.number)} · ${escapeHtml(mod.estimated_minutes)} min</span>
                ${sourcesHtml}
              </div>
              <h1 style="margin:0 0 8px;">${escapeHtml(mod.title)}</h1>
              <p class="module-subtitle">${escapeHtml(mod.subtitle)}</p>
            </div>
            <button type="button" id="moduleStudyBtn" class="study-toggle ${studied ? "studied" : ""}" aria-pressed="${studied}">
              ${studied ? "✓ Studied" : "Mark studied"}
            </button>
          </div>
          ${objectivesHtml}
        </header>

        <section class="monograph-section" id="mod-why">
          <div class="section-label">Why it matters</div>
          <div class="risk-box">${escapeHtml(mod.ai_risk_intro)}</div>
        </section>

        <section class="monograph-section" id="mod-concepts">
          <div class="section-label">Key ideas</div>
          <div class="concepts-grid">${conceptsHtml}</div>
        </section>

        <section class="monograph-section" id="mod-rules">
          <div class="section-label">What the rules say</div>
          <div class="policy-list">${policiesHtml}</div>
        </section>

        <section class="monograph-section" id="mod-clauses">
          <div class="section-label">See the clause</div>
          <div class="clause-prompts-list">${promptsHtml}</div>
        </section>

        <section class="monograph-section" id="mod-takeaway">
          <div class="takeaway-box" style="margin-top:0;">
            <strong>Takeaway:</strong> ${escapeHtml(mod.takeaway)}
          </div>
        </section>

        <section class="monograph-section monograph-section-last" id="mod-quiz">
          ${quizHtml}
        </section>

        <div class="module-pager">
          ${
            prev
              ? `<a class="btn btn-secondary" href="/course/module.html?id=${encodeURIComponent(getModuleShortId(prev))}">← Module ${prev.number}</a>`
              : `<span></span>`
          }
          ${
            next
              ? `<a class="btn btn-primary" href="/course/module.html?id=${encodeURIComponent(getModuleShortId(next))}">Module ${next.number} →</a>`
              : `<a class="btn btn-primary" href="/cases/">Try Case Studies →</a>`
          }
        </div>
      </article>
    </div>
  `;

  wireClauseInteractions(container);
  wireModuleQuiz(mod, container);

  const studyBtn = document.getElementById("moduleStudyBtn");
  studyBtn?.addEventListener("click", () => {
    toggleStudied(mod.id);
    const nowStudied = state.studiedModules.has(mod.id);
    studyBtn.classList.toggle("studied", nowStudied);
    studyBtn.setAttribute("aria-pressed", String(nowStudied));
    studyBtn.textContent = nowStudied ? "✓ Studied" : "Mark studied";
  });
}

async function initModuleDetailPage() {
  const [modRes] = await Promise.all([fetch("/content/modules.json"), loadClauses()]);
  state.modules = await modRes.json();
  const params = new URLSearchParams(window.location.search);
  const mod = findModuleByParam(params.get("id"), state.modules);
  renderModuleDetail(mod);
}

/* ==================== CASE STUDIES (/cases/) ==================== */
function saveCompletedCases() {
  localStorage.setItem(
    STORAGE_CASES_KEY,
    JSON.stringify(Array.from(state.completedCases))
  );
}

function getCaseWork(id) {
  if (!state.caseWork.has(id)) {
    state.caseWork.set(id, {
      detailsOpen: false,
      tier: "",
      role: "",
      step1Checked: false,
      checkedObligations: new Set(),
      step2Checked: false,
      step3Open: false,
    });
  }
  return state.caseWork.get(id);
}

function renderBadgesHtml(badges) {
  return (badges || [])
    .map((b) => {
      const cls = RISK_BADGE_MAP[b] || "badge-risk";
      return `<span class="badge ${cls}">${escapeHtml(b)}</span>`;
    })
    .join("");
}

function updateCasesProgress() {
  const total = state.scenarios.length || 6;
  const done = state.scenarios.filter((s) => state.completedCases.has(s.id)).length;
  const textEl = document.getElementById("casesProgressText");
  const fillEl = document.getElementById("casesProgressFill");
  if (textEl) textEl.textContent = `${done} / ${total}`;
  if (fillEl) fillEl.style.width = `${Math.round((done / total) * 100)}%`;
}

function renderCasesPicker() {
  const picker = document.getElementById("casesPicker");
  if (!picker) return;

  picker.innerHTML = state.scenarios
    .map((s, idx) => {
      const active = s.id === state.activeScenarioId;
      const done = state.completedCases.has(s.id);
      return `
        <button
          type="button"
          class="case-picker-btn"
          data-case-id="${escapeHtml(s.id)}"
          aria-pressed="${active}"
        >
          <div class="case-picker-top">
            <span class="case-picker-num">Case ${idx + 1}</span>
            ${done ? `<span class="case-picker-done">✓ Done</span>` : ""}
          </div>
          <div class="fw-chip-row">${renderBadgesHtml(s.badges)}</div>
          <p class="case-picker-title">${escapeHtml(s.title)}</p>
          <span class="case-picker-meta">${escapeHtml(s.jurisdiction)}</span>
        </button>
      `;
    })
    .join("");

  picker.querySelectorAll(".case-picker-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activeScenarioId = btn.dataset.caseId;
      renderCasesPicker();
      renderActiveCaseExercise();
    });
  });
}

function renderStep1ResultHtml(s, work) {
  if (!work.step1Checked) return "";
  const tierOk = work.tier === s.step1.risk_tier;
  const roleOk = work.role === s.step1.role;
  let statusCls = "is-wrong";
  let headline = `Review needed — expected ${s.step1.risk_tier} (${s.step1.role}).`;
  if (tierOk && roleOk) {
    statusCls = "is-correct";
    headline = `Spot on ✓ ${s.step1.risk_tier} · ${s.step1.role}`;
  } else if (tierOk || roleOk) {
    statusCls = "is-partial";
    headline = `Halfway there — expected ${s.step1.risk_tier} · ${s.step1.role}.`;
  }

  const cards = (s.step1.clause_ids || [])
    .map((id) => state.clausesMap.get(id))
    .filter(Boolean)
    .map(renderClauseCard)
    .join("");

  return `
    <div class="feedback-banner ${statusCls}" role="status">
      <strong>${escapeHtml(headline)}</strong>
      <p>${escapeHtml(s.step1.rationale)}</p>
    </div>
    ${cards ? `<div class="clause-cards" style="margin-top:12px;">${cards}</div>` : ""}
  `;
}

function renderStep2BodyHtml(s, work) {
  const items = s.step2?.items || [];
  let scoreHtml = "";
  if (work.step2Checked) {
    const rightChoices = items.filter(
      (it) => work.checkedObligations.has(it.id) === it.applies
    ).length;
    const needed = items.filter((it) => it.applies);
    const caught = needed.filter((it) => work.checkedObligations.has(it.id)).length;
    scoreHtml = `
      <div class="feedback-banner ${rightChoices === items.length ? "is-correct" : "is-partial"}" role="status">
        <strong>Score: ${rightChoices} / ${items.length} choices right · ${caught} of ${needed.length} real obligations caught</strong>
      </div>
    `;
  }

  const rowsHtml = items
    .map((it) => {
      const isChecked = work.checkedObligations.has(it.id);
      let rowCls = "";
      let tagHtml = "";
      let reasonHtml = "";
      let clauseHtml = "";

      if (work.step2Checked) {
        if (it.applies && isChecked) {
          rowCls = "is-hit";
          tagHtml = `<span class="check-status-tag hit">✓ Applies — Caught</span>`;
        } else if (it.applies && !isChecked) {
          rowCls = "is-missed";
          tagHtml = `<span class="check-status-tag missed">! Applies — Missed</span>`;
        } else if (!it.applies && isChecked) {
          rowCls = "is-false-alarm";
          tagHtml = `<span class="check-status-tag false-alarm">✗ Does not apply</span>`;
        } else {
          rowCls = "is-avoided";
          tagHtml = `<span class="check-status-tag avoided">✓ Correctly excluded</span>`;
        }
        reasonHtml = `<p class="check-reason">${escapeHtml(it.reason)}</p>`;
        if (it.applies && it.clause_id) {
          const cl = state.clausesMap.get(it.clause_id);
          if (cl) {
            clauseHtml = `<div class="checklist-clause-wrap">${renderClauseCard(cl)}</div>`;
          }
        }
      }

      return `
        <div class="checklist-item ${rowCls}">
          <label class="checklist-label">
            <input type="checkbox" data-obl-id="${escapeHtml(it.id)}" ${isChecked ? "checked" : ""} />
            <span>${escapeHtml(it.label)}</span>
          </label>
          ${tagHtml}
          ${reasonHtml}
          ${clauseHtml}
        </div>
      `;
    })
    .join("");

  return `
    ${scoreHtml}
    <div class="checklist-list">${rowsHtml}</div>
    <div class="step-actions">
      <button type="button" id="checkStep2Btn" class="btn btn-primary">Check obligations</button>
    </div>
  `;
}

function renderActiveCaseExercise() {
  const container = document.getElementById("caseExerciseContainer");
  if (!container) return;

  const idx = state.scenarios.findIndex((s) => s.id === state.activeScenarioId);
  const s = state.scenarios[idx >= 0 ? idx : 0];
  if (!s) return;
  state.activeScenarioId = s.id;
  const work = getCaseWork(s.id);
  const nextCase = state.scenarios[(idx + 1) % state.scenarios.length];

  const tierPills = CASE_RISK_TIERS.map(
    (t) =>
      `<button type="button" class="choice-pill" data-tier="${escapeHtml(t)}" aria-pressed="${work.tier === t}">${escapeHtml(t)}</button>`
  ).join("");

  const rolePills = CASE_ROLES.map(
    (r) =>
      `<button type="button" class="choice-pill" data-role="${escapeHtml(r)}" aria-pressed="${work.role === r}">${escapeHtml(r)}</button>`
  ).join("");

  const controlsItems = (s.step3_controls || [])
    .map((c) => `<li>${escapeHtml(c)}</li>`)
    .join("");

  container.innerHTML = `
    <article class="panel-card">
      <div class="case-ex-head">
        <div>
          <div class="module-meta">
            ${renderBadgesHtml(s.badges)}
            <span class="source-tag">${escapeHtml(s.jurisdiction)}</span>
            <span class="source-tag">${escapeHtml(s.domain)}</span>
          </div>
          <h2 class="case-ex-title">${escapeHtml(s.title)}</h2>
        </div>
        <div class="fw-chip-row">
          ${renderFrameworkChips((s.suggested_frameworks || []).join(" "))}
        </div>
      </div>

      <p class="case-summary">${escapeHtml(s.summary)}</p>

      <div>
        <button
          type="button"
          id="caseDetailsBtn"
          class="details-btn"
          aria-expanded="${work.detailsOpen}"
          aria-controls="caseDetailsDrawer"
        >
          Details <span class="clause-chevron" aria-hidden="true">▸</span>
        </button>
        <div id="caseDetailsDrawer" class="clause-drawer ${work.detailsOpen ? "is-open" : ""}" aria-hidden="${!work.detailsOpen}">
          <div class="clause-drawer-inner">
            <div class="details-box">${escapeHtml(s.details)}</div>
          </div>
        </div>
      </div>

      <!-- STEP 1 -->
      <section class="step-card" aria-labelledby="step1Heading">
        <div class="step-head">
          <div>
            <span class="step-num">Step 1</span>
            <h3 id="step1Heading">Your call</h3>
          </div>
        </div>
        <div class="choice-group-label">Risk tier (EU AI Act lens)</div>
        <div class="choice-pills" role="group" aria-label="Pick risk tier">${tierPills}</div>
        <div class="choice-group-label">Your organization's role</div>
        <div class="choice-pills" role="group" aria-label="Pick organization role">${rolePills}</div>
        <div class="step-actions">
          <button type="button" id="checkStep1Btn" class="btn btn-primary">Check Step 1</button>
          <span id="step1Hint" class="case-picker-meta" role="status"></span>
        </div>
        <div id="step1Result">${renderStep1ResultHtml(s, work)}</div>
      </section>

      <!-- STEP 2 -->
      <section class="step-card" aria-labelledby="step2Heading">
        <div class="step-head">
          <div>
            <span class="step-num">Step 2</span>
            <h3 id="step2Heading">Which obligations apply?</h3>
          </div>
          <span class="case-picker-meta">Tick every requirement that binds your team</span>
        </div>
        <div id="step2Body">${renderStep2BodyHtml(s, work)}</div>
      </section>

      <!-- STEP 3 -->
      <section class="step-card" aria-labelledby="step3Heading">
        <div class="step-head">
          <div>
            <span class="step-num">Step 3</span>
            <h3 id="step3Heading">Top controls</h3>
          </div>
          <button
            type="button"
            id="toggleStep3Btn"
            class="details-btn"
            aria-expanded="${work.step3Open}"
            aria-controls="step3Drawer"
          >
            ${work.step3Open ? "Hide controls" : "Show top controls"} <span class="clause-chevron" aria-hidden="true">▸</span>
          </button>
        </div>
        <div id="step3Drawer" class="clause-drawer ${work.step3Open ? "is-open" : ""}" aria-hidden="${!work.step3Open}">
          <div class="clause-drawer-inner">
            <ol class="controls-list">${controlsItems}</ol>
          </div>
        </div>
      </section>

      <div class="module-pager">
        <button type="button" id="resetCaseBtn" class="btn btn-secondary">Reset case</button>
        ${
          nextCase && nextCase.id !== s.id
            ? `<button type="button" id="nextCaseBtn" class="btn btn-primary">Next: ${escapeHtml(nextCase.title)} →</button>`
            : ""
        }
      </div>
    </article>
  `;

  wireClauseInteractions(container);

  const detailsBtn = document.getElementById("caseDetailsBtn");
  detailsBtn?.addEventListener("click", () => {
    work.detailsOpen = !work.detailsOpen;
    detailsBtn.setAttribute("aria-expanded", String(work.detailsOpen));
    const drawer = document.getElementById("caseDetailsDrawer");
    drawer?.classList.toggle("is-open", work.detailsOpen);
    drawer?.setAttribute("aria-hidden", String(!work.detailsOpen));
  });

  container.querySelectorAll("[data-tier]").forEach((btn) => {
    btn.addEventListener("click", () => {
      work.tier = btn.dataset.tier;
      container.querySelectorAll("[data-tier]").forEach((b) =>
        b.setAttribute("aria-pressed", String(b.dataset.tier === work.tier))
      );
      const hint = document.getElementById("step1Hint");
      if (hint) hint.textContent = "";
    });
  });

  container.querySelectorAll("[data-role]").forEach((btn) => {
    btn.addEventListener("click", () => {
      work.role = btn.dataset.role;
      container.querySelectorAll("[data-role]").forEach((b) =>
        b.setAttribute("aria-pressed", String(b.dataset.role === work.role))
      );
      const hint = document.getElementById("step1Hint");
      if (hint) hint.textContent = "";
    });
  });

  const maybeCompleteCase = () => {
    if (work.step1Checked && work.step2Checked) {
      state.completedCases.add(s.id);
      saveCompletedCases();
      updateCasesProgress();
      renderCasesPicker();
    }
  };

  document.getElementById("checkStep1Btn")?.addEventListener("click", () => {
    const hint = document.getElementById("step1Hint");
    if (!work.tier || !work.role) {
      if (hint) hint.textContent = "Pick both a risk tier and your role first.";
      return;
    }
    if (hint) hint.textContent = "";
    work.step1Checked = true;
    const resEl = document.getElementById("step1Result");
    if (resEl) {
      resEl.innerHTML = renderStep1ResultHtml(s, work);
      wireClauseInteractions(resEl);
    }
    maybeCompleteCase();
  });

  const bindStep2Events = () => {
    const step2Body = document.getElementById("step2Body");
    if (!step2Body) return;
    step2Body.querySelectorAll("input[data-obl-id]").forEach((cb) => {
      cb.addEventListener("change", () => {
        const oid = cb.dataset.oblId;
        if (cb.checked) work.checkedObligations.add(oid);
        else work.checkedObligations.delete(oid);
      });
    });
    document.getElementById("checkStep2Btn")?.addEventListener("click", () => {
      work.step2Checked = true;
      work.step3Open = true;
      step2Body.innerHTML = renderStep2BodyHtml(s, work);
      wireClauseInteractions(step2Body);
      bindStep2Events();
      const s3Btn = document.getElementById("toggleStep3Btn");
      const s3Drawer = document.getElementById("step3Drawer");
      if (s3Btn) {
        s3Btn.setAttribute("aria-expanded", "true");
        s3Btn.innerHTML = `Hide controls <span class="clause-chevron" aria-hidden="true">▸</span>`;
      }
      if (s3Drawer) {
        s3Drawer.classList.add("is-open");
        s3Drawer.setAttribute("aria-hidden", "false");
      }
      maybeCompleteCase();
    });
  };
  bindStep2Events();

  const toggleS3Btn = document.getElementById("toggleStep3Btn");
  toggleS3Btn?.addEventListener("click", () => {
    work.step3Open = !work.step3Open;
    toggleS3Btn.setAttribute("aria-expanded", String(work.step3Open));
    toggleS3Btn.innerHTML = `${work.step3Open ? "Hide controls" : "Show top controls"} <span class="clause-chevron" aria-hidden="true">▸</span>`;
    const s3Drawer = document.getElementById("step3Drawer");
    s3Drawer?.classList.toggle("is-open", work.step3Open);
    s3Drawer?.setAttribute("aria-hidden", String(!work.step3Open));
  });

  document.getElementById("resetCaseBtn")?.addEventListener("click", () => {
    state.caseWork.delete(s.id);
    state.completedCases.delete(s.id);
    saveCompletedCases();
    updateCasesProgress();
    renderCasesPicker();
    renderActiveCaseExercise();
  });

  document.getElementById("nextCaseBtn")?.addEventListener("click", () => {
    if (!nextCase) return;
    state.activeScenarioId = nextCase.id;
    renderCasesPicker();
    renderActiveCaseExercise();
  });
}

async function initCasesPage() {
  const [scRes] = await Promise.all([fetch("/content/scenarios.json"), loadClauses()]);
  state.scenarios = await scRes.json();
  if (!state.activeScenarioId && state.scenarios.length) {
    state.activeScenarioId = state.scenarios[0].id;
  }
  updateCasesProgress();
  renderCasesPicker();
  renderActiveCaseExercise();
}

/* ==================== RESOURCE HUB (/resources/) ==================== */
function renderResources() {
  const grid = document.getElementById("resourcesGrid");
  const countEl = document.getElementById("resourceCount");
  if (!grid) return;

  const q = state.resourceQuery.trim().toLowerCase();
  const filtered = state.resources.filter((r) => {
    const catOk =
      state.activeResourceCategory === "All" ||
      r.category === state.activeResourceCategory;
    if (!catOk) return false;
    if (!q) return true;
    const hay = `${r.name} ${r.category} ${r.type} ${r.region} ${r.level} ${r.blurb}`.toLowerCase();
    return hay.includes(q);
  });

  if (countEl) {
    countEl.textContent = `${filtered.length} of ${state.resources.length} sites`;
  }

  if (!filtered.length) {
    grid.innerHTML = `
      <div class="empty-state" style="grid-column:1/-1;">
        <span>No resources match your search or category filter.</span>
        <button type="button" id="clearFiltersBtn" class="btn btn-secondary">Clear filters</button>
      </div>`;
    document.getElementById("clearFiltersBtn")?.addEventListener("click", () => {
      state.activeResourceCategory = "All";
      state.resourceQuery = "";
      const searchInput = document.getElementById("resourceSearch");
      if (searchInput) searchInput.value = "";
      renderResourceCategories();
      renderResources();
    });
    return;
  }

  grid.innerHTML = filtered
    .map(
      (r) => `
      <article class="resource-card">
        <div>
          <h3>
            <a href="${escapeHtml(r.url)}" target="_blank" rel="noopener noreferrer" class="resource-name-link">
              ${escapeHtml(r.name)}
            </a>
          </h3>
          <p class="resource-blurb">${escapeHtml(r.blurb)}</p>
        </div>
        <div class="resource-foot">
          <div class="resource-tags">
            <span class="source-tag">${escapeHtml(r.type)}</span>
            <span class="source-tag">${escapeHtml(r.region)}</span>
            <span class="source-tag">${escapeHtml(r.level)}</span>
          </div>
          <a href="${escapeHtml(r.url)}" target="_blank" rel="noopener noreferrer" class="resource-link">
            Visit ↗
          </a>
        </div>
      </article>
    `
    )
    .join("");
}

function renderResourceCategories() {
  const el = document.getElementById("resourceCategories");
  if (!el) return;
  const cats = ["All", "Learn", "Research & Data", "Rules & Regulators", "Safety & Security"];
  el.innerHTML = cats
    .map((c) => {
      const active = state.activeResourceCategory === c;
      return `<button type="button" class="filter-pill ${active ? "active" : ""}" data-cat="${escapeHtml(c)}" aria-pressed="${active}">${escapeHtml(c)}</button>`;
    })
    .join("");

  el.querySelectorAll(".filter-pill").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activeResourceCategory = btn.dataset.cat;
      renderResourceCategories();
      renderResources();
    });
  });
}

function renderDirectorySection() {
  const filtersEl = document.getElementById("directoryTypeFilters");
  const gridEl = document.getElementById("directoryGrid");
  if (!filtersEl || !gridEl) return;

  const types = ["All", ...new Set(state.directory.map((d) => d.entity_type))];
  filtersEl.innerHTML = types
    .map((t) => {
      const active = state.activeDirectoryType === t;
      return `<button type="button" class="filter-pill ${active ? "active" : ""}" data-etype="${escapeHtml(t)}" aria-pressed="${active}">${escapeHtml(t)}</button>`;
    })
    .join("");

  filtersEl.querySelectorAll(".filter-pill").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activeDirectoryType = btn.dataset.etype;
      renderDirectorySection();
    });
  });

  const rows = state.directory.filter(
    (d) => state.activeDirectoryType === "All" || d.entity_type === state.activeDirectoryType
  );

  gridEl.innerHTML = rows
    .map(
      (d) => `
      <article class="resource-card">
        <div>
          <h3>
            <a href="${escapeHtml(d.url)}" target="_blank" rel="noopener noreferrer" class="resource-name-link">
              ${escapeHtml(d.name)}
            </a>
          </h3>
          <p class="resource-blurb">${escapeHtml(d.blurb)}</p>
        </div>
        <div class="resource-foot">
          <div class="resource-tags">
            <span class="source-tag">${escapeHtml(d.entity_type)}</span>
            <span class="source-tag">${escapeHtml(d.governance_lever)}</span>
            <span class="source-tag">${escapeHtml(d.jurisdiction)}</span>
          </div>
          <a href="${escapeHtml(d.url)}" target="_blank" rel="noopener noreferrer" class="resource-link">
            Visit ↗
          </a>
        </div>
      </article>
    `
    )
    .join("");
}

async function initResourcesPage() {
  const [resRes, dirRes] = await Promise.all([
    fetch("/content/resources.json"),
    fetch("/content/directory.json"),
  ]);
  state.resources = await resRes.json();
  state.directory = await dirRes.json();
  renderResourceCategories();
  renderResources();
  renderDirectorySection();

  const searchInput = document.getElementById("resourceSearch");
  searchInput?.addEventListener("input", (e) => {
    state.resourceQuery = e.target.value;
    renderResources();
  });

  const dirToggle = document.getElementById("directoryToggleBtn");
  const dirDrawer = document.getElementById("directoryDrawer");
  dirToggle?.addEventListener("click", () => {
    const willOpen = dirToggle.getAttribute("aria-expanded") !== "true";
    dirToggle.setAttribute("aria-expanded", String(willOpen));
    const wordEl = dirToggle.querySelector(".cta-word");
    if (wordEl) wordEl.textContent = willOpen ? "Hide directory" : "Browse directory";
    dirDrawer?.classList.toggle("is-open", willOpen);
    dirDrawer?.setAttribute("aria-hidden", String(!willOpen));
  });
}

/* ==================== BOOTSTRAP ==================== */
document.addEventListener("DOMContentLoaded", async () => {
  initMobileNav();
  if (state.page === "home") {
    const heroPreview = document.querySelector(".home-hero-preview");
    if (heroPreview) wireClauseInteractions(heroPreview);
  }
  if (state.page === "course") await initCourseOverviewPage();
  if (state.page === "module") await initModuleDetailPage();
  if (state.page === "cases") await initCasesPage();
  if (state.page === "resources") await initResourcesPage();
});
