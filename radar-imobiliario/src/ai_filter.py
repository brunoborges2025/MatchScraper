"""Filtro inteligente de demanda imobiliária com Google Gemini (Structured Outputs)."""

from __future__ import annotations

import json
import logging
import os
import re
import time
from typing import Any, Literal

from dotenv import load_dotenv
from google import genai
from google.genai import types
from pydantic import BaseModel, Field

load_dotenv()

logger = logging.getLogger(__name__)

DEFAULT_MODEL = os.getenv("GEMINI_MODEL", "gemini-2.5-flash")
DEFAULT_BATCH_SIZE = max(1, min(8, int(os.getenv("GEMINI_BATCH_SIZE", "6"))))
MIN_POST_LENGTH = 20

SYSTEM_INSTRUCTION = """
Você é um analista especialista em captação de demanda imobiliária no Brasil.
Sua tarefa é classificar lotes de publicações extraídas de grupos do Facebook e
separar COM RIGOR pessoas reais buscando comprar ou alugar imóveis de todo o ruído.

REGRA DE CLASSIFICAÇÃO:
- is_lead = true APENAS quando for uma PESSOA FÍSICA procurando imóvel para COMPRAR,
  ALUGAR, fazer PERMUTA ou pedindo indicação de imóvel/corretor
  (ex.: "Procuro casa de 2 quartos até R$ 1.800", "Alguém sabe de terreno à venda no bairro X?",
  "Estou me mudando e preciso de apto").
- is_lead = false para TODOS os demais casos:
  * Corretores, imobiliárias ou construtoras anunciando imóveis;
  * Proprietários vendendo ou alugando o próprio imóvel ("Vendo casa...", "Alugo kitnet...");
  * Anúncios de serviços (pedreiro, mudança, carreto, faxina, financiamento, reforma);
  * Memes, correntes, reclamações políticas, vendas de móveis ou discussões fora do tema.

EXTRAÇÃO DE CAMPOS:
- intent_type: use "COMPRA", "ALUGUEL" ou "OUTRO".
- confidence_score: inteiro de 0 a 100 refletindo a clareza da intenção de busca.
- property_type: ex. "Casa 2 quartos", "Apartamento", "Terreno", "Kitnet", ou "Não especificado".
- location_mentioned: bairros/cidades mencionados ou "Não informado".
- budget_mentioned: faixa de preço mencionada ou "Não informado".
- contact_in_text: apenas dígitos do telefone/WhatsApp se o autor publicou no texto; caso contrário null.
- summary: resumo objetivo em 1 linha da busca.
- suggested_opener: 1 frase curta, natural e educada em português para abordagem humana manual,
  personalizada com o primeiro nome do autor e a necessidade citada.

Retorne exatamente um objeto por post recebido, preservando o campo post_hash intacto.
""".strip()


class LeadClassification(BaseModel):
    """Resultado estruturado da classificação de um post individual."""

    post_hash: str
    is_lead: bool
    intent_type: Literal["COMPRA", "ALUGUEL", "OUTRO"] = "OUTRO"
    confidence_score: int = Field(ge=0, le=100)
    property_type: str = "Não especificado"
    location_mentioned: str = "Não informado"
    budget_mentioned: str = "Não informado"
    contact_in_text: str | None = None
    summary: str = ""
    suggested_opener: str = ""


class BatchClassificationResponse(BaseModel):
    """Envelope JSON retornado pelo Gemini para um lote de posts."""

    results: list[LeadClassification]


def prefilter_posts(posts: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Descarta posts vazios ou muito curtos (< 20 caracteres) antes de chamar a IA."""
    eligible: list[dict[str, Any]] = []
    for post in posts:
        text = (post.get("raw_text") or "").strip()
        if len(text) < MIN_POST_LENGTH:
            continue
        eligible.append(post)
    return eligible


def sanitize_phone_digits(raw_contact: str | None) -> str | None:
    """Normaliza telefone extraído para apenas dígitos válidos (10 a 13 dígitos)."""
    if not raw_contact:
        return None
    digits = re.sub(r"\D+", "", raw_contact)
    if len(digits) < 10 or len(digits) > 13:
        return None
    return digits


def _is_rate_limit_error(exc: Exception) -> bool:
    text = str(exc).upper()
    return "429" in text or "RESOURCE_EXHAUSTED" in text or "QUOTA" in text


def classify_posts_batch(
    posts: list[dict[str, Any]],
    *,
    batch_size: int = DEFAULT_BATCH_SIZE,
    inter_batch_delay: float = 5.0,
    max_retries: int = 4,
    model: str = DEFAULT_MODEL,
) -> list[dict[str, Any]]:
    """
    Classifica posts em lotes usando o SDK google-genai com JSON Schema (Pydantic),
    pausa entre lotes e backoff exponencial em caso de HTTP 429.
    """
    eligible = prefilter_posts(posts)
    if not eligible:
        return []

    api_key = os.getenv("GEMINI_API_KEY")
    if not api_key or api_key == "SUA_CHAVE_GEMINI_AQUI":
        raise RuntimeError(
            "GEMINI_API_KEY não configurada. Defina sua chave no arquivo .env."
        )

    client = genai.Client(api_key=api_key)
    all_results: list[dict[str, Any]] = []

    total_batches = (len(eligible) + batch_size - 1) // batch_size

    for batch_idx in range(total_batches):
        chunk = eligible[batch_idx * batch_size : (batch_idx + 1) * batch_size]
        payload = [
            {
                "post_hash": item["post_hash"],
                "group_name": item.get("group_name", ""),
                "author_name": item.get("author_name", "Interessado"),
                "raw_text": item["raw_text"][:2000],
            }
            for item in chunk
        ]

        prompt = (
            "Classifique os posts abaixo seguindo estritamente as regras do sistema:\n"
            + json.dumps(payload, ensure_ascii=False, indent=2)
        )

        parsed = _invoke_with_backoff(
            client=client,
            model=model,
            prompt=prompt,
            max_retries=max_retries,
        )

        for entry in parsed.results:
            intent_db = (
                "PERMUTA_OU_OUTRO"
                if entry.intent_type == "OUTRO"
                else entry.intent_type
            )
            all_results.append(
                {
                    "post_hash": entry.post_hash,
                    "is_lead": entry.is_lead,
                    "intent_type": intent_db,
                    "confidence_score": entry.confidence_score,
                    "property_type": entry.property_type or "Não especificado",
                    "location_mentioned": entry.location_mentioned or "Não informado",
                    "budget_mentioned": entry.budget_mentioned or "Não informado",
                    "contact_in_text": sanitize_phone_digits(entry.contact_in_text),
                    "summary": entry.summary.strip(),
                    "suggested_opener": entry.suggested_opener.strip(),
                }
            )

        if batch_idx < total_batches - 1:
            logger.info(
                "Aguardando %.1fs antes do próximo lote (%d/%d)...",
                inter_batch_delay,
                batch_idx + 2,
                total_batches,
            )
            time.sleep(inter_batch_delay)

    return all_results


def _invoke_with_backoff(
    *,
    client: genai.Client,
    model: str,
    prompt: str,
    max_retries: int,
) -> BatchClassificationResponse:
    """Chama Gemini com retry e backoff exponencial quando ocorrer erro 429."""
    for attempt in range(max_retries):
        try:
            response = client.models.generate_content(
                model=model,
                contents=prompt,
                config=types.GenerateContentConfig(
                    system_instruction=SYSTEM_INSTRUCTION,
                    response_mime_type="application/json",
                    response_schema=BatchClassificationResponse,
                    temperature=0.1,
                ),
            )
            raw_json = (response.text or "").strip()
            if not raw_json:
                raise ValueError("Resposta vazia recebida da API Gemini.")
            return BatchClassificationResponse.model_validate_json(raw_json)
        except Exception as exc:
            is_last = attempt >= max_retries - 1
            if _is_rate_limit_error(exc) and not is_last:
                wait_seconds = min(60, (2 ** (attempt + 1)) * 3)
                logger.warning(
                    "Limite de cota Gemini (429). Tentando novamente em %ss (tentativa %d/%d)...",
                    wait_seconds,
                    attempt + 1,
                    max_retries,
                )
                time.sleep(wait_seconds)
                continue
            raise

    raise RuntimeError("Falha ao obter classificação do Gemini após retentativas.")
