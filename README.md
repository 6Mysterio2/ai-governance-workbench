# AI Governance Workbench

A fast, **100% static** AI governance learning site—connecting AI risks, primary global policy texts, guided case exercises, and vetted external resources with **zero backend runtime, zero database, and zero build step**.

Live site: [https://ai-governance-workbench-ian.vercel.app](https://ai-governance-workbench-ian.vercel.app)

> **Educational resource, not legal advice.** Policy summaries are written for study; click **Read full clause ↗** on any card to verify against official texts.

---

## What Is Inside

- **Home (`/`):** Core study entry points (*Learn · See the clause · Practise*) plus a 4-row EU AI Act implementation timeline (`Regulation (EU) 2024/1689` + `Digital Omnibus Reg. 2026/1744`, as of December 2026).
- **Course (`/course/` & `/course/module.html?id=m1`…`m6`):** Six modules with learning objectives, concise risk intros, compact key-concept definitions, single-line framework rules, **expandable verbatim clause cards** with optional side-by-side comparison and citation copy, 3-question self-check quizzes, and `localStorage` study tracking.
- **Case Studies (`/cases/`):** Six interactive 3-step exercises (*EU Hiring Screener*, *HK Bank GenAI Chatbot*, *Frontier Compute Run >10²⁵ FLOPs*, *Workplace Emotion Cameras*, *HK Health Insurer Claims Triage*, and *Internal Shadow AI Copilot*). Learners pick risk tier + role, audit applicable obligations with matched clause cards, and review controls.
- **Resource Hub (`/resources/`):** Scannable 3-column directory filtered across `Learn`, `Research & Data`, `Rules & Regulators`, and `Safety & Security`, plus an expandable taxonomy drawer of think tanks, foundational arXiv papers, newsletters, and podcasts.

### Frameworks & Color Coding
| Code | Framework | Link |
| :--- | :--- | :--- |
| `EU-AIA` | EU AI Act (`Reg. (EU) 2024/1689`) | [EU AI Act Explorer](https://artificialintelligenceact.eu/) · [EUR-Lex](https://eur-lex.europa.eu/eli/reg/2024/1689/oj) |
| `NIST-RMF` | NIST AI RMF 1.0 (`AI 100-1`) | [NIST AI 100-1 PDF](https://nvlpubs.nist.gov/nistpubs/ai/NIST.AI.100-1.pdf) |
| `NIST-600-1` | NIST GenAI Profile (`AI 600-1`) | [NIST AI 600-1 PDF](https://nvlpubs.nist.gov/nistpubs/ai/NIST.AI.600-1.pdf) |
| `SG-IMDA` | Singapore IMDA Model GenAI Framework | [IMDA / AI Verify PDF](https://aiverifyfoundation.sg/wp-content/uploads/2026/06/Model-AI-Governance-Framework-for-Generative-AI-19-June-2024.pdf) |
| `HK-PCPD` | HK PCPD Model Personal Data Protection Framework | [HK PCPD PDF](https://www.pcpd.org.hk/english/resources_centre/publications/files/ai_protection_framework.pdf) |

---

## Static Architecture

```text
policy-rag/
├── index.html               # Home + EU AI Act timeline
├── course/
│   ├── index.html           # 6-module overview & study progress
│   └── module.html          # Dynamic ?id=m1..m6 module, clause cards & quiz
├── cases/index.html         # 6 interactive 3-step case studies
├── resources/index.html     # 27-card Resource Hub + extended taxonomy
├── about/index.html         # Scope & architecture summary
├── assets/
│   ├── styles.css           # Responsive grid, WCAG >=4.5:1 tokens, reduced motion
│   ├── app.js               # Client-side JSON renderer (no external deps)
│   ├── favicon.svg          # Site icon
│   └── og-image.png         # Social preview card (1200x630)
├── content/
│   ├── modules.json         # Objectives, concepts, rules, prompts, quizzes
│   ├── clauses.json         # 44 curated verbatim policy excerpts (<=80 words)
│   ├── scenarios.json       # 6 guided case studies & obligation checklists
│   ├── resources.json       # 27 Resource Hub entries (<=15-word blurbs)
│   └── directory.json       # 21 think tanks, papers, and feeds
├── tools/                   # Offline authoring helper ONLY (excluded in .vercelignore)
│   ├── ingest.py            # Parses local policy PDFs -> tools/chunks.json
│   └── chunks.json          # 552 indexed section chunks with PDF page numbers
└── vercel.json              # Static config with `"cleanUrls": true`
```

---

## Running Locally

Serve the repository root with any static file server (no build step or Node install needed):

```bash
python3 -m http.server 8000 --bind 127.0.0.1
```

Then open [http://127.0.0.1:8000/](http://127.0.0.1:8000/).

---

## How to Add a Policy Clause (`/tools` Authoring Workflow)

Source PDFs are kept out of the deployed site; `tools/` assists authoring only.

1. Place source policy PDFs locally in a `docs/` directory (gitignored and `.vercelignore`d) and run the offline parser:
   ```bash
   .venv/bin/python tools/ingest.py
   ```
   This updates `tools/chunks.json` with article/section headings and 1-indexed PDF page numbers.
2. Search `tools/chunks.json` for the target article or section and extract an **exact verbatim excerpt (≤80 words)** using `…` for any cut.
3. Add a new object to `content/clauses.json`:
   ```json
   {
     "id": "eu-aia-art5-1f",
     "framework": "EU AI Act",
     "code": "EU-AIA",
     "ref": "Article 5(1)(f)",
     "title": "Emotion recognition ban in workplace & schools",
     "excerpt": "<VERBATIM excerpt from tools/chunks.json, <=80 words>",
     "plain_english": "<One clear sentence>",
     "source_url": "https://artificialintelligenceact.eu/article/5/",
     "page": 51,
     "in_force": "2 Feb 2025"
   }
   ```
4. Reference the new clause `id` inside a prompt in `content/modules.json` (`clause_prompts[].clause_ids`) or a scenario in `content/scenarios.json`.

---

## Screenshots

| Home (`390×844` mobile) | Inline Clause Cards (`390×844`) | Guided Case Exercise (`390×844`) |
| :---: | :---: | :---: |
| ![Home mobile view](.github/screenshots/home-mobile.png) | ![Expandable verbatim clause cards](.github/screenshots/module-clauses.png) | ![Interactive case exercise](.github/screenshots/case-exercise.png) |
