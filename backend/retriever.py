"""
Hybrid search engine combining ChromaDB semantic vector search and BM25 keyword search,
with automatic lightweight BM25-only fallback for serverless deployment (Vercel).

Why Hybrid Search matters for AI Policy & Legal text:
  - Semantic search catches synonyms ("human-in-the-loop" <-> "human oversight").
  - BM25 catches exact statutory references ("Article 5", "10^25", "PCPD", "TEVV").
  - Reciprocal Rank Fusion (RRF) merges both rankings cleanly.
"""

from __future__ import annotations

import json
import os
import re
from pathlib import Path
from typing import Any, Dict, List, Optional, Set

# Avoid slow Hugging Face Hub network checks once the embedding model is cached locally
os.environ.setdefault("HF_HUB_OFFLINE", "1")

from rank_bm25 import BM25Okapi

try:
    import chromadb
    from sentence_transformers import SentenceTransformer

    HAS_VECTOR_DEPS = True
except ImportError:
    chromadb = None  # type: ignore[assignment]
    SentenceTransformer = None  # type: ignore[assignment]
    HAS_VECTOR_DEPS = False

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR / "data"
CHROMA_DIR = DATA_DIR / "chroma_db"
CHUNKS_PATH = DATA_DIR / "chunks.json"

EMBEDDING_MODEL_NAME = "BAAI/bge-small-en-v1.5"
COLLECTION_NAME = "policy_clauses"
BGE_QUERY_PREFIX = "Represent this sentence for searching relevant passages: "

STOPWORDS: Set[str] = {
    "a", "an", "and", "are", "as", "at", "be", "by", "can", "do", "does",
    "for", "from", "give", "how", "in", "into", "is", "it", "its", "of",
    "on", "or", "should", "such", "that", "the", "their", "these", "this",
    "to", "under", "what", "when", "where", "which", "who", "with", "would",
}


def tokenize(text: str) -> List[str]:
    """Simple alphanumeric + superscript tokenizer for legal/policy BM25 matching."""
    return re.findall(r"[a-z0-9]+(?:[.\-^][a-z0-9]+)*", text.lower())


def content_tokens(text: str) -> Set[str]:
    """Extract non-stopword tokens for measuring meaningful query coverage."""
    return {t for t in tokenize(text) if t not in STOPWORDS and len(t) > 1}


class HybridPolicyRetriever:
    """
    Loads `data/chunks.json` + BM25 index (always available), and loads ChromaDB +
    BGE embeddings when running locally with ML dependencies installed.
    """

    def __init__(self) -> None:
        if not CHUNKS_PATH.exists():
            raise RuntimeError(
                "Policy database not built yet. Run `python backend/ingest.py` first."
            )

        with open(CHUNKS_PATH, "r", encoding="utf-8") as f:
            self.chunks: List[Dict[str, Any]] = json.load(f)

        self.chunk_by_id: Dict[str, Dict[str, Any]] = {
            c["chunk_id"]: c for c in self.chunks
        }
        self.chunk_content_tokens: Dict[str, Set[str]] = {
            c["chunk_id"]: content_tokens(f"{c['doc_name']} {c['section']} {c['text']}")
            for c in self.chunks
        }
        self.section_tokens: Dict[str, Set[str]] = {
            c["chunk_id"]: content_tokens(c["section"]) for c in self.chunks
        }
        self.tokenized_corpus = [
            tokenize(f"{c['doc_name']} {c['section']} {c['section']} {c['text']}")
            for c in self.chunks
        ]
        self.bm25 = BM25Okapi(self.tokenized_corpus)

        self.embedder = None
        self.chroma_client = None
        self.collection = None
        self.mode = "bm25-only"

        force_bm25 = os.getenv("RETRIEVER_MODE", "").lower() == "bm25"
        if not force_bm25 and HAS_VECTOR_DEPS and CHROMA_DIR.exists():
            try:
                try:
                    self.embedder = SentenceTransformer(
                        EMBEDDING_MODEL_NAME, local_files_only=True
                    )
                except Exception:
                    os.environ["HF_HUB_OFFLINE"] = "0"
                    self.embedder = SentenceTransformer(EMBEDDING_MODEL_NAME)

                self.chroma_client = chromadb.PersistentClient(path=str(CHROMA_DIR))
                self.collection = self.chroma_client.get_collection(COLLECTION_NAME)
                self.mode = "hybrid"
            except Exception as exc:
                print(f"[retriever] Falling back to BM25-only mode: {exc}")
                self.embedder = None
                self.collection = None
                self.mode = "bm25-only"

    def get_corpus_stats(self) -> Dict[str, Any]:
        """Return per-document chunk counts and metadata for the UI & inspector."""
        docs: Dict[str, Dict[str, Any]] = {}
        for c in self.chunks:
            doc_id = c["doc_id"]
            if doc_id not in docs:
                docs[doc_id] = {
                    "doc_id": doc_id,
                    "doc_name": c["doc_name"],
                    "short_name": c["short_name"],
                    "jurisdiction": c["jurisdiction"],
                    "chunk_count": 0,
                    "max_page": 0,
                }
            docs[doc_id]["chunk_count"] += 1
            docs[doc_id]["max_page"] = max(
                docs[doc_id]["max_page"], int(c.get("page_end", c["page"]))
            )

        return {
            "mode": self.mode,
            "total_chunks": len(self.chunks),
            "total_documents": len(docs),
            "documents": list(docs.values()),
        }

    def search(
        self,
        query: str,
        top_k: int = 6,
        doc_ids: Optional[List[str]] = None,
        candidate_k: int = 24,
    ) -> List[Dict[str, Any]]:
        """
        Execute hybrid search (Vector + BM25 via RRF) when available, or BM25 +
        keyword coverage ranking in lightweight serverless environments.
        """
        allowed_docs = set(doc_ids) if doc_ids else None
        q_content = content_tokens(query)

        # 1. Semantic vector search (when ChromaDB + SentenceTransformer are active)
        vec_ranks: Dict[str, int] = {}
        vec_sims: Dict[str, float] = {}
        if self.mode == "hybrid" and self.embedder is not None and self.collection is not None:
            query_emb = self.embedder.encode(
                BGE_QUERY_PREFIX + query,
                normalize_embeddings=True,
            ).tolist()

            where_filter = None
            if allowed_docs and len(allowed_docs) == 1:
                where_filter = {"doc_id": next(iter(allowed_docs))}
            elif allowed_docs and len(allowed_docs) > 1:
                where_filter = {"doc_id": {"$in": list(allowed_docs)}}

            vec_res = self.collection.query(
                query_embeddings=[query_emb],
                n_results=min(candidate_k, len(self.chunks)),
                where=where_filter,
                include=["distances"],
            )

            if vec_res and vec_res.get("ids") and vec_res["ids"][0]:
                for rank_idx, cid in enumerate(vec_res["ids"][0], start=1):
                    dist = vec_res["distances"][0][rank_idx - 1]
                    sim = max(0.0, 1.0 - float(dist))
                    vec_ranks[cid] = rank_idx
                    vec_sims[cid] = round(sim, 4)

        # 2. BM25 lexical search (always available)
        q_tokens = tokenize(query)
        bm25_scores = (
            self.bm25.get_scores(q_tokens) if q_tokens else [0.0] * len(self.chunks)
        )
        scored_indices = sorted(
            range(len(self.chunks)),
            key=lambda i: bm25_scores[i],
            reverse=True,
        )

        bm25_ranks: Dict[str, int] = {}
        bm25_raw: Dict[str, float] = {}
        rank_counter = 0
        for idx in scored_indices:
            chunk = self.chunks[idx]
            if allowed_docs and chunk["doc_id"] not in allowed_docs:
                continue
            score = float(bm25_scores[idx])
            if score <= 0:
                break
            rank_counter += 1
            bm25_ranks[chunk["chunk_id"]] = rank_counter
            bm25_raw[chunk["chunk_id"]] = round(score, 2)
            if rank_counter >= candidate_k:
                break

        # 3. Reciprocal Rank Fusion (or BM25 + coverage blend when BM25-only)
        rrf_k = 60
        candidate_ids = set(vec_ranks.keys()) | set(bm25_ranks.keys())
        fused: List[Dict[str, Any]] = []

        for cid in candidate_ids:
            chunk = self.chunk_by_id[cid]
            v_rank = vec_ranks.get(cid)
            b_rank = bm25_ranks.get(cid)

            c_tokens = self.chunk_content_tokens.get(cid, set())
            coverage = (
                round(len(q_content & c_tokens) / len(q_content), 3)
                if q_content
                else 0.0
            )

            rrf = 0.0
            if v_rank is not None:
                rrf += 1.0 / (rrf_k + v_rank)
            if b_rank is not None:
                rrf += 1.0 / (rrf_k + b_rank)
            if self.mode == "bm25-only":
                # Reward chunks covering query terms, matching section headings, and opening section clauses
                s_tokens = self.section_tokens.get(cid, set())
                sec_cov = len(q_content & s_tokens) / len(q_content) if q_content else 0.0
                rrf += coverage * 0.015 + sec_cov * 0.014
                if c_tokens and chunk["text"].startswith(chunk["section"]):
                    rrf += 0.006

            fused.append(
                {
                    **chunk,
                    "retrieval_mode": self.mode,
                    "rrf_score": round(rrf, 5),
                    "vector_similarity": vec_sims.get(cid, 0.0),
                    "vector_rank": v_rank,
                    "bm25_score": bm25_raw.get(cid, 0.0),
                    "bm25_rank": b_rank,
                    "keyword_coverage": coverage,
                }
            )

        fused.sort(
            key=lambda item: (item["rrf_score"], item["vector_similarity"], item["bm25_score"]),
            reverse=True,
        )
        return fused[:top_k]


if __name__ == "__main__":
    import sys

    q = " ".join(sys.argv[1:]) or "What AI practices are prohibited under Article 5?"
    retriever = HybridPolicyRetriever()
    hits = retriever.search(q, top_k=5)
    print(f"Mode: {retriever.mode} | Query: {q}\n")
    for idx, h in enumerate(hits, start=1):
        print(
            f"[{idx}] {h['short_name']} | {h['section']} (p. {h['page']}) "
            f"| sim={h['vector_similarity']} | bm25={h['bm25_score']} | cov={h['keyword_coverage']}"
        )
        print(f"    {h['text'][:200]}...\n")
