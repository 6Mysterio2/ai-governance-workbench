"""Vercel FastAPI entrypoint exposing the shared application."""

from backend.main import app

__all__ = ["app"]
