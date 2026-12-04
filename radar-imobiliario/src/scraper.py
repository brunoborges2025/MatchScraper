"""Worker de coleta passiva (Read-Only) em Grupos do Facebook com Playwright."""

from __future__ import annotations

import argparse
import logging
import os
import random
import time
from pathlib import Path
from typing import Any
from urllib.parse import parse_qsl, urlencode, urljoin, urlparse, urlunparse

from dotenv import load_dotenv
from playwright.sync_api import BrowserContext, Page, Playwright, sync_playwright

load_dotenv()

logger = logging.getLogger(__name__)

BASE_DIR = Path(__file__).resolve().parent.parent
SESSION_DIR = BASE_DIR / "data" / "fb_session"
FACEBOOK_ORIGIN = "https://www.facebook.com"


class CheckpointDetectedError(RuntimeError):
    """Lançada imediatamente quando o Facebook redireciona para login ou checkpoint."""


def build_chronological_url(group_url: str) -> str:
    """Anexa ?sorting_setting=CHRONOLOGICAL preservando parâmetros existentes."""
    parsed = urlparse(group_url.strip())
    query = dict(parse_qsl(parsed.query, keep_blank_values=True))
    query["sorting_setting"] = "CHRONOLOGICAL"
    return urlunparse(parsed._replace(query=urlencode(query)))


def is_checkpoint_url(current_url: str) -> bool:
    """Detecta redirecionamento para páginas de login ou verificação de segurança."""
    lower = (current_url or "").lower()
    return "/login" in lower or "/checkpoint" in lower or "login.php" in lower


def _launch_persistent_browser(
    playwright: Playwright,
    *,
    headless: bool,
) -> BrowserContext:
    """Inicia contexto persistente priorizando Chrome instalado com fallback para Chromium."""
    SESSION_DIR.mkdir(parents=True, exist_ok=True)
    common_args = {
        "user_data_dir": str(SESSION_DIR),
        "headless": headless,
        "viewport": {"width": 1366, "height": 860},
        "locale": "pt-BR",
        "args": [
            "--disable-blink-features=AutomationControlled",
            "--no-sandbox",
        ],
    }
    try:
        return playwright.chromium.launch_persistent_context(
            channel="chrome",
            **common_args,
        )
    except Exception:
        logger.info("Chrome do sistema indisponível; usando Chromium do Playwright.")
        return playwright.chromium.launch_persistent_context(**common_args)


def run_manual_login() -> None:
    """
    Modo 1 — Setup de Sessão: abre o navegador visível para o usuário fazer login
    manual (incluindo 2FA) em uma conta secundária e salva os cookies em data/fb_session/.
    """
    print("\n=== Radar Imobiliário — Setup de Sessão Manual ===")
    print("1. O navegador será aberto em https://www.facebook.com")
    print("2. Faça login manualmente com sua conta secundária (e 2FA se solicitado).")
    print("3. O script nunca armazena e-mail ou senha — apenas o perfil local do navegador.")

    with sync_playwright() as playwright:
        context = _launch_persistent_browser(playwright, headless=False)
        try:
            page = context.pages[0] if context.pages else context.new_page()
            page.goto(FACEBOOK_ORIGIN, wait_until="domcontentloaded", timeout=60_000)
            input(
                "\nApós concluir o login e ver o feed do Facebook, pressione ENTER aqui para salvar a sessão... "
            )
            print(f"Sessão persistente salva em: {SESSION_DIR}")
        finally:
            context.close()


def _expand_see_more_buttons(article_locator: Any) -> None:
    """Expande suavemente botões 'Ver mais' / 'See more' dentro de um post (somente leitura)."""
    try:
        buttons = article_locator.locator(
            'div[role="button"]:has-text("Ver mais"), '
            'div[role="button"]:has-text("See more"), '
            'span[role="button"]:has-text("Ver mais")'
        )
        count = min(buttons.count(), 2)
        for idx in range(count):
            btn = buttons.nth(idx)
            if btn.is_visible():
                btn.click(timeout=1500)
                time.sleep(random.uniform(0.3, 0.7))
    except Exception:
        pass


def _extract_article_data(article_locator: Any, group_name: str, group_url: str) -> dict[str, Any] | None:
    """Extrai dados de um único artigo usando seletores semânticos resilientes."""
    _expand_see_more_buttons(article_locator)

    extracted: dict[str, Any] = article_locator.evaluate(
        """(article) => {
            // Texto principal: prioriza blocos de mensagem com dir="auto"
            const messageBlocks = Array.from(
                article.querySelectorAll('[data-ad-preview="message"], div[dir="auto"]')
            )
                .map((el) => (el.innerText || '').trim())
                .filter((t) => t.length > 0);

            // Remove duplicatas mantendo ordem
            const seenLines = new Set();
            const uniqueBlocks = [];
            for (const block of messageBlocks) {
                if (!seenLines.has(block)) {
                    seenLines.add(block);
                    uniqueBlocks.push(block);
                }
            }
            const rawText = uniqueBlocks.join('\\n').trim();

            // Cabeçalho do autor (h2, h3, strong ou primeiro link de perfil)
            let authorName = '';
            let authorUrl = null;
            const headerEl = article.querySelector('h2, h3, h4, strong');
            if (headerEl) {
                authorName = (headerEl.innerText || '').trim().split('\\n')[0];
                const headerLink = headerEl.closest('a') || headerEl.querySelector('a');
                if (headerLink && headerLink.getAttribute('href')) {
                    authorUrl = headerLink.getAttribute('href');
                }
            }

            const links = Array.from(article.querySelectorAll('a[href]')).map((a) => ({
                href: a.getAttribute('href') || '',
                text: (a.innerText || '').trim(),
            }));

            if (!authorUrl) {
                const profileLink = links.find(
                    (l) =>
                        l.href.includes('/user/') ||
                        l.href.includes('profile.php') ||
                        (l.text && l.text === authorName)
                );
                if (profileLink) {
                    authorUrl = profileLink.href;
                }
            }

            if (!authorName) {
                const fallbackAuthor = links.find((l) => l.text.length >= 3 && l.text.length <= 60);
                authorName = fallbackAuthor ? fallbackAuthor.text : 'Membro do Grupo';
            }

            // Link direto do post
            let postUrl = null;
            const postLink = links.find(
                (l) =>
                    l.href.includes('/posts/') ||
                    l.href.includes('/permalink/') ||
                    l.href.includes('multi_permalinks=')
            );
            if (postLink) {
                postUrl = postLink.href;
            }

            return {
                raw_text: rawText,
                author_name: authorName,
                author_url: authorUrl,
                post_url: postUrl,
            };
        }"""
    )

    raw_text = (extracted.get("raw_text") or "").strip()
    if not raw_text:
        return None

    def _to_abs(url: str | None) -> str | None:
        if not url:
            return None
        abs_url = urljoin(FACEBOOK_ORIGIN, url)
        parsed = urlparse(abs_url)
        if parsed.scheme not in ("http", "https"):
            return None
        # Limpa parâmetros de rastreamento longos mantendo query essencial
        return abs_url

    return {
        "group_name": group_name,
        "group_url": group_url,
        "author_name": (extracted.get("author_name") or "Membro do Grupo").strip()[:120],
        "author_url": _to_abs(extracted.get("author_url")),
        "post_url": _to_abs(extracted.get("post_url")) or group_url,
        "raw_text": raw_text,
    }


def _scrape_single_group(page: Page, group: dict[str, Any]) -> list[dict[str, Any]]:
    """Coleta passivamente os posts mais recentes de um grupo ativo."""
    name = group["name"]
    url = group["url"]
    max_posts = max(1, min(50, int(group.get("max_posts", 15))))
    target_url = build_chronological_url(url)

    logger.info("Abrindo grupo '%s': %s", name, target_url)
    page.goto(target_url, wait_until="domcontentloaded", timeout=60_000)

    if is_checkpoint_url(page.url):
        raise CheckpointDetectedError(
            f"Redirecionamento para login/checkpoint detectado em {page.url}. "
            "Verifique a conta secundária manualmente antes de rodar novamente."
        )

    initial_wait = random.uniform(4.0, 8.0)
    time.sleep(initial_wait)

    if is_checkpoint_url(page.url):
        raise CheckpointDetectedError(
            f"Checkpoint detectado após carregamento: {page.url}"
        )

    collected: list[dict[str, Any]] = []
    seen_local_keys: set[str] = set()
    max_scroll_attempts = max(6, max_posts)

    for scroll_step in range(max_scroll_attempts):
        if is_checkpoint_url(page.url):
            raise CheckpointDetectedError(
                f"Checkpoint detectado durante a rolagem em {page.url}"
            )

        articles = page.locator('div[role="feed"] div[role="article"]')
        article_count = articles.count()

        for idx in range(article_count):
            if len(collected) >= max_posts:
                break
            try:
                article = articles.nth(idx)
                item = _extract_article_data(article, name, url)
                if not item:
                    continue
                dedupe_key = item["post_url"] if "/posts/" in item["post_url"] else item["raw_text"][:160]
                if dedupe_key in seen_local_keys:
                    continue
                seen_local_keys.add(dedupe_key)
                collected.append(item)
            except Exception as exc:
                logger.debug("Ignorando artigo #%d com DOM parcial: %s", idx, exc)

        if len(collected) >= max_posts:
            break

        # Rolagem gradual imitando leitura humana
        delta_y = random.randint(480, 920)
        page.mouse.wheel(0, delta_y)
        pause = random.uniform(2.0, 5.0)
        logger.debug(
            "Grupo '%s': scroll %d/%d — %d/%d posts coletados (pausa %.1fs)",
            name,
            scroll_step + 1,
            max_scroll_attempts,
            len(collected),
            max_posts,
            pause,
        )
        time.sleep(pause)

    logger.info("Grupo '%s': %d posts extraídos.", name, len(collected))
    return collected


def scrape_all_groups(
    groups: list[dict[str, Any]],
    *,
    headless: bool | None = None,
) -> list[dict[str, Any]]:
    """
    Modo 2 — Coleta Segura: percorre todos os grupos ativos em modo somente leitura,
    com pausas aleatórias longas (15 a 35s) entre grupos e parada imediata em checkpoint.
    """
    active_groups = [g for g in groups if g.get("active", True)]
    if not active_groups:
        logger.warning("Nenhum grupo ativo configurado em config/groups.json.")
        return []

    if headless is None:
        headless = os.getenv("PLAYWRIGHT_HEADLESS", "false").lower() == "true"

    all_posts: list[dict[str, Any]] = []

    with sync_playwright() as playwright:
        context = _launch_persistent_browser(playwright, headless=headless)
        try:
            page = context.pages[0] if context.pages else context.new_page()
            for index, group in enumerate(active_groups):
                group_posts = _scrape_single_group(page, group)
                all_posts.extend(group_posts)

                if index < len(active_groups) - 1:
                    cooldown = random.uniform(15.0, 35.0)
                    logger.info(
                        "Pausa anti-ban de %.1fs antes do próximo grupo...",
                        cooldown,
                    )
                    time.sleep(cooldown)
        finally:
            context.close()

    return all_posts


def main() -> None:
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s [%(levelname)s] %(message)s",
    )
    parser = argparse.ArgumentParser(
        description="Worker de leitura passiva de Grupos do Facebook."
    )
    parser.add_argument(
        "--login",
        action="store_true",
        help="Abre o navegador visível para login manual e salva a sessão persistente.",
    )
    args = parser.parse_args()

    if args.login:
        run_manual_login()
    else:
        print("Use 'python -m src.scraper --login' para configurar a sessão manual")
        print("ou 'python -m src.pipeline' para executar a varredura completa.")


if __name__ == "__main__":
    main()
