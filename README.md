# AI Governance Course Guide, Scenario Simulator & Policy RAG

A portfolio web application combining an **AI Governance Course Guide**, an **Interactive Case-Study Scenario Simulator**, and a **Curated AI Resource Hub**—backed by a Retrieval-Augmented Generation (RAG) engine with **strict paragraph citations** and **hallucination refusal**.

## What This Demonstrates
1. **AI Governance Literacy:** A 6-module curriculum connecting technical risks (training compute growth, model evaluations, info-security, automation bias, open- vs. closed-weights debates) to real clauses in the **EU AI Act**, **NIST AI RMF 1.0 + NIST AI 600-1**, **HK PCPD Model Framework**, and **Singapore IMDA GenAI Framework**.
2. **Practical RAG Engineering (Local + Vercel-Ready):**
   - **Structure-aware chunking** (`backend/ingest.py`) along Articles, Sections, and NIST Functions instead of arbitrary token cuts.
   - **Hybrid Search locally / Lightweight BM25 on Vercel** (`backend/retriever.py`): Uses local **ChromaDB** embeddings (`BAAI/bge-small-en-v1.5`) + **BM25** locally, and falls back to lightweight **BM25 + keyword coverage** over `data/chunks.json` in serverless environments.
   - **Strict Grounding & Abstention** (`backend/llm.py`): Uses **Ollama** (`qwen2.5:3b`) locally, **Google Gemini** (`GEMINI_API_KEY`) or **Groq/OpenAI** in the cloud, or **BM25 Retrieval Mode** when no cloud API key is configured.
   - **Retrieval Inspector** in the UI exposing RRF scores, vector similarity / keyword coverage, and BM25 ranks.

## Running Locally ($0, Zero API Keys)
1. Start Ollama and the FastAPI server from `policy-rag/`:
   ```bash
   ollama serve
   .venv/bin/uvicorn backend.main:app --reload --port 8000
   ```
2. Rebuild the policy database anytime you add/update PDFs in `docs/`:
   ```bash
   .venv/bin/python backend/ingest.py
   ```
3. Open `http://localhost:8000` in your browser.

## Deploying to Vercel
This folder is pre-configured and linked to the Vercel project `ai-governance-workbench` (`main.py`, `requirements.txt`, `vercel.json`, `.vercelignore`, `.vercel/project.json`).
1. Log into Vercel CLI once and deploy to production:
   ```bash
   cd policy-rag
   npx vercel login
   npx vercel deploy --prod
   ```
2. *(Optional, for live AI synthesis online)* Add a free `GEMINI_API_KEY` (from Google AI Studio) in **Vercel Dashboard → Project Settings → Environment Variables** and redeploy. Without an API key, the hosted site still runs the Course Guide, AI Resource Hub, Scenario presets, and BM25 clause search/refusal live.
