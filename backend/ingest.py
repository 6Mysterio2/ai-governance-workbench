"""
Structure-aware PDF ingestion pipeline for the AI Policy & Governance RAG app.

Reads all PDFs in `docs/`, parses line-by-line to detect Articles, Chapters,
Annexes, NIST Functions (GOVERN/MAP/MEASURE/MANAGE), Dimensions, and Section
titles, attaches rich metadata (document, section, page number, jurisdiction),
and builds:
  1. A local ChromaDB vector index using `BAAI/bge-small-en-v1.5`
  2. A serialized `data/chunks.json` file for fast BM25 keyword search

Usage:
  python backend/ingest.py
  python backend/ingest.py --target-words 340 --overlap-words 45
"""

from __future__ import annotations

import argparse
import json
import os
import re
from pathlib import Path
from typing import Dict, List, Tuple

import chromadb
import pymupdf
from sentence_transformers import SentenceTransformer

BASE_DIR = Path(__file__).resolve().parent.parent
DOCS_DIR = BASE_DIR / "docs"
DATA_DIR = BASE_DIR / "data"
CHROMA_DIR = DATA_DIR / "chroma_db"
CHUNKS_PATH = DATA_DIR / "chunks.json"

EMBEDDING_MODEL_NAME = "BAAI/bge-small-en-v1.5"
COLLECTION_NAME = "policy_clauses"

# Friendly metadata mapped by filename stem
DOC_METADATA_MAP: Dict[str, Dict[str, str]] = {
    "eu_ai_act": {
        "doc_name": "EU AI Act (Reg. 2024/1689)",
        "jurisdiction": "European Union",
        "short_name": "EU AI Act",
    },
    "nist_ai_rmf_1_0": {
        "doc_name": "NIST AI RMF 1.0 (AI 100-1)",
        "jurisdiction": "United States / International",
        "short_name": "NIST AI RMF 1.0",
    },
    "nist_ai_600_1": {
        "doc_name": "NIST GenAI Profile (AI 600-1)",
        "jurisdiction": "United States / International",
        "short_name": "NIST AI 600-1",
    },
    "hk_pcpd_model_framework": {
        "doc_name": "HK PCPD Model AI Framework",
        "jurisdiction": "Hong Kong",
        "short_name": "HK PCPD",
    },
    "sg_imda_genai_framework": {
        "doc_name": "Singapore IMDA GenAI Framework",
        "jurisdiction": "Singapore / APAC",
        "short_name": "Singapore IMDA",
    },
}

# Running headers / footers to drop cleanly
NOISE_LINE_PATTERNS = [
    re.compile(r"^\d{1,3}$"),
    re.compile(r"^\d{1,3}/\d{1,3}$"),
    re.compile(r"^EN$"),
    re.compile(r"^Page\s+\d+(\s+of\s+\d+)?$", re.IGNORECASE),
    re.compile(r"^OJ\s+L,\s*\d+\.\d+\.\d+.*$"),
    re.compile(r"^ELI:\s*http.*$"),
    re.compile(r"^NIST\s+AI\s+(100-1|600-1)$", re.IGNORECASE),
    re.compile(r"^AI\s+RMF\s+1\.0$", re.IGNORECASE),
    re.compile(r"^MODEL\s+AI\s+GOVERNANCE\s+FRAMEWORK\s+FOR\s+GENERATIVE\s+AI$"),
]

# Two-line headings (e.g. "Article 5" followed by "Prohibited AI practices", or "1.2" followed by title)
TWO_LINE_HEADING_RE = re.compile(
    r"^(Article\s+\d+[a-z]?|CHAPTER\s+[IVXLC]+|ANNEX\s+[IVXLC]+|Section\s+\d+(?:\.\d+)?|Part\s+[IVXLC0-9]+|Dimension\s+\d+|\d+\.\d+|Appendix\s+[A-Z])$",
    re.IGNORECASE,
)

# Single-line structural headings
HEADING_PATTERNS = [
    re.compile(r"^(Article\s+\d+[a-z]?)\b.*$", re.IGNORECASE),
    re.compile(r"^(CHAPTER\s+[IVXLC]+)\b.*$"),
    re.compile(r"^(ANNEX\s+[IVXLC]+)\b.*$"),
    re.compile(r"^(GOVERN|MAP|MEASURE|MANAGE)\s+\d+(?:\.\d+)?\b.*$"),
    re.compile(r"^(Dimension\s+\d+\s*:?.*)$", re.IGNORECASE),
    re.compile(r"^(Section\s+\d+(?:\.\d+)?\s*:?.*)$", re.IGNORECASE),
    re.compile(r"^(Part\s+(?:I|II|III|IV|V|1|2)\s*(?:[:—\-]\s*.*)?)$"),
    re.compile(r"^(Appendix\s+[A-Z](?:\s*[-:—].{3,65})?)$"),
    re.compile(r"^(\d+\.\d+)$"),
    re.compile(r"^(\d+(?:\.\d+){1,2}\s+[A-Z][A-Za-z0-9 ,/&\-()]{3,75})$"),
]


def is_noise_line(line: str) -> bool:
    return any(pat.match(line) for pat in NOISE_LINE_PATTERNS)


def clean_page_lines(raw: str) -> List[str]:
    """Normalize PDF page text into clean non-empty lines without running headers."""
    text = re.sub(r"(\w)-\n(\w)", r"\1\2", raw)
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    cleaned: List[str] = []
    for line in text.split("\n"):
        s = re.sub(r"\s+", " ", line).strip()
        if not s or is_noise_line(s):
            continue
        cleaned.append(s)
    return cleaned


def detect_heading(line: str) -> str | None:
    """Return a clean section label if a line matches a known policy heading."""
    if len(line) < 4 or len(line) > 105:
        return None
    # Sentences ending in periods/semicolons are body prose, not headings
    if line.endswith((".", ";", ",")) and not re.match(r"^(Article|CHAPTER|ANNEX)\b", line, re.IGNORECASE):
        return None
    for pat in HEADING_PATTERNS:
        if pat.match(line):
            return line[:100]
    return None


def looks_like_subtitle(line: str) -> bool:
    """Check if the line immediately after `Article X` / `CHAPTER II` is its title."""
    if not line or len(line) > 95:
        return False
    if line.endswith((".", ";", ",")):
        return False
    if re.match(r"^\(?[0-9a-z]+\)?[.)]", line) and not re.match(r"^[A-Z]", line):
        return False
    if detect_heading(line):
        return False
    # Typically starts with a capital letter and has no sentence-ending period
    return bool(re.match(r"^[A-Z][A-Za-z0-9 ,/&\-()‘’'\"–]+$", line))


def extract_sections_from_pdf(pdf_path: Path) -> List[Tuple[int, str, str]]:
    """
    Walk lines across every page and emit (page_number, section_label, paragraph_text)
    with accurate heading detection even across single-newline PyMuPDF output.
    """
    doc = pymupdf.open(pdf_path)
    is_eu_act = pdf_path.stem.lower() == "eu_ai_act"

    # Build a fallback page -> bookmark section map from the PDF's own TOC if present
    toc_by_page: Dict[int, str] = {}
    for level, title, page_num in doc.get_toc():
        clean_title = re.sub(r"\s+", " ", title).strip()
        if clean_title and len(clean_title) <= 100 and level >= 1:
            # Prefer more specific (deeper) heading on that page
            toc_by_page[page_num] = clean_title

    records: List[Tuple[int, str, str]] = []
    current_section = "Introduction / Overview"
    explicit_heading_seen = False
    para_lines: List[str] = []
    para_page = 1

    def flush_para() -> None:
        nonlocal para_lines
        if not para_lines:
            return
        text = " ".join(para_lines).strip()
        para_lines = []
        if len(text) >= 25:
            records.append((para_page, current_section, text))

    for page_idx in range(len(doc)):
        page_num = page_idx + 1
        raw_page_text = doc[page_idx].get_text("text")
        lines = clean_page_lines(raw_page_text)
        if not lines:
            continue

        # Skip section-state updates on Table of Contents pages so trailing TOC items don't bleed forward
        raw_lines = [ln.strip() for ln in raw_page_text.splitlines() if ln.strip()]
        is_toc_page = (
            "table of contents" in raw_page_text.lower()
            or (page_num <= 6 and sum(1 for ln in raw_lines if re.fullmatch(r"\d{1,3}", ln)) >= 4)
        )

        if page_num in toc_by_page and not explicit_heading_seen and not is_toc_page:
            current_section = toc_by_page[page_num]

        i = 0
        while i < len(lines):
            line = lines[i]

            # Track EU Recitals like "(1) The purpose of this Regulation..." (EU AI Act only)
            if is_eu_act and not explicit_heading_seen and re.match(r"^\(\d{1,3}\)\s+[A-Z]", line):
                flush_para()
                para_page = page_num
                rec_tag = re.match(r"^(\(\d{1,3}\))", line).group(1)
                current_section = f"Recital {rec_tag}"
                para_lines.append(line)
                i += 1
                continue

            heading = None if is_toc_page else detect_heading(line)
            if heading:
                flush_para()
                para_page = page_num
                full_heading = heading

                # Combine "Article 5" + "Prohibited AI practices" or "1.2" + "Governance Considerations..."
                if TWO_LINE_HEADING_RE.match(heading) and i + 1 < len(lines) and looks_like_subtitle(lines[i + 1]):
                    full_heading = f"{heading} — {lines[i + 1]}"
                    i += 1

                current_section = full_heading
                if heading.lower().startswith(("article ", "chapter ", "annex ")):
                    explicit_heading_seen = True

                para_lines.append(full_heading)
                i += 1
                continue

            if not para_lines:
                para_page = page_num
            para_lines.append(line)
            if len(" ".join(para_lines).split()) >= 140 and line.endswith("."):
                flush_para()
            i += 1

    flush_para()
    doc.close()
    return records


def build_chunks_for_pdf(
    pdf_path: Path,
    target_words: int = 340,
    max_words: int = 480,
    overlap_words: int = 45,
) -> List[Dict]:
    """
    Group section paragraphs into structure-aware chunks.

    Flushes immediately when a new Article/Section starts (preventing Article 4
    from swallowing Article 5), and keeps long sections within `target_words`.
    """
    stem = pdf_path.stem.lower()
    meta = DOC_METADATA_MAP.get(
        stem,
        {
            "doc_name": pdf_path.stem.replace("_", " ").title(),
            "jurisdiction": "International",
            "short_name": pdf_path.stem.replace("_", " ").title(),
        },
    )

    records = extract_sections_from_pdf(pdf_path)
    chunks: List[Dict] = []

    buf_texts: List[str] = []
    buf_words = 0
    buf_section = ""
    buf_page_start = 1
    buf_page_end = 1

    def flush_buffer() -> None:
        nonlocal buf_texts, buf_words, buf_section, buf_page_start, buf_page_end
        if not buf_texts:
            return
        full_text = " ".join(buf_texts).strip()
        word_cnt = len(full_text.split())
        if word_cnt < 15:
            buf_texts = []
            buf_words = 0
            return

        chunk_idx = len(chunks) + 1
        chunk_id = f"{stem}__p{buf_page_start:03d}__c{chunk_idx:04d}"
        chunks.append(
            {
                "chunk_id": chunk_id,
                "doc_id": stem,
                "doc_name": meta["doc_name"],
                "short_name": meta["short_name"],
                "jurisdiction": meta["jurisdiction"],
                "section": buf_section or f"Page {buf_page_start}",
                "page": buf_page_start,
                "page_end": buf_page_end,
                "word_count": word_cnt,
                "text": full_text,
            }
        )
        buf_texts = []
        buf_words = 0

    for page_num, section, para in records:
        para_words = len(para.split())

        if para_words > max_words:
            flush_buffer()
            sentences = re.split(r"(?<=[.!?])\s+", para)
            temp_words: List[str] = []
            for sent in sentences:
                sent_words = sent.split()
                if len(temp_words) + len(sent_words) > target_words and temp_words:
                    buf_texts = [" ".join(temp_words)]
                    buf_words = len(temp_words)
                    buf_section = section
                    buf_page_start = page_num
                    buf_page_end = page_num
                    flush_buffer()
                    temp_words = temp_words[-overlap_words:] if overlap_words > 0 else []
                temp_words.extend(sent_words)
            if temp_words:
                buf_texts = [" ".join(temp_words)]
                buf_words = len(temp_words)
                buf_section = section
                buf_page_start = page_num
                buf_page_end = page_num
                flush_buffer()
            continue

        # Avoid flushing tiny 2-recital fragments, but ALWAYS flush on Article/Chapter/NIST/Dimension boundaries
        is_major_boundary = (
            section != buf_section
            and (
                not (section.startswith("Recital ") and buf_section.startswith("Recital "))
                or buf_words >= 180
            )
        )
        would_overflow = bool(buf_texts and (buf_words + para_words > max_words))

        if (is_major_boundary and buf_words >= 15) or would_overflow:
            prev_tail = ""
            if not is_major_boundary and overlap_words > 0 and buf_texts:
                prev_words = " ".join(buf_texts).split()
                prev_tail = " ".join(prev_words[-overlap_words:])
            flush_buffer()
            if prev_tail:
                buf_texts.append(prev_tail)
                buf_words += len(prev_tail.split())

        if not buf_texts:
            buf_section = section
            buf_page_start = page_num

        buf_texts.append(para)
        buf_words += para_words
        buf_page_end = page_num

        if buf_words >= target_words:
            flush_buffer()

    flush_buffer()
    return chunks


def load_embedder() -> SentenceTransformer:
    try:
        os.environ.setdefault("HF_HUB_OFFLINE", "1")
        return SentenceTransformer(EMBEDDING_MODEL_NAME, local_files_only=True)
    except Exception:
        os.environ["HF_HUB_OFFLINE"] = "0"
        return SentenceTransformer(EMBEDDING_MODEL_NAME)


def ingest_all(target_words: int = 340, overlap_words: int = 45) -> None:
    """Ingest all PDFs in `docs/` into ChromaDB and `data/chunks.json`."""
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    DOCS_DIR.mkdir(parents=True, exist_ok=True)

    pdf_files = sorted(DOCS_DIR.glob("*.pdf"))
    if not pdf_files:
        raise FileNotFoundError(f"No PDF files found in {DOCS_DIR}")

    all_chunks: List[Dict] = []
    for pdf_path in pdf_files:
        print(f"Parsing {pdf_path.name}...")
        doc_chunks = build_chunks_for_pdf(
            pdf_path, target_words=target_words, overlap_words=overlap_words
        )
        print(f"  -> {len(doc_chunks)} structure-aware chunks")
        all_chunks.extend(doc_chunks)

    print(f"\nTotal chunks across {len(pdf_files)} documents: {len(all_chunks)}")

    with open(CHUNKS_PATH, "w", encoding="utf-8") as f:
        json.dump(all_chunks, f, ensure_ascii=False, indent=2)
    print(f"Saved chunks metadata to {CHUNKS_PATH}")

    print(f"Loading local embedding model ({EMBEDDING_MODEL_NAME})...")
    embedder = load_embedder()

    texts = [c["text"] for c in all_chunks]
    print("Computing embeddings locally...")
    embeddings = embedder.encode(
        texts,
        batch_size=32,
        show_progress_bar=True,
        normalize_embeddings=True,
    )

    client = chromadb.PersistentClient(path=str(CHROMA_DIR))
    try:
        client.delete_collection(COLLECTION_NAME)
    except Exception:
        pass

    collection = client.create_collection(
        name=COLLECTION_NAME,
        metadata={"hnsw:space": "cosine"},
    )

    batch_size = 200
    for start in range(0, len(all_chunks), batch_size):
        end = start + batch_size
        batch = all_chunks[start:end]
        collection.add(
            ids=[c["chunk_id"] for c in batch],
            documents=[c["text"] for c in batch],
            embeddings=[e.tolist() for e in embeddings[start:end]],
            metadatas=[
                {
                    "doc_id": c["doc_id"],
                    "doc_name": c["doc_name"],
                    "short_name": c["short_name"],
                    "jurisdiction": c["jurisdiction"],
                    "section": c["section"],
                    "page": c["page"],
                    "page_end": c["page_end"],
                    "word_count": c["word_count"],
                }
                for c in batch
            ],
        )

    print(f"Indexed {collection.count()} chunks into ChromaDB at {CHROMA_DIR}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Ingest AI policy PDFs into local RAG store.")
    parser.add_argument("--target-words", type=int, default=340, help="Target words per chunk")
    parser.add_argument("--overlap-words", type=int, default=45, help="Word overlap within sections")
    args = parser.parse_args()
    ingest_all(target_words=args.target_words, overlap_words=args.overlap_words)
