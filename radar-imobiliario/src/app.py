"""Servidor FastAPI para o Dashboard Web Local do Radar Imobiliário."""

from __future__ import annotations

import logging
import threading
from pathlib import Path
from typing import Literal
from urllib.parse import urlparse

from fastapi import BackgroundTasks, FastAPI, HTTPException, Query, Request
from fastapi.responses import HTMLResponse
from fastapi.templating import Jinja2Templates
from pydantic import BaseModel, Field

from src.database import BASE_DIR, Database
from src.pipeline import load_groups, run_pipeline, save_groups

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
)

app = FastAPI(title="Radar Local de Demanda Imobiliária")
templates = Jinja2Templates(directory=str(BASE_DIR / "templates"))
db = Database()

_scan_lock = threading.Lock()
_scan_running = False


class StatusUpdatePayload(BaseModel):
    status: Literal["NOVO", "CONTATADO", "DESCARTADO"]


class GroupPayload(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    url: str = Field(min_length=12, max_length=400)
    active: bool = True
    max_posts: int = Field(default=15, ge=1, le=50)


def _validate_facebook_url(url: str) -> str:
    parsed = urlparse(url.strip())
    if parsed.scheme not in ("http", "https"):
        raise HTTPException(status_code=400, detail="URL deve começar com https://")
    host = (parsed.hostname or "").lower()
    if host not in ("facebook.com", "www.facebook.com", "m.facebook.com"):
        raise HTTPException(
            status_code=400,
            detail="Informe uma URL válida de grupo em facebook.com.",
        )
    return url.strip()


def _background_scan_worker() -> None:
    global _scan_running
    try:
        run_pipeline(db=db)
    finally:
        with _scan_lock:
            _scan_running = False


@app.get("/", response_class=HTMLResponse)
def dashboard_home(request: Request) -> HTMLResponse:
    return templates.TemplateResponse(
        request=request,
        name="index.html",
        context={
            "stats": db.get_stats(),
            "last_scan": db.get_last_scan_run(),
        },
    )


@app.get("/api/leads")
def api_list_leads(
    status: str = Query(default="NOVO"),
    intent: str = Query(default="TODOS"),
    search: str = Query(default=""),
) -> dict:
    try:
        leads = db.list_leads(status=status, intent_type=intent, search=search)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {
        "leads": leads,
        "stats": db.get_stats(),
    }


@app.patch("/api/leads/{lead_id}/status")
def api_update_lead_status(lead_id: int, payload: StatusUpdatePayload) -> dict:
    updated = db.update_lead_status(lead_id, payload.status)
    if not updated:
        raise HTTPException(status_code=404, detail="Lead não encontrado.")
    return {
        "id": lead_id,
        "status": payload.status,
        "stats": db.get_stats(),
    }


@app.post("/api/scan")
def api_trigger_scan(background_tasks: BackgroundTasks) -> dict:
    global _scan_running
    with _scan_lock:
        if _scan_running:
            return {
                "started": False,
                "running": True,
                "message": "Já existe uma varredura em andamento.",
            }
        _scan_running = True

    background_tasks.add_task(_background_scan_worker)
    return {
        "started": True,
        "running": True,
        "message": "Varredura iniciada em segundo plano.",
    }


@app.get("/api/scan/status")
def api_scan_status() -> dict:
    return {
        "running": _scan_running,
        "last_scan": db.get_last_scan_run(),
        "stats": db.get_stats(),
    }


@app.get("/api/groups")
def api_get_groups() -> dict:
    return {"groups": load_groups()}


@app.post("/api/groups")
def api_add_group(payload: GroupPayload) -> dict:
    clean_url = _validate_facebook_url(payload.url)
    groups = load_groups()
    groups.append(
        {
            "name": payload.name.strip(),
            "url": clean_url,
            "active": payload.active,
            "max_posts": payload.max_posts,
        }
    )
    save_groups(groups)
    return {"groups": groups}
