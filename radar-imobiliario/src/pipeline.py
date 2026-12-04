"""Orquestrador do pipeline: lê grupos -> coleta -> deduplica -> filtra com Gemini -> salva no SQLite."""

from __future__ import annotations

import json
import logging
from pathlib import Path
from typing import Any

from src.ai_filter import classify_posts_batch
from src.database import BASE_DIR, Database, compute_post_hash
from src.scraper import CheckpointDetectedError, scrape_all_groups

logger = logging.getLogger(__name__)

GROUPS_CONFIG_PATH = BASE_DIR / "config" / "groups.json"


def load_groups(config_path: Path = GROUPS_CONFIG_PATH) -> list[dict[str, Any]]:
    """Carrega a lista de grupos monitorados a partir de config/groups.json."""
    if not config_path.exists():
        return []
    with config_path.open("r", encoding="utf-8") as fh:
        data = json.load(fh)
    return data if isinstance(data, list) else []


def save_groups(
    groups: list[dict[str, Any]],
    config_path: Path = GROUPS_CONFIG_PATH,
) -> None:
    """Salva a lista atualizada de grupos em config/groups.json."""
    config_path.parent.mkdir(parents=True, exist_ok=True)
    with config_path.open("w", encoding="utf-8") as fh:
        json.dump(groups, fh, ensure_ascii=False, indent=2)


def run_pipeline(
    *,
    db: Database | None = None,
    headless: bool | None = None,
) -> dict[str, Any]:
    """Executa um ciclo completo de varredura, deduplicação e qualificação por IA."""
    database = db or Database()
    run_id = database.start_scan_run()

    try:
        groups = load_groups()
        active_groups = [g for g in groups if g.get("active", True)]
        if not active_groups:
            msg = "Nenhum grupo ativo configurado em config/groups.json."
            database.finish_scan_run(run_id, status="COMPLETED", message=msg)
            return {
                "status": "COMPLETED",
                "posts_collected": 0,
                "posts_new": 0,
                "leads_created": 0,
                "checkpoint_alert": False,
                "message": msg,
            }

        raw_posts = scrape_all_groups(active_groups, headless=headless)

        # Calcula hash SHA256 para cada post coletado
        indexed_posts: dict[str, dict[str, Any]] = {}
        for post in raw_posts:
            post_hash = compute_post_hash(
                group_url=post.get("group_url", ""),
                raw_text=post.get("raw_text", ""),
                post_url=post.get("post_url"),
            )
            if post_hash not in indexed_posts:
                post_copy = dict(post)
                post_copy["post_hash"] = post_hash
                indexed_posts[post_hash] = post_copy

        all_hashes = list(indexed_posts.keys())
        unseen_hashes = database.filter_unseen_hashes(all_hashes)
        new_posts = [indexed_posts[h] for h in all_hashes if h in unseen_hashes]

        logger.info(
            "Coleta finalizada: %d posts lidos, %d novos para avaliação.",
            len(all_hashes),
            len(new_posts),
        )

        # Marca imediatamente como vistos após coleta (ou somente após sucesso da IA)
        classifications = classify_posts_batch(new_posts) if new_posts else []
        database.mark_posts_seen(list(unseen_hashes))

        leads_created = 0
        for result in classifications:
            if not result.get("is_lead"):
                continue
            source = indexed_posts.get(result["post_hash"])
            if not source:
                continue
            lead_record = {
                "post_hash": result["post_hash"],
                "group_name": source["group_name"],
                "author_name": source["author_name"],
                "author_url": source.get("author_url"),
                "post_url": source["post_url"],
                "raw_text": source["raw_text"],
                "intent_type": result["intent_type"],
                "confidence_score": result["confidence_score"],
                "property_type": result["property_type"],
                "location_mentioned": result["location_mentioned"],
                "budget_mentioned": result["budget_mentioned"],
                "contact_in_text": result.get("contact_in_text"),
                "summary": result["summary"],
                "suggested_opener": result["suggested_opener"],
                "status": "NOVO",
            }
            inserted_id = database.insert_lead(lead_record)
            if inserted_id is not None:
                leads_created += 1

        msg = (
            f"Varredura concluída: {len(all_hashes)} posts lidos, "
            f"{len(new_posts)} inéditos analisados, {leads_created} leads qualificados."
        )
        database.finish_scan_run(
            run_id,
            status="COMPLETED",
            posts_collected=len(all_hashes),
            posts_new=len(new_posts),
            leads_created=leads_created,
            checkpoint_alert=False,
            message=msg,
        )
        return {
            "status": "COMPLETED",
            "posts_collected": len(all_hashes),
            "posts_new": len(new_posts),
            "leads_created": leads_created,
            "checkpoint_alert": False,
            "message": msg,
        }

    except CheckpointDetectedError as exc:
        logger.error("ALERTA DE CHECKPOINT: %s", exc)
        database.finish_scan_run(
            run_id,
            status="CHECKPOINT",
            checkpoint_alert=True,
            message=str(exc),
        )
        return {
            "status": "CHECKPOINT",
            "posts_collected": 0,
            "posts_new": 0,
            "leads_created": 0,
            "checkpoint_alert": True,
            "message": str(exc),
        }
    except Exception as exc:
        logger.exception("Erro ao executar pipeline: %s", exc)
        database.finish_scan_run(
            run_id,
            status="ERROR",
            checkpoint_alert=False,
            message=str(exc),
        )
        return {
            "status": "ERROR",
            "posts_collected": 0,
            "posts_new": 0,
            "leads_created": 0,
            "checkpoint_alert": False,
            "message": str(exc),
        }


if __name__ == "__main__":
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s [%(levelname)s] %(message)s",
    )
    summary = run_pipeline()
    print(json.dumps(summary, ensure_ascii=False, indent=2))
