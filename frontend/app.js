/* Shared client-side logic for Course Guide, Scenario Simulator, and Resource Hub */

const STORAGE_STUDIED_KEY = "ai_gov_studied_modules_v1";

const state = {
  page: document.body.dataset.page || "guide",
  documents: [],
  selectedDocsGuide: new Set(),
  selectedDocsSim: new Set(),
  modules: [],
  scenarios: [],
  resources: [],
  activeResourceCategory: "All",
  resourceQuery: "",
  studiedModules: new Set(JSON.parse(localStorage.getItem(STORAGE_STUDIED_KEY) || "[]")),
};

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatWithCitations(text, targetPrefix) {
  let html = escapeHtml(text);
  // Render simple markdown bullets (* ) and bold (**text**) cleanly
  html = html.replace(/^\s*\*\s+/gm, "• ");
  html = html.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  // Convert clickable [S#] or (S#) citation tags
  return html.replace(/[\[(](S\d+(?:\s*[,;]\s*S\d+)*)[\])]/g, (_, inner) => {
    return inner
      .split(/\s*[,;]\s*/)
      .map((tag) => {
        const num = tag.slice(1);
        return `<button type="button" class="cite-pill" data-cite-target="${targetPrefix}-s${num}">[${tag}]</button>`;
      })
      .join(" ");
  });
}

function bindCitationPills(rootEl) {
  rootEl.querySelectorAll(".cite-pill").forEach((btn) => {
    btn.addEventListener("click", () => {
      const targetId = btn.dataset.citeTarget;
      const card = document.getElementById(targetId);
      if (!card) return;
      document.querySelectorAll(".source-card.highlighted").forEach((el) => {
        el.classList.remove("highlighted");
      });
      card.classList.add("highlighted");
      card.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
  });
}

function renderSourceCards(chunks, targetPrefix) {
  if (!chunks || !chunks.length) {
    return `<div class="empty-state">No matching policy excerpts retrieved.</div>`;
  }
  return chunks
    .map((c, idx) => {
      const n = idx + 1;
      const bm25Label = c.bm25_rank ? `#${c.bm25_rank} (${c.bm25_score})` : "no exact hit";
      const vecLabel = c.vector_rank
        ? `#${c.vector_rank} (${c.vector_similarity})`
        : `cov ${Math.round((c.keyword_coverage || 0) * 100)}%`;
      return `
        <article class="source-card" id="${targetPrefix}-s${n}">
          <div class="source-card-head">
            <div>
              <span class="source-tag-id">[S${n}]</span>
              <span class="source-meta">${escapeHtml(c.short_name)}</span>
            </div>
            <span class="source-tag">${escapeHtml(c.jurisdiction)}</span>
          </div>
          <div class="source-sub">
            <strong>${escapeHtml(c.section)}</strong> · Page ${escapeHtml(c.page)}
          </div>
          <p class="source-excerpt">${escapeHtml(c.text)}</p>
          <div class="telemetry-bar">
            <span>RRF: ${escapeHtml(c.rrf_score)}</span>
            <span>Vector: ${escapeHtml(vecLabel)}</span>
            <span>BM25: ${escapeHtml(bm25Label)}</span>
            <span>Words: ${escapeHtml(c.word_count)}</span>
          </div>
        </article>
      `;
    })
    .join("");
}

function renderDocFilterChips(containerId, selectedSet) {
  const el = document.getElementById(containerId);
  if (!el || !state.documents.length) return;
  el.innerHTML = state.documents
    .map((d) => {
      const active = selectedSet.has(d.doc_id) ? "active" : "";
      return `
        <button type="button" class="doc-chip ${active}" data-doc-id="${escapeHtml(d.doc_id)}">
          ${escapeHtml(d.short_name)}
        </button>
      `;
    })
    .join("");

  el.querySelectorAll(".doc-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      const id = chip.dataset.docId;
      if (selectedSet.has(id)) {
        if (selectedSet.size > 1) {
          selectedSet.delete(id);
        }
      } else {
        selectedSet.add(id);
      }
      renderDocFilterChips(containerId, selectedSet);
    });
  });
}

function getSelectedDocList(selectedSet) {
  if (!state.documents.length || selectedSet.size === state.documents.length) {
    return null;
  }
  return Array.from(selectedSet);
}

async function loadHealth() {
  const pill = document.getElementById("statusPill");
  try {
    const res = await fetch("/api/health");
    const data = await res.json();
    const docs = data.corpus?.documents || [];
    state.documents = docs;

    docs.forEach((d) => {
      state.selectedDocsGuide.add(d.doc_id);
      state.selectedDocsSim.add(d.doc_id);
    });

    if (data.status === "ok") {
      const modeTag = data.corpus?.mode === "bm25-only" ? "BM25" : "Hybrid";
      pill.className = "status-pill ready";
      pill.innerHTML = `<span class="status-dot"></span><span>${docs.length} Docs (${data.corpus.total_chunks} clauses) · ${modeTag} · ${escapeHtml(data.llm.model)}</span>`;
    } else {
      pill.className = "status-pill warn";
      const issue = !data.corpus_ready
        ? "DB not indexed yet"
        : `Ollama: ${data.llm?.error || "model unavailable"}`;
      pill.innerHTML = `<span class="status-dot"></span><span>${escapeHtml(issue)}</span>`;
    }

    const corpusBadges = document.getElementById("corpusBadges");
    if (corpusBadges && docs.length) {
      corpusBadges.innerHTML = docs
        .map(
          (d) =>
            `<span class="corpus-badge">${escapeHtml(d.short_name)} · ${escapeHtml(d.chunk_count)} clauses</span>`
        )
        .join("");
    }

    renderDocFilterChips("docFiltersGuide", state.selectedDocsGuide);
    renderDocFilterChips("docFiltersSim", state.selectedDocsSim);
  } catch (err) {
    if (pill) {
      pill.className = "status-pill warn";
      pill.innerHTML = `<span class="status-dot"></span><span>Backend offline</span>`;
    }
  }
}

/* ==================== PAGE 1: COURSE GUIDE ==================== */
function updateProgressUI() {
  const total = state.modules.length || 6;
  const studied = state.modules.filter((m) => state.studiedModules.has(m.id)).length;
  const textEl = document.getElementById("progressText");
  const fillEl = document.getElementById("progressFill");
  if (textEl) textEl.textContent = `${studied} / ${total} studied`;
  if (fillEl) fillEl.style.width = `${Math.round((studied / total) * 100)}%`;

  document.querySelectorAll(".jump-pill").forEach((pill) => {
    const modId = pill.dataset.modId;
    pill.classList.toggle("studied", state.studiedModules.has(modId));
  });
}

function renderModules() {
  const jumpEl = document.getElementById("moduleJump");
  const container = document.getElementById("modulesContainer");
  if (!container) return;

  if (jumpEl) {
    jumpEl.innerHTML = state.modules
      .map(
        (m) =>
          `<button type="button" class="jump-pill ${state.studiedModules.has(m.id) ? "studied" : ""}" data-mod-id="${escapeHtml(m.id)}">M${m.number}: ${escapeHtml(m.title.split(":")[0])}</button>`
      )
      .join("");
    jumpEl.querySelectorAll(".jump-pill").forEach((btn) => {
      btn.addEventListener("click", () => {
        const target = document.getElementById(`mod-${btn.dataset.modId}`);
        if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    });
  }

  container.innerHTML = state.modules
    .map((m) => {
      const studied = state.studiedModules.has(m.id);
      const sourcesHtml = (m.inspired_by || [])
        .map((s) => `<span class="source-tag">${escapeHtml(s)}</span>`)
        .join("");

      const conceptsHtml = (m.key_concepts || [])
        .map(
          (c) => `
          <div class="concept-item">
            <strong>${escapeHtml(c.term)}</strong>
            <span>${escapeHtml(c.plain_english)}</span>
          </div>`
        )
        .join("");

      const policiesHtml = (m.policy_context || [])
        .map(
          (p) => `
          <div class="policy-item">
            <div class="policy-item-top">
              <strong>${escapeHtml(p.framework)}</strong>
              <span class="policy-hint">${escapeHtml(p.reference_hint)}</span>
            </div>
            <p>${escapeHtml(p.summary)}</p>
          </div>`
        )
        .join("");

      const inspectHtml = (m.inspect_questions || [])
        .map(
          (q) => `
          <button type="button" class="inspect-btn" data-question="${escapeHtml(q)}">
            <span>${escapeHtml(q)}</span>
            <span>Inspect →</span>
          </button>`
        )
        .join("");

      return `
        <article class="module-card" id="mod-${escapeHtml(m.id)}">
          <div class="module-header">
            <div>
              <div class="module-meta">
                <span class="module-num">Module ${escapeHtml(m.number)} · ${escapeHtml(m.estimated_minutes)} min</span>
                ${sourcesHtml}
              </div>
              <h2>${escapeHtml(m.title)}</h2>
              <p class="module-subtitle">${escapeHtml(m.subtitle)}</p>
            </div>
            <button type="button" class="study-toggle ${studied ? "studied" : ""}" data-study-id="${escapeHtml(m.id)}">
              ${studied ? "✓ Studied" : "Mark Studied"}
            </button>
          </div>

          <div class="section-label">1. Why It Matters — The AI Risk</div>
          <div class="risk-box">${escapeHtml(m.ai_risk_intro)}</div>

          <div class="section-label">2. Core Concepts in Plain English</div>
          <div class="concepts-grid">${conceptsHtml}</div>

          <div class="section-label">3. How Global Policies Respond</div>
          <div class="policy-list">${policiesHtml}</div>

          <div class="section-label">4. Inspect the Actual Policy Text (Live RAG)</div>
          <div class="inspect-buttons">${inspectHtml}</div>

          <div class="takeaway-box">
            <strong>Key Takeaway:</strong> ${escapeHtml(m.takeaway)}
          </div>
        </article>
      `;
    })
    .join("");

  container.querySelectorAll(".study-toggle").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.studyId;
      if (state.studiedModules.has(id)) {
        state.studiedModules.delete(id);
      } else {
        state.studiedModules.add(id);
      }
      localStorage.setItem(STORAGE_STUDIED_KEY, JSON.stringify(Array.from(state.studiedModules)));
      renderModules();
      updateProgressUI();
    });
  });

  container.querySelectorAll(".inspect-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const q = btn.dataset.question;
      const input = document.getElementById("questionInput");
      if (input) input.value = q;
      runAsk(q, false);
    });
  });

  updateProgressUI();
}

async function runAsk(question, searchOnly = false) {
  const out = document.getElementById("askOutput");
  const askBtn = document.getElementById("askSubmitBtn");
  if (!out || !question.trim()) return;

  askBtn.disabled = true;
  out.innerHTML = `
    <div class="answer-box">
      <div class="loading-pulse">
        ${searchOnly ? "Searching policy clauses..." : "Retrieving clauses &amp; generating grounded answer..."}
      </div>
    </div>
  `;

  try {
    const endpoint = searchOnly ? "/api/search-only" : "/api/ask";
    const body = searchOnly
      ? { query: question, top_k: 5, doc_ids: getSelectedDocList(state.selectedDocsGuide) }
      : { question, top_k: 4, doc_ids: getSelectedDocList(state.selectedDocsGuide) };

    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.detail || "Request failed");
    }

    if (searchOnly) {
      out.innerHTML = `
        <div class="answer-box">
          <div class="answer-badge-row">
            <span class="badge badge-grounded">Hybrid Retrieval Preview</span>
            <span style="font-size:0.76rem; color:var(--ink-soft);">Vector + BM25 (No LLM)</span>
          </div>
          <div style="font-size:0.86rem; color:var(--ink-muted);">
            Showing top ${data.chunks.length} matching policy clauses for your query.
          </div>
        </div>
        <div class="section-label">Retrieved Source Clauses</div>
        <div class="sources-wrap">${renderSourceCards(data.chunks, "guide")}</div>
      `;
    } else {
      const badge = data.refused
        ? `<span class="badge badge-refused">Refused · Not Supported by Sources</span>`
        : `<span class="badge badge-grounded">Grounded · ${data.cited_tags?.length || 0} Source Tags Cited</span>`;
      const boxClass = data.refused ? "answer-box refused" : "answer-box";

      out.innerHTML = `
        <div class="${boxClass}">
          <div class="answer-badge-row">
            ${badge}
            <span style="font-size:0.75rem; color:var(--ink-soft);">${escapeHtml(data.model || "local")}</span>
          </div>
          <div class="answer-text">${formatWithCitations(data.answer, "guide")}</div>
        </div>
        <div class="section-label">Source Evidence (Click [S#] above to highlight)</div>
        <div class="sources-wrap">${renderSourceCards(data.chunks, "guide")}</div>
      `;
      bindCitationPills(out);
    }
  } catch (err) {
    out.innerHTML = `<div class="answer-box refused"><strong>Error:</strong> ${escapeHtml(err.message)}</div>`;
  } finally {
    askBtn.disabled = false;
  }
}

async function initGuidePage() {
  const res = await fetch("/api/modules");
  state.modules = await res.json();
  renderModules();

  const askForm = document.getElementById("askForm");
  const qInput = document.getElementById("questionInput");
  const searchOnlyBtn = document.getElementById("searchOnlyBtn");
  const trapBtn = document.getElementById("trapQuestionBtn");
  const toggleBtn = document.getElementById("toggleInspectorBtn");
  const panel = document.getElementById("sidekickPanel");

  askForm?.addEventListener("submit", (e) => {
    e.preventDefault();
    runAsk(qInput.value, false);
  });

  searchOnlyBtn?.addEventListener("click", () => {
    runAsk(qInput.value, true);
  });

  trapBtn?.addEventListener("click", () => {
    const trapQ = "What exact tax rebate percentage does Hong Kong give to solar panel manufacturers in 2026?";
    qInput.value = trapQ;
    runAsk(trapQ, false);
  });

  toggleBtn?.addEventListener("click", () => {
    const on = panel.classList.toggle("show-inspector");
    toggleBtn.textContent = `Retrieval Inspector: ${on ? "On" : "Off"}`;
  });
}

/* ==================== PAGE 2: SCENARIO SIMULATOR ==================== */
function renderScenarioCards() {
  const grid = document.getElementById("scenarioCardsGrid");
  if (!grid) return;
  grid.innerHTML = state.scenarios
    .map(
      (s) => `
      <button type="button" class="scenario-card" data-scenario-id="${escapeHtml(s.id)}">
        <span class="badge badge-risk">${escapeHtml(s.badge)}</span>
        <h3>${escapeHtml(s.title)}</h3>
        <p>${escapeHtml(s.summary)}</p>
        <div style="margin-top:10px; font-size:0.75rem; font-weight:600; color:var(--ink-soft);">
          ${escapeHtml(s.jurisdiction)} · ${escapeHtml(s.domain)}
        </div>
      </button>
    `
    )
    .join("");

  grid.querySelectorAll(".scenario-card").forEach((card) => {
    card.addEventListener("click", () => {
      grid.querySelectorAll(".scenario-card").forEach((c) => c.classList.remove("active"));
      card.classList.add("active");
      const sc = state.scenarios.find((x) => x.id === card.dataset.scenarioId);
      if (!sc) return;
      const input = document.getElementById("scenarioInput");
      input.value = `${sc.title} (${sc.jurisdiction} — ${sc.domain})\n\n${sc.summary} ${sc.details}`;
      runSimulation(input.value, sc.rag_query);
    });
  });
}

async function runSimulation(scenarioText, retrievalQuery = null) {
  const out = document.getElementById("simOutput");
  const sourcesBox = document.getElementById("simSourcesContainer");
  const submitBtn = document.getElementById("simSubmitBtn");
  if (!out || !scenarioText.trim()) return;

  submitBtn.disabled = true;
  out.innerHTML = `
    <div class="answer-box">
      <div class="loading-pulse">Retrieving clauses &amp; simulating governance obligations...</div>
    </div>
  `;
  sourcesBox.innerHTML = `<div class="empty-state">Searching policy corpus...</div>`;

  try {
    const res = await fetch("/api/simulate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        scenario_text: scenarioText,
        retrieval_query: retrievalQuery,
        top_k: 5,
        doc_ids: getSelectedDocList(state.selectedDocsSim),
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || "Simulation failed");

    const a = data.assessment || {};
    const statusBadge = a.refused
      ? `<span class="badge badge-refused">Refused · Insufficient Evidence</span>`
      : `<span class="badge badge-risk">${escapeHtml(a.risk_tier || "Assessment")}</span>`;

    const frameworksHtml = (a.applicable_frameworks || [])
      .map(
        (fw) => `
        <div class="sim-item">
          <strong>${escapeHtml(fw.framework)}</strong>
          <span>${formatWithCitations(fw.relevance, "sim")}</span>
        </div>`
      )
      .join("");

    const obligationsHtml = (a.key_obligations || [])
      .map(
        (ob) => `
        <div class="sim-item">
          <strong>${escapeHtml(ob.title)}</strong>
          <span>${formatWithCitations(ob.detail, "sim")}</span>
        </div>`
      )
      .join("");

    out.innerHTML = `
      <div class="answer-box ${a.refused ? "refused" : ""}">
        <div class="answer-badge-row">
          ${statusBadge}
          <span style="font-size:0.75rem; color:var(--ink-soft);">${escapeHtml(a.model || "local")}</span>
        </div>
        <div class="answer-text">${formatWithCitations(a.summary || "", "sim")}</div>
      </div>

      ${
        frameworksHtml
          ? `<div class="sim-section">
              <div class="section-label" style="margin-top:0;">Applicable Frameworks</div>
              <div class="sim-grid">${frameworksHtml}</div>
            </div>`
          : ""
      }

      ${
        obligationsHtml
          ? `<div class="sim-section">
              <div class="section-label" style="margin-top:0;">Actionable Governance Obligations</div>
              <div class="sim-grid">${obligationsHtml}</div>
            </div>`
          : ""
      }

      ${
        a.gaps_and_notes
          ? `<div class="sim-section">
              <div class="section-label" style="margin-top:0;">Coverage Gaps &amp; Things to Verify</div>
              <div class="takeaway-box" style="margin-top:0; background:var(--surface-alt); border-color:var(--border); color:var(--ink-muted);">
                ${formatWithCitations(a.gaps_and_notes, "sim")}
              </div>
            </div>`
          : ""
      }
    `;

    sourcesBox.innerHTML = `<div class="sources-wrap">${renderSourceCards(data.chunks, "sim")}</div>`;
    bindCitationPills(out);
  } catch (err) {
    out.innerHTML = `<div class="answer-box refused"><strong>Error:</strong> ${escapeHtml(err.message)}</div>`;
  } finally {
    submitBtn.disabled = false;
  }
}

async function initSimulatorPage() {
  const res = await fetch("/api/scenarios");
  state.scenarios = await res.json();
  renderScenarioCards();

  const simForm = document.getElementById("simForm");
  const simInput = document.getElementById("scenarioInput");
  const trapBtn = document.getElementById("simTrapBtn");
  const toggleBtn = document.getElementById("toggleInspectorSimBtn");
  const panel = document.getElementById("simEvidencePanel");

  simForm?.addEventListener("submit", (e) => {
    e.preventDefault();
    runSimulation(simInput.value);
  });

  trapBtn?.addEventListener("click", () => {
    simInput.value =
      "A shipping company needs to comply with international maritime fuel sulfur caps for cargo vessels crossing the Southern Ocean near Antarctica.";
    runSimulation(simInput.value);
  });

  toggleBtn?.addEventListener("click", () => {
    const on = panel.classList.toggle("show-inspector");
    toggleBtn.textContent = `Retrieval Inspector: ${on ? "On" : "Off"}`;
  });
}

/* ==================== PAGE 3: AI RESOURCE HUB ==================== */
function renderResources() {
  const grid = document.getElementById("resourcesGrid");
  const countEl = document.getElementById("resourceCount");
  if (!grid) return;

  const q = state.resourceQuery.trim().toLowerCase();
  const filtered = state.resources.filter((r) => {
    const catOk =
      state.activeResourceCategory === "All" || r.category === state.activeResourceCategory;
    if (!catOk) return false;
    if (!q) return true;
    const hay = `${r.name} ${r.category} ${r.focus} ${r.description} ${r.why_useful}`.toLowerCase();
    return hay.includes(q);
  });

  if (countEl) {
    countEl.textContent = `Showing ${filtered.length} of ${state.resources.length} curated AI governance & risk resources`;
  }

  if (!filtered.length) {
    grid.innerHTML = `<div class="empty-state">No resources match your search or filter.</div>`;
    return;
  }

  grid.innerHTML = filtered
    .map(
      (r) => `
      <article class="resource-card">
        <div>
          <div class="resource-card-top">
            <span class="module-num">${escapeHtml(r.category)}</span>
            <span class="source-tag">${escapeHtml(r.focus)}</span>
          </div>
          <h3>${escapeHtml(r.name)}</h3>
          <p class="resource-desc">${escapeHtml(r.description)}</p>
          <div class="resource-why">
            <strong>Why it matters:</strong> ${escapeHtml(r.why_useful)}
          </div>
        </div>
        <a href="${escapeHtml(r.url)}" target="_blank" rel="noopener noreferrer" class="resource-link">
          Visit ${escapeHtml(new URL(r.url).hostname.replace(/^www\./, ""))} ↗
        </a>
      </article>
    `
    )
    .join("");
}

function renderResourceCategories() {
  const el = document.getElementById("resourceCategories");
  if (!el) return;
  const cats = ["All", ...new Set(state.resources.map((r) => r.category))];
  el.innerHTML = cats
    .map(
      (c) =>
        `<button type="button" class="filter-pill ${state.activeResourceCategory === c ? "active" : ""}" data-cat="${escapeHtml(c)}">${escapeHtml(c)}</button>`
    )
    .join("");

  el.querySelectorAll(".filter-pill").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.activeResourceCategory = btn.dataset.cat;
      renderResourceCategories();
      renderResources();
    });
  });
}

async function initResourcesPage() {
  const res = await fetch("/api/resources");
  state.resources = await res.json();
  renderResourceCategories();
  renderResources();

  const searchInput = document.getElementById("resourceSearch");
  searchInput?.addEventListener("input", (e) => {
    state.resourceQuery = e.target.value;
    renderResources();
  });
}

/* ==================== BOOTSTRAP ==================== */
document.addEventListener("DOMContentLoaded", async () => {
  await loadHealth();
  if (state.page === "guide") await initGuidePage();
  if (state.page === "simulator") await initSimulatorPage();
  if (state.page === "resources") await initResourcesPage();
});
