"""
FastAPI backend serving the 3-page AI Governance portfolio site and RAG endpoints.

Pages:
  - /           -> Course Guide + "Inspect the Law" RAG Sidekick
  - /simulator  -> Interactive AI Governance Scenario Simulator
  - /resources  -> Curated Overall AI Resource Hub

Run from `policy-rag/`:
  uvicorn backend.main:app --reload --port 8000
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from backend.llm import LocalLLMProvider
from backend.retriever import HybridPolicyRetriever

BASE_DIR = Path(__file__).resolve().parent.parent
CONTENT_DIR = BASE_DIR / "content"
FRONTEND_DIR = BASE_DIR / "frontend"

app = FastAPI(
    title="AI Governance Course Guide & Policy RAG",
    description="Local RAG over EU AI Act, NIST AI RMF 1.0, NIST AI 600-1, HK PCPD, and Singapore IMDA.",
    version="1.0.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

# Lazily initialized on first request / startup
_retriever: Optional[HybridPolicyRetriever] = None
_llm = LocalLLMProvider()


def get_retriever() -> HybridPolicyRetriever:
    global _retriever
    if _retriever is None:
        _retriever = HybridPolicyRetriever()
    return _retriever


def load_json_content(filename: str) -> Any:
    path = CONTENT_DIR / filename
    if not path.exists():
        raise HTTPException(status_code=404, detail=f"Missing content file: {filename}")
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


class AskRequest(BaseModel):
    question: str = Field(..., min_length=3, max_length=1500)
    top_k: int = Field(default=4, ge=1, le=12)
    doc_ids: Optional[List[str]] = None


class SimulateRequest(BaseModel):
    scenario_text: str = Field(..., min_length=10, max_length=3000)
    retrieval_query: Optional[str] = Field(default=None, max_length=1500)
    top_k: int = Field(default=5, ge=1, le=12)
    doc_ids: Optional[List[str]] = None


class SearchOnlyRequest(BaseModel):
    query: str = Field(..., min_length=2, max_length=1000)
    top_k: int = Field(default=6, ge=1, le=12)
    doc_ids: Optional[List[str]] = None


@app.on_event("startup")
def startup_warm_index() -> None:
    """Warm up the retriever if the local database has already been built."""
    try:
        get_retriever()
    except Exception as exc:
        print(f"[startup] Retriever not ready yet: {exc}")


@app.get("/api/health")
def api_health() -> Dict[str, Any]:
    """Report database readiness, document stats, and Ollama status."""
    corpus_ready = False
    corpus_stats: Dict[str, Any] = {"total_chunks": 0, "total_documents": 0, "documents": []}
    corpus_error: Optional[str] = None
    try:
        corpus_stats = get_retriever().get_corpus_stats()
        corpus_ready = True
    except Exception as exc:
        corpus_error = str(exc)

    llm_status = _llm.check_health()
    return {
        "status": "ok" if (corpus_ready and llm_status.get("ok")) else "degraded",
        "corpus_ready": corpus_ready,
        "corpus_error": corpus_error,
        "corpus": corpus_stats,
        "llm": llm_status,
    }


@app.get("/api/modules")
def api_modules() -> Any:
    return load_json_content("modules.json")


@app.get("/api/scenarios")
def api_scenarios() -> Any:
    return load_json_content("scenarios.json")


@app.get("/api/resources")
def api_resources() -> Any:
    return load_json_content("resources.json")


@app.post("/api/search-only")
def api_search_only(req: SearchOnlyRequest) -> Dict[str, Any]:
    """Retrieve matching clauses without invoking the LLM (instant retrieval inspection)."""
    try:
        retriever = get_retriever()
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc

    chunks = retriever.search(req.query, top_k=req.top_k, doc_ids=req.doc_ids)
    return {"query": req.query, "chunks": chunks}


@app.post("/api/ask")
def api_ask(req: AskRequest) -> Dict[str, Any]:
    """Answer a policy question strictly grounded in retrieved clauses."""
    try:
        retriever = get_retriever()
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc

    chunks = retriever.search(req.question, top_k=req.top_k, doc_ids=req.doc_ids)
    try:
        result = _llm.answer_policy_question(req.question, chunks)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Local LLM error: {exc}") from exc

    return {
        **result,
        "question": req.question,
        "chunks": chunks,
    }


@app.post("/api/simulate")
def api_simulate(req: SimulateRequest) -> Dict[str, Any]:
    """Evaluate a deployment scenario against indexed AI governance policies."""
    try:
        retriever = get_retriever()
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc

    search_q = req.retrieval_query or req.scenario_text
    chunks = retriever.search(search_q, top_k=req.top_k, doc_ids=req.doc_ids)
    try:
        assessment = _llm.simulate_scenario(req.scenario_text, chunks)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Local LLM error: {exc}") from exc

    return {
        "scenario_text": req.scenario_text,
        "assessment": assessment,
        "chunks": chunks,
    }


# Serve static assets cleanly before HTML routes (matches Vercel FastAPI StaticFiles guidance)
app.mount("/static", StaticFiles(directory=str(FRONTEND_DIR)), name="static")


@app.get("/favicon.ico", include_in_schema=False)
def serve_favicon() -> Response:
    return Response(status_code=204)


# Serve HTML pages cleanly
@app.get("/")
def serve_course_guide() -> FileResponse:
    return FileResponse(FRONTEND_DIR / "index.html")


@app.get("/simulator")
def serve_simulator() -> FileResponse:
    return FileResponse(FRONTEND_DIR / "simulator.html")


@app.get("/resources")
def serve_resources() -> FileResponse:
    return FileResponse(FRONTEND_DIR / "resources.html")
