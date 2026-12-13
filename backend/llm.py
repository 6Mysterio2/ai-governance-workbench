"""
Grounded LLM interface supporting:
  1. Cloud Gemini API (when `GEMINI_API_KEY` is set — ideal for Vercel production)
  2. OpenAI-compatible Cloud API (when `GROQ_API_KEY` or `OPENAI_API_KEY` is set)
  3. Local Ollama (default for $0 local development)
  4. Retrieval-Only Abstention & Excerpt Mode (graceful fallback on Vercel before an API key is added)

Enforces strict grounding rules:
  - Every claim must come exclusively from the retrieved policy chunks.
  - Inline citations reference exact chunk tags [S1], [S2], etc., plus Document & Section.
  - Refuses / abstains explicitly if the retrieved clauses do not support an answer.
"""

from __future__ import annotations

import json
import os
import re
from typing import Any, Dict, List, Optional

import httpx

OLLAMA_BASE_URL = os.getenv("OLLAMA_BASE_URL", "http://localhost:11434")
DEFAULT_OLLAMA_MODEL = os.getenv("OLLAMA_MODEL", "")
GEMINI_MODEL = os.getenv("GEMINI_MODEL", "gemini-3.8-flash")
GEMINI_FALLBACK_MODELS = [
    "gemini-3.8-flash",
    "gemini-3.5-flash",
    "gemini-flash-latest",
    "gemini-3.1-flash-lite",
    "gemini-3.6-flash",
]
OPENAI_COMPAT_MODEL = os.getenv("OPENAI_MODEL", "llama-3.3-70b-versatile")

# Abstention thresholds
MIN_SIMILARITY_THRESHOLD = 0.54
MIN_BM25_SCORE_THRESHOLD = 10.0
MIN_KEYWORD_COVERAGE = 0.42


def _strip_think_blocks(text: str) -> str:
    """Remove any <think>...</think> reasoning tags if a reasoning model emits them."""
    cleaned = re.sub(r"<think>.*?</think>", "", text, flags=re.DOTALL | re.IGNORECASE)
    return cleaned.strip()


def _normalize_citation_tags(text: str) -> str:
    """Normalize accidental parentheses like `(S1)` or `(S1, S2)` into `[S1]` / `[S1, S2]`."""
    return re.sub(r"\((S\d+(?:\s*[,;]\s*S\d+)*)\)", r"[\1]", text)


def _format_context_blocks(chunks: List[Dict[str, Any]], max_chars_per_chunk: int = 1800) -> str:
    """Format retrieved chunks with numbered source tags [S1], [S2], ..."""
    blocks = []
    for idx, c in enumerate(chunks, start=1):
        excerpt = c["text"][:max_chars_per_chunk].strip()
        if len(c["text"]) > max_chars_per_chunk:
            excerpt += "..."
        blocks.append(
            f"[S{idx}] Document: {c['doc_name']} | Section: {c['section']} | Page: {c['page']}\n"
            f"Excerpt: {excerpt}"
        )
    return "\n\n---\n\n".join(blocks)


def _has_sufficient_evidence(chunks: List[Dict[str, Any]]) -> bool:
    """Check whether retrieved chunks pass the hybrid or BM25-only relevance floor."""
    if not chunks:
        return False
    mode = chunks[0].get("retrieval_mode", "hybrid")
    if mode == "hybrid":
        max_sim = max((c.get("vector_similarity", 0.0) for c in chunks), default=0.0)
        return max_sim >= MIN_SIMILARITY_THRESHOLD
    # BM25-only mode (Vercel lightweight serverless)
    max_bm25 = max((c.get("bm25_score", 0.0) for c in chunks), default=0.0)
    max_cov = max((c.get("keyword_coverage", 0.0) for c in chunks), default=0.0)
    return max_bm25 >= MIN_BM25_SCORE_THRESHOLD and max_cov >= MIN_KEYWORD_COVERAGE


class LocalLLMProvider:
    """Unified provider supporting Gemini Cloud API, OpenAI-compatible APIs, Local Ollama, and Retrieval-Only fallback."""

    def __init__(
        self,
        base_url: str = OLLAMA_BASE_URL,
        model: Optional[str] = None,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.model = model or DEFAULT_OLLAMA_MODEL

    def _active_backend(self) -> str:
        if os.getenv("GEMINI_API_KEY"):
            return "gemini"
        if os.getenv("GROQ_API_KEY"):
            return "groq"
        if os.getenv("OPENAI_API_KEY"):
            return "openai"
        if os.getenv("VERCEL"):
            return "retrieval-only"
        return "ollama-local"

    def _pick_best_ollama_model(self, models: List[str]) -> Optional[str]:
        if not models:
            return None
        preferred_order = ["qwen2.5:3b", "qwen2.5:7b", "llama3.2:3b", "gemma3:4b"]
        for pref in preferred_order:
            if pref in models:
                return pref
        return models[0]

    def resolve_ollama_model(self) -> str:
        if self.model:
            return self.model
        try:
            resp = httpx.get(f"{self.base_url}/api/tags", timeout=3.0)
            resp.raise_for_status()
            models = [m["name"] for m in resp.json().get("models", [])]
            chosen = self._pick_best_ollama_model(models)
            if chosen:
                self.model = chosen
                return self.model
        except Exception as exc:
            raise RuntimeError(
                f"Could not connect to Ollama at {self.base_url}. "
                "Make sure Ollama is running (`ollama serve`)."
            ) from exc
        raise RuntimeError(
            "No Ollama models installed. Pull a model first (e.g. `ollama pull qwen2.5:3b`)."
        )

    def check_health(self) -> Dict[str, Any]:
        """Return active provider status for the UI status pill."""
        backend = self._active_backend()
        if backend == "gemini":
            return {"ok": True, "provider": "gemini-cloud", "model": GEMINI_MODEL}
        if backend == "groq":
            return {"ok": True, "provider": "groq-cloud", "model": OPENAI_COMPAT_MODEL}
        if backend == "openai":
            return {
                "ok": True,
                "provider": "openai-cloud",
                "model": os.getenv("OPENAI_MODEL", "gpt-4o-mini"),
            }
        if backend == "retrieval-only":
            return {
                "ok": True,
                "provider": "retrieval-only",
                "model": "Clause Search (Add GEMINI_API_KEY for AI)",
            }

        try:
            resp = httpx.get(f"{self.base_url}/api/tags", timeout=2.5)
            resp.raise_for_status()
            models = [m["name"] for m in resp.json().get("models", [])]
            active = self.model or self._pick_best_ollama_model(models)
            return {
                "ok": bool(active),
                "provider": "ollama-local",
                "model": active,
                "available_models": models,
            }
        except Exception as exc:
            return {
                "ok": False,
                "provider": "ollama-local",
                "model": None,
                "error": str(exc),
            }

    def chat(
        self,
        system_prompt: str,
        user_prompt: str,
        temperature: float = 0.1,
        num_ctx: int = 4096,
        num_predict: int = 420,
        json_mode: bool = False,
    ) -> Optional[str]:
        """
        Dispatch chat completion to Gemini, Groq/OpenAI, or local Ollama.
        Returns None when operating in retrieval-only serverless mode.
        """
        backend = self._active_backend()

        if backend == "gemini":
            api_key = os.environ["GEMINI_API_KEY"]
            gen_cfg: Dict[str, Any] = {
                "temperature": temperature,
                "maxOutputTokens": 4096,
                "thinkingConfig": {"thinkingBudget": 0},
            }
            if json_mode:
                gen_cfg["responseMimeType"] = "application/json"

            payload = {
                "systemInstruction": {"parts": [{"text": system_prompt}]},
                "contents": [{"role": "user", "parts": [{"text": user_prompt}]}],
                "generationConfig": gen_cfg,
            }
            candidates = [GEMINI_MODEL] + [
                m for m in GEMINI_FALLBACK_MODELS if m != GEMINI_MODEL
            ]
            last_err: Optional[Exception] = None
            for candidate in candidates:
                url = f"https://generativelanguage.googleapis.com/v1beta/models/{candidate}:generateContent"
                try:
                    resp = httpx.post(
                        url,
                        headers={"x-goog-api-key": api_key},
                        json=payload,
                        timeout=25.0,
                    )
                    # Retry once without thinkingConfig if a model rejects it
                    if resp.status_code == 400 and "thinkingConfig" in payload["generationConfig"]:
                        fallback_cfg = {k: v for k, v in gen_cfg.items() if k != "thinkingConfig"}
                        resp = httpx.post(
                            url,
                            headers={"x-goog-api-key": api_key},
                            json={**payload, "generationConfig": fallback_cfg},
                            timeout=25.0,
                        )
                    if resp.status_code in (400, 404, 429, 500, 502, 503, 504):
                        last_err = httpx.HTTPStatusError(
                            f"HTTP {resp.status_code} from {candidate}",
                            request=resp.request,
                            response=resp,
                        )
                        continue
                    resp.raise_for_status()
                    data = resp.json()
                    parts = data["candidates"][0]["content"].get("parts", [])
                    answer_parts = [
                        p["text"]
                        for p in parts
                        if p.get("text") and not p.get("thought")
                    ]
                    text = "\n".join(answer_parts) if answer_parts else parts[-1].get("text", "")
                    self.model = candidate
                    return _strip_think_blocks(text)
                except httpx.TimeoutException as exc:
                    last_err = exc
                    continue
            if last_err is not None:
                raise last_err
            raise RuntimeError("No supported Gemini Flash model responded.")

        if backend in ("groq", "openai"):
            api_key = os.getenv("GROQ_API_KEY") or os.environ["OPENAI_API_KEY"]
            base = (
                "https://api.groq.com/openai/v1"
                if backend == "groq"
                else os.getenv("OPENAI_BASE_URL", "https://api.openai.com/v1")
            )
            model_name = (
                OPENAI_COMPAT_MODEL
                if backend == "groq"
                else os.getenv("OPENAI_MODEL", "gpt-4o-mini")
            )
            resp = httpx.post(
                f"{base}/chat/completions",
                headers={"Authorization": f"Bearer {api_key}"},
                json={
                    "model": model_name,
                    "temperature": temperature,
                    "max_tokens": 900,
                    "messages": [
                        {"role": "system", "content": system_prompt},
                        {"role": "user", "content": user_prompt},
                    ],
                },
                timeout=60.0,
            )
            resp.raise_for_status()
            text = resp.json()["choices"][0]["message"]["content"]
            self.model = model_name
            return _strip_think_blocks(text)

        if backend == "retrieval-only":
            self.model = "retrieval-only"
            return None

        # Local Ollama
        model_name = self.resolve_ollama_model()
        payload = {
            "model": model_name,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_prompt},
            ],
            "stream": False,
            "think": False,
            "options": {
                "temperature": temperature,
                "num_ctx": num_ctx,
                "num_predict": num_predict,
            },
        }
        resp = httpx.post(f"{self.base_url}/api/chat", json=payload, timeout=180.0)
        if resp.status_code == 400:
            payload.pop("think", None)
            resp = httpx.post(f"{self.base_url}/api/chat", json=payload, timeout=180.0)
        resp.raise_for_status()
        content = resp.json()["message"]["content"]
        return _strip_think_blocks(content)

    def answer_policy_question(
        self, question: str, chunks: List[Dict[str, Any]]
    ) -> Dict[str, Any]:
        """
        Generate a strictly grounded answer with inline [S#] citations,
        or refuse cleanly if retrieved excerpts do not support the question.
        """
        if not _has_sufficient_evidence(chunks):
            return {
                "answer": (
                    "Refused — Not supported by the indexed documents.\n\n"
                    "The policy corpus currently loaded (EU AI Act, NIST AI RMF 1.0, "
                    "NIST AI 600-1, HK PCPD Model Framework, and Singapore IMDA GenAI Framework) "
                    "did not return clauses relevant enough to support a grounded answer."
                ),
                "refused": True,
                "cited_tags": [],
                "model": self.check_health().get("model"),
            }

        system_prompt = (
            "You are a careful AI Governance & Regulatory Research Assistant.\n"
            "STRICT GROUNDING RULES:\n"
            "1. Answer ONLY using facts explicitly stated in the provided SOURCE EXCERPTS ([S1], [S2], etc.).\n"
            "2. Cite every factual claim inline using SQUARE BRACKETS like [S1] or [S2] (never parentheses).\n"
            "3. NEVER invent article numbers, legal thresholds, dates, or policy rules from memory.\n"
            "4. If the provided excerpts do NOT contain enough information to answer the question—even partially—begin your response with:\n"
            "   'NOT SUPPORTED BY INDEXED SOURCES:' and clearly explain what the excerpts do and do not cover.\n"
            "5. Keep your answer concise (120–180 words, bullet points where helpful) and readable."
        )

        max_chars = 5000 if self._active_backend() in ("gemini", "groq", "openai") else 1800
        context_str = _format_context_blocks(chunks, max_chars_per_chunk=max_chars)
        user_prompt = (
            f"QUESTION:\n{question}\n\n"
            f"SOURCE EXCERPTS:\n{context_str}\n\n"
            "Provide a clear, concise answer grounded strictly in the excerpts above with [S#] citations."
        )

        raw = self.chat(system_prompt, user_prompt, temperature=0.1, num_predict=300)
        if raw is None:
            # Retrieval-only cloud mode (before GEMINI_API_KEY is added in Vercel)
            top = chunks[:3]
            bullets = "\n".join(
                f"- [S{i}] {c['short_name']} ({c['section']}, p. {c['page']}): {c['text'][:240].strip()}..."
                for i, c in enumerate(top, start=1)
            )
            return {
                "answer": (
                    "Retrieval-Only Mode (No cloud LLM API key configured on Vercel yet).\n\n"
                    "Matching policy clauses retrieved directly from the indexed corpus:\n"
                    f"{bullets}\n\n"
                    "Add a free GEMINI_API_KEY in Vercel Project Settings → Environment Variables to enable live AI synthesis."
                ),
                "refused": False,
                "cited_tags": [f"[S{i}]" for i in range(1, len(top) + 1)],
                "model": "BM25 Retrieval Mode",
            }

        raw_answer = _normalize_citation_tags(raw)
        refused = raw_answer.upper().startswith("NOT SUPPORTED BY INDEXED SOURCES")
        cited_tags = sorted(
            set(
                re.findall(
                    r"S\d+",
                    " ".join(re.findall(r"\[S\d+(?:\s*[,;]\s*S\d+)*\]", raw_answer)),
                )
            )
        )
        cited_tags = [f"[{t}]" for t in cited_tags]

        return {
            "answer": raw_answer,
            "refused": refused,
            "cited_tags": cited_tags,
            "model": self.model,
        }

    def simulate_scenario(
        self, scenario_text: str, chunks: List[Dict[str, Any]]
    ) -> Dict[str, Any]:
        """
        Analyze an AI deployment case study strictly against retrieved policy clauses
        and return structured Risk Tier, Applicable Frameworks, Obligations, and Gaps.
        """
        if not _has_sufficient_evidence(chunks):
            return {
                "refused": True,
                "risk_tier": "Insufficient Policy Evidence",
                "summary": (
                    "The indexed policy documents did not return strong enough matching "
                    "clauses for this scenario, so the simulator refused to speculate."
                ),
                "applicable_frameworks": [],
                "key_obligations": [],
                "gaps_and_notes": (
                    "Try describing the AI use case, jurisdiction (EU, US, Hong Kong, Singapore), "
                    "or risks (e.g., personal data, hiring, biometrics, GenAI chatbot)."
                ),
                "model": self.check_health().get("model"),
            }

        system_prompt = (
            "You are an AI Governance Scenario Simulator.\n"
            "Analyze the user's AI system scenario strictly using ONLY the provided SOURCE EXCERPTS ([S1]..[Sn]).\n"
            "Return ONLY valid JSON (no markdown fences) matching this exact schema:\n"
            "{\n"
            '  "refused": false,\n'
            '  "risk_tier": "Pick ONE primary tier: Prohibited AI | High-Risk AI | Systemic Risk (GPAI) | Privacy & GenAI Risk | Limited / Transparency Risk",\n'
            '  "summary": "2-3 sentence grounded assessment citing [S#] tags.",\n'
            '  "applicable_frameworks": [\n'
            '    {"framework": "Framework Name", "relevance": "Why it applies with [S#] citation"}\n'
            "  ],\n"
            '  "key_obligations": [\n'
            '    {"title": "Short obligation title", "detail": "Concrete action/rule grounded in excerpts with [S#] citation"}\n'
            "  ],\n"
            '  "gaps_and_notes": "What the indexed excerpts do NOT cover or assumptions to verify."\n'
            "}\n\n"
            "CRITICAL: Cite [S#] using SQUARE BRACKETS in summary, relevance, and detail (never parentheses). Do not confuse neighboring list items (e.g. only cite Employment rules for hiring, not Education). If excerpts do not support assessing this scenario, set "
            '"refused": true and explain why in "summary". Never invent citations or clauses.'
        )

        max_chars = 5000 if self._active_backend() in ("gemini", "groq", "openai") else 1800
        context_str = _format_context_blocks(chunks, max_chars_per_chunk=max_chars)
        user_prompt = (
            f"SCENARIO:\n{scenario_text}\n\n"
            f"SOURCE EXCERPTS:\n{context_str}\n\n"
            "Respond with valid JSON only."
        )

        raw = self.chat(
            system_prompt,
            user_prompt,
            temperature=0.1,
            num_predict=420,
            json_mode=True,
        )
        if raw is None:
            top = chunks[:4]
            seen_fw: List[str] = []
            fw_items = []
            for idx, c in enumerate(top, start=1):
                if c["doc_name"] not in seen_fw:
                    seen_fw.append(c["doc_name"])
                    fw_items.append(
                        {
                            "framework": c["doc_name"],
                            "relevance": f"Matched {c['section']} (p. {c['page']}) [S{idx}].",
                        }
                    )
            return {
                "refused": False,
                "risk_tier": "Retrieval-Only Mode (Add GEMINI_API_KEY for AI Synthesis)",
                "summary": (
                    "Matched relevant policy clauses from the indexed documents ([S1]–[S"
                    f"{len(top)}]). Add a free GEMINI_API_KEY in Vercel Environment Variables to "
                    "generate a full AI obligations breakdown on the hosted site."
                ),
                "applicable_frameworks": fw_items,
                "key_obligations": [
                    {
                        "title": f"{c['short_name']} · {c['section']}",
                        "detail": f"{c['text'][:240].strip()}... [S{i}]",
                    }
                    for i, c in enumerate(top, start=1)
                ],
                "gaps_and_notes": "Running in retrieval-only serverless mode without a cloud LLM API key.",
                "model": "BM25 Retrieval Mode",
            }

        raw_norm = _normalize_citation_tags(raw)
        cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw_norm.strip(), flags=re.IGNORECASE)

        try:
            parsed = json.loads(cleaned)
            parsed["model"] = self.model
            return parsed
        except json.JSONDecodeError:
            return {
                "refused": False,
                "risk_tier": "Policy Assessment (Text Mode)",
                "summary": raw_norm,
                "applicable_frameworks": [],
                "key_obligations": [],
                "gaps_and_notes": "Model returned unstructured text; inspect cited [S#] sources on the right.",
                "model": self.model,
            }
