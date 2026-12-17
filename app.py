"""Root Vercel FastAPI entrypoint for PitWall Tempo."""

from fastapi import FastAPI

from src.app import app as _app

app: FastAPI = _app

__all__ = ["app"]
