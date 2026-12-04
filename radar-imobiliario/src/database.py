"""Módulo de persistência local em SQLite e deduplicação de posts."""

from __future__ import annotations

import hashlib
import re
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR / "data"
DEFAULT_DB_PATH = DATA_DIR / "leads.db"

VALID_STATUSES = ("NOVO", "CONTATADO", "DESCARTADO")
VALID_INTENTS = ("COMPRA", "ALUGUEL", "PERMUTA_OU_OUTRO")

_POST_ID_PATTERNS = (
    re.compile(r"/posts/(\d+)"),
    re.compile(r"/permalink/(\d+)"),
    re.compile(r"[?&]multi_permalinks=(\d+)"),
    re.compile(r"story_fbid=(\d+)"),
)


def extract_post_id(post_url: str | None) -> str | None:
    """Extrai o identificador numérico do post a partir da URL do Facebook."""
    if not post_url:
        return None
    for pattern in _POST_ID_PATTERNS:
        match = pattern.search(post_url)
        if match:
            return match.group(1)
    return None


def normalize_text(text: str) -> str:
    """Normaliza espaços e capitalização para gerar hash determinístico."""
    collapsed = re.sub(r"\s+", " ", (text or "").strip().lower())
    return collapsed


def compute_post_hash(
    group_url: str,
    raw_text: str,
    post_url: str | None = None,
) -> str:
    """Gera SHA256 usando post_id da URL ou (group_url + texto normalizado)."""
    post_id = extract_post_id(post_url)
    if post_id:
        seed = f"fb_post_id:{post_id}"
    else:
        clean_group = (group_url or "").split("?", 1)[0].rstrip("/").lower()
        seed = f"{clean_group}::{normalize_text(raw_text)}"
    return hashlib.sha256(seed.encode("utf-8")).hexdigest()


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")


class Database:
    """Wrapper seguro de acesso ao SQLite com consultas parametrizadas."""

    def __init__(self, db_path: Path | str = DEFAULT_DB_PATH) -> None:
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self.init_db()

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        conn = sqlite3.connect(self.db_path, timeout=15)
        conn.row_factory = sqlite3.Row
        try:
            yield conn
            conn.commit()
        finally:
            conn.close()

    def init_db(self) -> None:
        """Cria tabelas principais de deduplicação, leads e histórico de varredura."""
        with self._connect() as conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS raw_posts_seen (
                    post_hash TEXT PRIMARY KEY,
                    seen_at DATETIME NOT NULL
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS leads (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    post_hash TEXT UNIQUE NOT NULL,
                    group_name TEXT NOT NULL,
                    author_name TEXT NOT NULL,
                    author_url TEXT NULL,
                    post_url TEXT NOT NULL,
                    raw_text TEXT NOT NULL,
                    intent_type TEXT NOT NULL,
                    confidence_score INTEGER NOT NULL,
                    property_type TEXT NOT NULL,
                    location_mentioned TEXT NOT NULL,
                    budget_mentioned TEXT NOT NULL,
                    contact_in_text TEXT NULL,
                    summary TEXT NOT NULL,
                    suggested_opener TEXT NOT NULL,
                    status TEXT NOT NULL DEFAULT 'NOVO',
                    captured_at DATETIME NOT NULL
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS scan_runs (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    started_at DATETIME NOT NULL,
                    finished_at DATETIME NULL,
                    status TEXT NOT NULL,
                    posts_collected INTEGER NOT NULL DEFAULT 0,
                    posts_new INTEGER NOT NULL DEFAULT 0,
                    leads_created INTEGER NOT NULL DEFAULT 0,
                    checkpoint_alert INTEGER NOT NULL DEFAULT 0,
                    message TEXT NULL
                )
                """
            )
            conn.execute(
                "CREATE INDEX IF NOT EXISTS idx_leads_status ON leads (status)"
            )
            conn.execute(
                "CREATE INDEX IF NOT EXISTS idx_leads_intent ON leads (intent_type)"
            )
            conn.execute(
                "CREATE INDEX IF NOT EXISTS idx_leads_captured_at ON leads (captured_at DESC)"
            )

    def is_post_seen(self, post_hash: str) -> bool:
        """Retorna True se o post já foi processado anteriormente."""
        with self._connect() as conn:
            row = conn.execute(
                "SELECT 1 FROM raw_posts_seen WHERE post_hash = ? LIMIT 1",
                (post_hash,),
            ).fetchone()
            return row is not None

    def filter_unseen_hashes(self, post_hashes: list[str]) -> set[str]:
        """Retorna o subconjunto de hashes que ainda não constam em raw_posts_seen."""
        if not post_hashes:
            return set()
        unique_hashes = list(dict.fromkeys(post_hashes))
        placeholders = ",".join("?" for _ in unique_hashes)
        with self._connect() as conn:
            rows = conn.execute(
                f"SELECT post_hash FROM raw_posts_seen WHERE post_hash IN ({placeholders})",
                unique_hashes,
            ).fetchall()
        seen = {row["post_hash"] for row in rows}
        return {h for h in unique_hashes if h not in seen}

    def mark_posts_seen(self, post_hashes: list[str]) -> None:
        """Registra hashes já avaliados para economizar cota do Gemini Free Tier."""
        if not post_hashes:
            return
        now = _utc_now_iso()
        with self._connect() as conn:
            conn.executemany(
                "INSERT OR IGNORE INTO raw_posts_seen (post_hash, seen_at) VALUES (?, ?)",
                [(h, now) for h in post_hashes],
            )

    def insert_lead(self, lead: dict[str, Any]) -> int | None:
        """Insere um novo lead qualificado, ignorando duplicatas por post_hash."""
        intent = lead.get("intent_type", "PERMUTA_OU_OUTRO")
        if intent not in VALID_INTENTS:
            intent = "PERMUTA_OU_OUTRO"

        status = lead.get("status", "NOVO")
        if status not in VALID_STATUSES:
            status = "NOVO"

        score = max(0, min(100, int(lead.get("confidence_score", 0))))
        captured_at = lead.get("captured_at") or _utc_now_iso()

        with self._connect() as conn:
            cursor = conn.execute(
                """
                INSERT OR IGNORE INTO leads (
                    post_hash, group_name, author_name, author_url, post_url,
                    raw_text, intent_type, confidence_score, property_type,
                    location_mentioned, budget_mentioned, contact_in_text,
                    summary, suggested_opener, status, captured_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    lead["post_hash"],
                    lead["group_name"],
                    lead["author_name"],
                    lead.get("author_url"),
                    lead["post_url"],
                    lead["raw_text"],
                    intent,
                    score,
                    lead.get("property_type") or "Não especificado",
                    lead.get("location_mentioned") or "Não informado",
                    lead.get("budget_mentioned") or "Não informado",
                    lead.get("contact_in_text"),
                    lead["summary"],
                    lead["suggested_opener"],
                    status,
                    captured_at,
                ),
            )
            return cursor.lastrowid if cursor.rowcount > 0 else None

    def list_leads(
        self,
        status: str | None = "NOVO",
        intent_type: str | None = None,
        search: str | None = None,
    ) -> list[dict[str, Any]]:
        """Lista leads com filtros opcionais de status, intenção e busca textual."""
        clauses: list[str] = []
        params: list[Any] = []

        if status and status != "TODOS":
            if status not in VALID_STATUSES:
                raise ValueError(f"Status inválido: {status}")
            clauses.append("status = ?")
            params.append(status)

        if intent_type and intent_type != "TODOS":
            if intent_type not in VALID_INTENTS:
                raise ValueError(f"Intenção inválida: {intent_type}")
            clauses.append("intent_type = ?")
            params.append(intent_type)

        if search and search.strip():
            term = f"%{search.strip()}%"
            clauses.append(
                "(author_name LIKE ? OR group_name LIKE ? OR summary LIKE ? "
                "OR location_mentioned LIKE ? OR property_type LIKE ? OR raw_text LIKE ?)"
            )
            params.extend([term] * 6)

        where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        query = (
            f"SELECT * FROM leads {where_sql} "
            "ORDER BY datetime(captured_at) DESC, confidence_score DESC"
        )
        with self._connect() as conn:
            rows = conn.execute(query, params).fetchall()
            return [dict(row) for row in rows]

    def update_lead_status(self, lead_id: int, new_status: str) -> bool:
        """Atualiza o status de atendimento de um lead."""
        if new_status not in VALID_STATUSES:
            raise ValueError(f"Status inválido: {new_status}")
        with self._connect() as conn:
            cursor = conn.execute(
                "UPDATE leads SET status = ? WHERE id = ?",
                (new_status, lead_id),
            )
            return cursor.rowcount > 0

    def get_stats(self) -> dict[str, int]:
        """Retorna contadores operacionais para o cabeçalho do dashboard."""
        today_prefix = datetime.now(timezone.utc).strftime("%Y-%m-%d")
        with self._connect() as conn:
            novos_hoje = conn.execute(
                "SELECT COUNT(*) AS c FROM leads WHERE status = 'NOVO' AND captured_at LIKE ?",
                (f"{today_prefix}%",),
            ).fetchone()["c"]
            total_novos = conn.execute(
                "SELECT COUNT(*) AS c FROM leads WHERE status = 'NOVO'"
            ).fetchone()["c"]
            total_contatados = conn.execute(
                "SELECT COUNT(*) AS c FROM leads WHERE status = 'CONTATADO'"
            ).fetchone()["c"]
            total_descartados = conn.execute(
                "SELECT COUNT(*) AS c FROM leads WHERE status = 'DESCARTADO'"
            ).fetchone()["c"]
            total_vistos = conn.execute(
                "SELECT COUNT(*) AS c FROM raw_posts_seen"
            ).fetchone()["c"]
        return {
            "novos_hoje": int(novos_hoje),
            "total_novos": int(total_novos),
            "total_contatados": int(total_contatados),
            "total_descartados": int(total_descartados),
            "total_leads": int(total_novos + total_contatados + total_descartados),
            "total_posts_vistos": int(total_vistos),
        }

    def start_scan_run(self) -> int:
        now = _utc_now_iso()
        with self._connect() as conn:
            cursor = conn.execute(
                "INSERT INTO scan_runs (started_at, status, message) VALUES (?, 'RUNNING', ?)",
                (now, "Varredura em andamento..."),
            )
            return int(cursor.lastrowid)

    def finish_scan_run(
        self,
        run_id: int,
        status: str,
        posts_collected: int = 0,
        posts_new: int = 0,
        leads_created: int = 0,
        checkpoint_alert: bool = False,
        message: str = "",
    ) -> None:
        now = _utc_now_iso()
        with self._connect() as conn:
            conn.execute(
                """
                UPDATE scan_runs
                SET finished_at = ?, status = ?, posts_collected = ?,
                    posts_new = ?, leads_created = ?, checkpoint_alert = ?, message = ?
                WHERE id = ?
                """,
                (
                    now,
                    status,
                    posts_collected,
                    posts_new,
                    leads_created,
                    1 if checkpoint_alert else 0,
                    message,
                    run_id,
                ),
            )

    def get_last_scan_run(self) -> dict[str, Any] | None:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM scan_runs ORDER BY id DESC LIMIT 1"
            ).fetchone()
            return dict(row) if row else None
