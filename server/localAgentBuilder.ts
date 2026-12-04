import JSZip from 'jszip';

export interface LocalAgentFileEntry {
  path: string;
  content: string;
}

export interface LocalAgentGroupConfig {
  name: string;
  url: string;
  active: boolean;
  max_posts: number;
}

export const LOCAL_AGENT_PORT = 17420;
export const LOCAL_AGENT_VERSION = '3.0.0';

export function normalizeLocalAgentOrigin(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return 'http://localhost:3000';
    }
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return 'http://localhost:3000';
  }
}

export function sanitizeLocalAgentGroups(groups: LocalAgentGroupConfig[] = []): LocalAgentGroupConfig[] {
  const sanitized: LocalAgentGroupConfig[] = [];
  for (const g of groups.slice(0, 50)) {
    if (!g || typeof g.url !== 'string') continue;
    const rawUrl = g.url.trim();
    try {
      const parsed = new URL(rawUrl);
      const allowedHost = ['www.facebook.com', 'facebook.com', 'm.facebook.com', 'web.facebook.com'].includes(
        parsed.hostname.toLowerCase()
      );
      if (parsed.protocol !== 'https:' || !allowedHost || !parsed.pathname.includes('/groups/')) {
        continue;
      }
      sanitized.push({
        name: String(g.name || 'Grupo').trim().slice(0, 120) || 'Grupo',
        url: rawUrl.slice(0, 400),
        active: g.active !== false,
        max_posts: Math.max(5, Math.min(150, Number(g.max_posts) || 100)),
      });
    } catch {
      continue;
    }
  }
  return sanitized;
}

export function buildLocalAgentFiles(params: {
  appUrl: string;
  syncToken: string;
  intervalMinutes: number;
  groups?: LocalAgentGroupConfig[];
}): LocalAgentFileEntry[] {
  const appOrigin = normalizeLocalAgentOrigin(params.appUrl);
  const safeInterval = [30, 60, 120, 360].includes(params.intervalMinutes)
    ? params.intervalMinutes
    : 60;
  const safeGroups = sanitizeLocalAgentGroups(params.groups ?? []);

  const configJson = JSON.stringify(
    {
      version: LOCAL_AGENT_VERSION,
      app_url: appOrigin,
      sync_token: params.syncToken,
      local_port: LOCAL_AGENT_PORT,
      interval_minutes: safeInterval,
      groups: safeGroups,
    },
    null,
    2
  );

  const pythonAgent = `#!/usr/bin/env python3
"""
Radar Imobiliario — Agente Local v${LOCAL_AGENT_VERSION}
Duplo canal (sempre funciona, mesmo com bloqueio de rede local em iframes):
  1. Ponte direta em http://127.0.0.1:${LOCAL_AGENT_PORT} (para o painel aberto em aba propria).
  2. Coleta automatica ao iniciar + arquivo "coleta_radar.json" + painel local em
     http://127.0.0.1:${LOCAL_AGENT_PORT}/ para importar em 1 clique dentro de qualquer navegador.
Zero extensao, zero F12, zero pip install.
"""

import hmac
import html
import json
import os
import re
import secrets
import socket
import ssl
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

AGENT_VERSION = "${LOCAL_AGENT_VERSION}"
DOC_ID = "25716860671307636"  # GroupsCometFeedRegularStoriesPaginationQuery
GRAPHQL_URL = "https://www.facebook.com/api/graphql/"
ALLOWED_FB_HOSTS = ("www.facebook.com", "facebook.com", "m.facebook.com", "web.facebook.com")
BASE_DIR = Path(__file__).resolve().parent
EXPORT_FILE = BASE_DIR / "coleta_radar.json"
LOCAL_UI_NONCE = secrets.token_hex(16)


def log(msg: str) -> None:
    ts = datetime.now().strftime("%H:%M:%S")
    print(f"[{ts}] {msg}", flush=True)


def load_config() -> dict:
    cfg_path = BASE_DIR / "config.json"
    if not cfg_path.exists():
        log("ERRO: arquivo config.json nao encontrado nesta pasta.")
        log("Extraia TODOS os arquivos do .zip para uma pasta antes de abrir Iniciar_Radar.bat.")
        sys.exit(1)
    with cfg_path.open("r", encoding="utf-8") as f:
        cfg = json.load(f)
    app_url = str(cfg.get("app_url", "")).strip().rstrip("/")
    token = str(cfg.get("sync_token", "")).strip()
    if not token:
        log("ERRO: sync_token ausente no config.json.")
        sys.exit(1)
    cfg["app_url"] = app_url
    cfg["sync_token"] = token
    cfg["local_port"] = int(cfg.get("local_port") or ${LOCAL_AGENT_PORT})
    raw_groups = cfg.get("groups")
    cfg["groups"] = raw_groups if isinstance(raw_groups, list) else []
    return cfg


def is_allowed_fb_group_url(url: str) -> bool:
    try:
        parsed = urllib.parse.urlparse(url)
        return (
            parsed.scheme == "https"
            and parsed.hostname in ALLOWED_FB_HOSTS
            and "/groups/" in parsed.path
        )
    except Exception:
        return False


def is_allowed_browser_origin(origin: str, configured_origin: str) -> bool:
    if not origin:
        return False
    try:
        parsed = urllib.parse.urlparse(origin)
        host = (parsed.hostname or "").lower()
        if parsed.scheme not in ("http", "https"):
            return False
        if configured_origin and origin.rstrip("/") == configured_origin.rstrip("/"):
            return True
        if host in ("localhost", "127.0.0.1"):
            return True
        if host.endswith(".run.app") and parsed.scheme == "https":
            return True
        return False
    except Exception:
        return False


def make_ssl_context() -> ssl.SSLContext:
    return ssl.create_default_context()


def http_request(
    url: str,
    method: str = "GET",
    headers: dict | None = None,
    data: bytes | None = None,
    timeout: int = 30,
) -> tuple[int, str]:
    req = urllib.request.Request(url, data=data, headers=headers or {}, method=method)
    ctx = make_ssl_context()
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=ctx) as resp:
            raw = resp.read()
            return resp.status, raw.decode("utf-8", errors="replace")
    except urllib.error.HTTPError as e:
        raw = e.read() if e.fp else b""
        return e.code, raw.decode("utf-8", errors="replace")


def extract_group_id_from_url(group_url: str) -> str | None:
    for pattern in (r"/groups/(\\d+)", r"group_id=(\\d+)", r"gid=(\\d+)"):
        m = re.search(pattern, group_url)
        if m:
            return m.group(1)

    if not is_allowed_fb_group_url(group_url):
        return None

    try:
        status, html_text = http_request(
            group_url,
            method="GET",
            headers={
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36",
                "Accept-Language": "pt-BR,pt;q=0.9,en-US;q=0.8",
            },
            timeout=25,
        )
        if status >= 400:
            return None
        for pattern in (
            r"fb://group/(\\d+)",
            r"fb://group/\\?id=(\\d+)",
            r'"group_id":"(\\d+)"',
            r'"groupID":"(\\d+)"',
            r'"entity_id":"(\\d+)"',
        ):
            m = re.search(pattern, html_text)
            if m:
                return m.group(1)
    except Exception as e:
        log(f"  Aviso ao resolver ID do grupo {group_url}: {e}")
    return None


def extract_data_blocks(raw_text: str) -> list[dict]:
    text = raw_text.replace("for (;;);", "").strip()
    blocks: list[dict] = []
    i = 0
    n = len(text)
    while True:
        idx = text.find('"data"', i)
        if idx == -1:
            break
        brace_start = text.find("{", idx)
        if brace_start == -1:
            break
        depth = 0
        in_str = False
        escaped = False
        for j in range(brace_start, n):
            ch = text[j]
            if in_str:
                if escaped:
                    escaped = False
                elif ch == "\\\\":
                    escaped = True
                elif ch == '"':
                    in_str = False
                continue
            if ch == '"':
                in_str = True
            elif ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1
                if depth == 0:
                    try:
                        obj = json.loads(text[brace_start : j + 1])
                        if isinstance(obj, dict):
                            obj.pop("errors", None)
                            obj.pop("extensions", None)
                            blocks.append(obj)
                    except Exception:
                        pass
                    i = j + 1
                    break
        else:
            break
    return blocks


def find_first_dict_key(obj, target_key: str):
    if isinstance(obj, dict):
        if target_key in obj and obj[target_key] is not None:
            return obj[target_key]
        for v in obj.values():
            found = find_first_dict_key(v, target_key)
            if found is not None:
                return found
    elif isinstance(obj, list):
        for item in obj:
            found = find_first_dict_key(item, target_key)
            if found is not None:
                return found
    return None


def extract_story_nodes(block: dict) -> list[dict]:
    node = block.get("node")
    if not isinstance(node, dict):
        return []
    typename = node.get("__typename")
    if typename == "Story":
        return [node]
    if typename == "Group":
        feed = node.get("group_feed") or {}
        edges = feed.get("edges") or []
        stories = []
        for edge in edges:
            if isinstance(edge, dict):
                n = edge.get("node")
                if isinstance(n, dict) and n.get("__typename") == "Story":
                    stories.append(n)
        return stories
    return []


def extract_cursor(blocks: list[dict]) -> str | None:
    for block in blocks:
        page_info = block.get("page_info")
        if isinstance(page_info, dict) and page_info.get("has_next_page") and page_info.get("end_cursor"):
            return str(page_info["end_cursor"])
        node = block.get("node")
        if isinstance(node, dict):
            gf = node.get("group_feed")
            if isinstance(gf, dict):
                pi = gf.get("page_info")
                if isinstance(pi, dict) and pi.get("has_next_page") and pi.get("end_cursor"):
                    return str(pi["end_cursor"])
    return None


def extract_text_from_story(story: dict) -> str:
    texts: list[str] = []

    def push(val) -> None:
        if isinstance(val, str):
            clean = val.strip()
            if clean and clean not in texts:
                texts.append(clean)

    cs = story.get("comet_sections") or {}
    content = cs.get("content") or {}
    inner_story = content.get("story") or {}
    for candidate in (
        (inner_story.get("message") or {}).get("text") if isinstance(inner_story.get("message"), dict) else None,
        (story.get("message") or {}).get("text") if isinstance(story.get("message"), dict) else None,
        ((inner_story.get("comet_sections") or {}).get("message") or {}).get("story", {}).get("message", {}).get("text")
        if isinstance(((inner_story.get("comet_sections") or {}).get("message") or {}).get("story"), dict)
        else None,
    ):
        push(candidate)

    attached = inner_story.get("attached_story") or story.get("attached_story")
    if isinstance(attached, dict):
        att_msg = attached.get("message")
        if isinstance(att_msg, dict):
            push(att_msg.get("text"))

    if not texts:
        msg_obj = find_first_dict_key(story, "message")
        if isinstance(msg_obj, dict):
            push(msg_obj.get("text"))

    attachments = inner_story.get("attachments") or story.get("attachments") or []
    if isinstance(attachments, list):
        for att in attachments:
            if not isinstance(att, dict):
                continue
            styles = att.get("styles") or {}
            att_inner = styles.get("attachment") or {}
            title_obj = att_inner.get("title_with_entities") or {}
            if isinstance(title_obj, dict):
                push(title_obj.get("text"))

    return "\\n".join(texts).strip()


def is_reel_or_video_story(story: dict, text: str) -> bool:
    if len(text) >= 40:
        return False
    raw = json.dumps(story, ensure_ascii=False)[:6000].lower()
    if any(k in raw for k in ('"is_reel":true', '"/reel/"', '"__typename":"video"', '"video_id"')):
        return True
    return False


def extract_author_and_permalink(story: dict, group_url: str) -> tuple[str, str | None, str, str]:
    author_name = "Membro do grupo"
    author_url = None
    post_url = group_url
    post_id = str(story.get("post_id") or story.get("id") or "")

    cs = story.get("comet_sections") or {}
    content = cs.get("content") or {}
    inner_story = content.get("story") or story

    actors = inner_story.get("actors") or story.get("actors") or []
    if isinstance(actors, list) and actors:
        actor = actors[0]
        if isinstance(actor, dict):
            if actor.get("name"):
                author_name = str(actor["name"]).strip()
            if actor.get("url") and str(actor["url"]).startswith("https://"):
                author_url = str(actor["url"]).strip()

    for key in ("wwwURL", "url", "permalink_url"):
        val = inner_story.get(key) or story.get(key)
        if isinstance(val, str) and val.startswith("https://"):
            post_url = val.strip()
            break

    if post_url == group_url and post_id.isdigit():
        base = group_url.rstrip("/")
        post_url = f"{base}/posts/{post_id}/"

    return author_name[:120], author_url, post_url, post_id[:120]


def scrape_group_graphql(
    group: dict,
    should_cancel_fn,
    on_progress_fn,
) -> tuple[list[dict], str | None]:
    group_name = str(group.get("name") or "Grupo")
    group_url = str(group.get("url") or "")
    max_posts = max(5, min(150, int(group.get("max_posts") or 100)))

    if not is_allowed_fb_group_url(group_url):
        return [], f"URL invalida: {group_url}"

    on_progress_fn(f'Resolvendo ID de "{group_name}"...')
    group_id = extract_group_id_from_url(group_url)
    if not group_id:
        return [], (
            f'Nao foi possivel ler o ID de "{group_name}". '
            "Se o grupo for privado no Facebook, apenas grupos publicos funcionam sem login."
        )

    headers = {
        "user-agent": "Mozilla/5.0",
        "content-type": "application/x-www-form-urlencoded",
        "origin": "https://www.facebook.com",
        "referer": f"https://www.facebook.com/groups/{group_id}/",
    }

    posts: list[dict] = []
    seen_ids: set[str] = set()
    cursor = None
    max_pages = max(12, (max_posts // 2) + 8)
    last_error = None

    for page_num in range(1, max_pages + 1):
        if len(posts) >= max_posts:
            break
        if should_cancel_fn():
            break

        on_progress_fn(f'"{group_name}": pagina {page_num} ({len(posts)}/{max_posts} posts)...')

        variables = {
            "count": 3,
            "cursor": cursor,
            "feedLocation": "GROUP",
            "feedType": "DISCUSSION",
            "feedbackSource": 0,
            "filterTopicId": None,
            "focusCommentID": None,
            "privacySelectorRenderLocation": "COMET_STREAM",
            "renderLocation": "group",
            "scale": 2,
            "stream_initial_count": 1,
            "useDefaultActor": False,
            "id": group_id,
        }
        form_bytes = urllib.parse.urlencode(
            {
                "av": "0",
                "__user": "0",
                "__a": "1",
                "fb_dtsg": "",
                "doc_id": DOC_ID,
                "variables": json.dumps(variables),
            }
        ).encode("utf-8")

        blocks: list[dict] = []
        raw_resp = ""
        for attempt in range(1, 4):
            try:
                status, raw_resp = http_request(
                    GRAPHQL_URL, method="POST", headers=headers, data=form_bytes, timeout=30
                )
                if '"code":1675004' in raw_resp or "Rate limit exceeded" in raw_resp:
                    last_error = "Facebook limitou temporariamente este IP (aguarde alguns minutos)."
                    time.sleep(3 * attempt)
                    continue
                if status == 200 and raw_resp:
                    blocks = extract_data_blocks(raw_resp)
                    if blocks:
                        break
            except Exception as e:
                last_error = str(e)
            time.sleep(2 * attempt)

        if not blocks:
            if page_num == 1 and not last_error:
                last_error = (
                    f'Nenhum post publico retornado para "{group_name}" '
                    "(verifique se o grupo e publico no Facebook)."
                )
            break

        added_this_page = 0
        for block in blocks:
            for story in extract_story_nodes(block):
                text = extract_text_from_story(story)
                if len(text) < 20:
                    continue
                if is_reel_or_video_story(story, text):
                    continue
                author_name, author_url, post_url, post_id = extract_author_and_permalink(
                    story, group_url
                )
                dedupe = post_id or text[:80].lower()
                if dedupe in seen_ids:
                    continue
                seen_ids.add(dedupe)
                posts.append(
                    {
                        "post_id": post_id or f"local_{len(posts) + 1}",
                        "author_name": author_name,
                        "author_url": author_url,
                        "post_url": post_url,
                        "raw_text": text[:3500],
                    }
                )
                added_this_page += 1
                if len(posts) >= max_posts:
                    break

        next_cursor = extract_cursor(blocks)
        if not next_cursor or next_cursor == cursor:
            break
        cursor = next_cursor

        time.sleep(1.3 if added_this_page > 0 else 0.8)

    return posts, last_error if not posts else None


# ==============================================================================
# Thread-safe Local Bridge State (127.0.0.1:${LOCAL_AGENT_PORT})
# ==============================================================================
STATE_LOCK = threading.Lock()
SCAN_STATE = {
    "running": False,
    "cancel_requested": False,
    "progress_text": "Pronto para varrer seus grupos com seu IP residencial.",
    "groups_results": [],
    "errors": [],
    "finished_at": None,
    "export_saved": False,
    "total_posts": 0,
}


def filter_valid_groups(raw_groups: list) -> list[dict]:
    valid_groups: list[dict] = []
    for g in raw_groups[:50]:
        if not isinstance(g, dict):
            continue
        url = str(g.get("url") or "").strip()
        if g.get("active", True) is False or not is_allowed_fb_group_url(url):
            continue
        valid_groups.append(
            {
                "name": str(g.get("name") or "Grupo")[:120],
                "url": url[:400],
                "max_posts": max(5, min(150, int(g.get("max_posts") or 100))),
            }
        )
    return valid_groups


def save_export_file(results: list[dict], errors: list[str], hostname: str) -> bool:
    payload = {
        "source": "local-agent",
        "version": AGENT_VERSION,
        "agent_host": hostname,
        "collected_at": datetime.now().isoformat(),
        "groups_results": results,
        "errors": errors,
    }
    try:
        tmp_path = BASE_DIR / "coleta_radar.json.tmp"
        with tmp_path.open("w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False, indent=2)
        tmp_path.replace(EXPORT_FILE)
        return True
    except Exception as e:
        log(f"Aviso ao salvar coleta_radar.json: {e}")
        return False


def background_scrape_worker(groups: list[dict], hostname: str) -> None:
    log(f"Iniciando varredura local em {len(groups)} grupo(s) com seu IP residencial...")
    results: list[dict] = []
    errors: list[str] = []

    def should_cancel() -> bool:
        with STATE_LOCK:
            return bool(SCAN_STATE["cancel_requested"])

    for idx, group in enumerate(groups, start=1):
        if should_cancel():
            log("Varredura cancelada pelo usuario.")
            break

        gname = str(group.get("name") or f"Grupo {idx}")
        gurl = str(group.get("url") or "")
        log(f'[{idx}/{len(groups)}] Lendo grupo "{gname}"...')

        def on_progress(step_text: str) -> None:
            with STATE_LOCK:
                SCAN_STATE["progress_text"] = f"Agente Local ({idx}/{len(groups)}): {step_text}"

        posts, gerr = scrape_group_graphql(group, should_cancel, on_progress)
        if gerr:
            log(f"  Aviso: {gerr}")
            errors.append(gerr)

        log(f'  -> {len(posts)} post(s) extraido(s) de "{gname}".')
        results.append(
            {
                "group_name": gname,
                "group_url": gurl,
                "posts": posts,
                "error": gerr,
            }
        )

    total_posts = sum(len(r["posts"]) for r in results)
    saved = save_export_file(results, errors, hostname)
    with STATE_LOCK:
        SCAN_STATE["running"] = False
        SCAN_STATE["groups_results"] = results
        SCAN_STATE["errors"] = errors
        SCAN_STATE["finished_at"] = datetime.now().isoformat()
        SCAN_STATE["export_saved"] = saved
        SCAN_STATE["total_posts"] = total_posts
        if total_posts == 0 and errors:
            SCAN_STATE["progress_text"] = errors[0]
        else:
            SCAN_STATE["progress_text"] = (
                f"Coleta local concluida: {total_posts} post(s) extraido(s) em {len(results)} grupo(s)."
            )
    log(f"Concluido! {total_posts} post(s) extraido(s).")
    if saved:
        log(f"Arquivo salvo em: {EXPORT_FILE}")
        log("Se o seu navegador bloqueou 127.0.0.1, importe 'coleta_radar.json' em Configuracoes.")


def start_scan_thread(valid_groups: list[dict], hostname: str) -> bool:
    with STATE_LOCK:
        if SCAN_STATE["running"]:
            return False
        SCAN_STATE["running"] = True
        SCAN_STATE["cancel_requested"] = False
        SCAN_STATE["progress_text"] = f"Agente Local: iniciando coleta em {len(valid_groups)} grupo(s)..."
        SCAN_STATE["groups_results"] = []
        SCAN_STATE["errors"] = []
        SCAN_STATE["finished_at"] = None
        SCAN_STATE["total_posts"] = 0

    t = threading.Thread(target=background_scrape_worker, args=(valid_groups, hostname), daemon=True)
    t.start()
    return True


def build_local_dashboard_html(hostname: str, port: int, app_url: str, groups_count: int) -> str:
    safe_host = html.escape(hostname)
    safe_app_url = html.escape(app_url if app_url.startswith(("http://", "https://")) else "")
    open_panel_btn = (
        f'<a class="btn secondary" href="{safe_app_url}" target="_blank" rel="noopener noreferrer">'
        "Abrir Painel do Radar em Nova Aba</a>"
        if safe_app_url
        else ""
    )
    return f"""<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Radar Imobiliario - Agente Local v{AGENT_VERSION}</title>
<style>
  body {{ font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background:#F9FAFB; color:#111827; margin:0; padding:24px; }}
  .wrap {{ max-width:720px; margin:0 auto; background:#fff; border:1px solid #E5E7EB; border-radius:10px; padding:24px; }}
  h1 {{ margin:0 0 8px; font-size:20px; }}
  p {{ margin:0 0 16px; color:#4B5563; font-size:14px; line-height:1.5; }}
  .box {{ background:#F9FAFB; border:1px solid #E5E7EB; border-radius:8px; padding:14px; margin:16px 0; font-size:13px; }}
  .ok {{ color:#065F46; font-weight:600; }}
  .actions {{ display:flex; flex-wrap:wrap; gap:10px; margin-top:16px; }}
  .btn {{ display:inline-block; padding:10px 16px; border-radius:6px; border:none; cursor:pointer; font-size:13px; font-weight:600; text-decoration:none; background:#FF9900; color:#111827; }}
  .btn.secondary {{ background:#1F2937; color:#fff; }}
  .btn.outline {{ background:#fff; color:#111827; border:1px solid #D1D5DB; }}
  .btn:disabled {{ opacity:0.6; cursor:not-allowed; }}
  ul {{ margin:8px 0 0; padding-left:18px; font-size:13px; color:#374151; }}
</style>
</head>
<body>
  <div class="wrap">
    <h1>Radar Imobiliario — Agente Local v{AGENT_VERSION}</h1>
    <p>Rodando em <strong>{safe_host}</strong> (porta local <code>127.0.0.1:{port}</code> · {groups_count} grupo(s) configurados).</p>
    <div class="box">
      <div id="status-line" class="ok">Verificando status...</div>
      <ul id="groups-list"></ul>
    </div>
    <div class="actions">
      <button id="scan-btn" class="btn" type="button">Varrer Grupos Agora</button>
      <a id="download-btn" class="btn outline" href="/coleta_radar.json" download="coleta_radar.json">Baixar coleta_radar.json</a>
      {open_panel_btn}
    </div>
    <p style="margin-top:16px;font-size:12px;">
      Dica: para conexao automatica direta sem baixar arquivo, clique em <strong>Abrir Painel do Radar em Nova Aba</strong> acima (fora do preview do AI Studio) e clique em <strong>Rodar Varredura Agora</strong>.
    </p>
  </div>
<script>
  const NONCE = "{LOCAL_UI_NONCE}";
  async function refresh() {{
    try {{
      const res = await fetch("/local-status", {{ headers: {{ "X-Local-UI-Nonce": NONCE }}, cache: "no-store" }});
      if (!res.ok) return;
      const data = await res.json();
      const statusEl = document.getElementById("status-line");
      const listEl = document.getElementById("groups-list");
      const btn = document.getElementById("scan-btn");
      statusEl.textContent = data.progress_text || "Pronto.";
      btn.disabled = Boolean(data.running);
      btn.textContent = data.running ? "Varrendo grupos..." : "Varrer Grupos Agora";
      listEl.textContent = "";
      (data.groups_summary || []).forEach((g) => {{
        const li = document.createElement("li");
        li.textContent = g.group_name + ": " + g.posts_count + " post(s)" + (g.error ? " — " + g.error : "");
        listEl.appendChild(li);
      }});
    }} catch (_e) {{}}
  }}
  document.getElementById("scan-btn").addEventListener("click", async () => {{
    await fetch("/local-scan", {{ method: "POST", headers: {{ "X-Local-UI-Nonce": NONCE }} }});
    refresh();
  }});
  refresh();
  setInterval(refresh, 2000);
</script>
</body>
</html>"""


def create_handler(cfg: dict):
    expected_token = cfg["sync_token"]
    configured_origin = cfg["app_url"]
    port = cfg["local_port"]
    default_groups = filter_valid_groups(cfg.get("groups") or [])
    hostname = socket.gethostname()[:80]
    dashboard_bytes = build_local_dashboard_html(
        hostname, port, configured_origin, len(default_groups)
    ).encode("utf-8")

    class LocalBridgeHandler(BaseHTTPRequestHandler):
        def log_message(self, fmt, *args):
            return

        def _send_cors_headers(self) -> bool:
            origin = self.headers.get("Origin") or ""
            if origin:
                if not is_allowed_browser_origin(origin, configured_origin):
                    return False
                self.send_header("Access-Control-Allow-Origin", origin)
                self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header(
                "Access-Control-Allow-Headers",
                "Content-Type, X-Radar-Token, Access-Control-Request-Private-Network",
            )
            self.send_header("Access-Control-Allow-Private-Network", "true")
            self.send_header("Cache-Control", "no-store")
            return True

        def _send_json(self, status_code: int, payload: dict, allow_cors: bool = True) -> None:
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(status_code)
            if allow_cors:
                self._send_cors_headers()
            else:
                self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def _verify_auth(self) -> bool:
            origin = self.headers.get("Origin") or ""
            if origin and not is_allowed_browser_origin(origin, configured_origin):
                return False
            candidate = (self.headers.get("X-Radar-Token") or "").strip()
            if not candidate:
                return False
            return hmac.compare_digest(candidate.encode("utf-8"), expected_token.encode("utf-8"))

        def _verify_local_ui(self) -> bool:
            origin = self.headers.get("Origin") or ""
            if origin:
                parsed = urllib.parse.urlparse(origin)
                if (parsed.hostname or "").lower() not in ("127.0.0.1", "localhost"):
                    return False
            nonce = (self.headers.get("X-Local-UI-Nonce") or "").strip()
            if not nonce:
                return False
            return hmac.compare_digest(nonce.encode("utf-8"), LOCAL_UI_NONCE.encode("utf-8"))

        def do_OPTIONS(self):
            origin = self.headers.get("Origin") or ""
            if origin and not is_allowed_browser_origin(origin, configured_origin):
                self.send_response(403)
                self.end_headers()
                return
            self.send_response(204)
            self._send_cors_headers()
            self.end_headers()

        def do_GET(self):
            parsed = urllib.parse.urlparse(self.path)
            if parsed.path == "/":
                self.send_response(200)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("X-Frame-Options", "DENY")
                self.send_header("Cache-Control", "no-store")
                self.send_header("Content-Length", str(len(dashboard_bytes)))
                self.end_headers()
                self.wfile.write(dashboard_bytes)
                return

            if parsed.path == "/coleta_radar.json":
                if not EXPORT_FILE.exists():
                    self._send_json(404, {"error": "Nenhuma coleta salva ainda."}, allow_cors=False)
                    return
                raw_bytes = EXPORT_FILE.read_bytes()
                self.send_response(200)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Disposition", 'attachment; filename="coleta_radar.json"')
                self.send_header("Cache-Control", "no-store")
                self.send_header("Content-Length", str(len(raw_bytes)))
                self.end_headers()
                self.wfile.write(raw_bytes)
                return

            if parsed.path == "/local-status":
                if not self._verify_local_ui():
                    self._send_json(401, {"error": "Acesso local invalido."}, allow_cors=False)
                    return
                with STATE_LOCK:
                    summary = [
                        {
                            "group_name": r.get("group_name", ""),
                            "posts_count": len(r.get("posts") or []),
                            "error": r.get("error"),
                        }
                        for r in SCAN_STATE["groups_results"]
                    ]
                    payload = {
                        "ok": True,
                        "running": SCAN_STATE["running"],
                        "progress_text": SCAN_STATE["progress_text"],
                        "total_posts": SCAN_STATE["total_posts"],
                        "export_saved": SCAN_STATE["export_saved"],
                        "groups_summary": summary,
                    }
                self._send_json(200, payload, allow_cors=False)
                return

            if parsed.path == "/ping":
                with STATE_LOCK:
                    running = SCAN_STATE["running"]
                    prog = SCAN_STATE["progress_text"]
                    total_posts = SCAN_STATE["total_posts"]
                self._send_json(
                    200,
                    {
                        "ok": True,
                        "version": AGENT_VERSION,
                        "agent_host": hostname,
                        "running": running,
                        "progress_text": prog,
                        "total_posts": total_posts,
                    },
                )
                return

            if parsed.path == "/status":
                if not self._verify_auth():
                    self._send_json(401, {"error": "Token de sincronizacao invalido."})
                    return
                with STATE_LOCK:
                    snapshot = {
                        "ok": True,
                        "version": AGENT_VERSION,
                        "agent_host": hostname,
                        "running": SCAN_STATE["running"],
                        "cancel_requested": SCAN_STATE["cancel_requested"],
                        "progress_text": SCAN_STATE["progress_text"],
                        "groups_results": SCAN_STATE["groups_results"] if not SCAN_STATE["running"] else [],
                        "errors": SCAN_STATE["errors"],
                        "finished_at": SCAN_STATE["finished_at"],
                    }
                self._send_json(200, snapshot)
                return

            self._send_json(404, {"error": "Rota nao encontrada."})

        def do_POST(self):
            parsed = urllib.parse.urlparse(self.path)

            if parsed.path == "/local-scan":
                if not self._verify_local_ui():
                    self._send_json(401, {"error": "Acesso local invalido."}, allow_cors=False)
                    return
                if not default_groups:
                    self._send_json(400, {"error": "Nenhum grupo ativo no config.json."}, allow_cors=False)
                    return
                started = start_scan_thread(default_groups, hostname)
                self._send_json(202 if started else 409, {"ok": started}, allow_cors=False)
                return

            if not self._verify_auth():
                self._send_json(401, {"error": "Token de sincronizacao invalido. Baixe novamente o Agente Local."})
                return

            length = int(self.headers.get("Content-Length") or 0)
            raw_body = self.rfile.read(min(length, 1024 * 1024)) if length > 0 else b"{}"
            try:
                body = json.loads(raw_body.decode("utf-8", errors="replace"))
                if not isinstance(body, dict):
                    body = {}
            except Exception:
                body = {}

            if parsed.path == "/cancel":
                with STATE_LOCK:
                    SCAN_STATE["cancel_requested"] = True
                    SCAN_STATE["progress_text"] = "Cancelando varredura local..."
                log("Cancelamento solicitado pelo painel web.")
                self._send_json(200, {"ok": True})
                return

            if parsed.path == "/scan":
                raw_groups = body.get("groups")
                if not isinstance(raw_groups, list):
                    self._send_json(400, {"error": "Lista de grupos invalida."})
                    return

                valid_groups = filter_valid_groups(raw_groups)
                if not valid_groups:
                    self._send_json(400, {"error": "Ative pelo menos um grupo valido do Facebook."})
                    return

                started = start_scan_thread(valid_groups, hostname)
                if not started:
                    self._send_json(409, {"error": "Ja existe uma varredura local em andamento."})
                    return

                self._send_json(202, {"ok": True, "running": True, "groups_count": len(valid_groups)})
                return

            self._send_json(404, {"error": "Rota nao encontrada."})

    return LocalBridgeHandler


def main() -> None:
    cfg = load_config()
    port = cfg["local_port"]
    host = socket.gethostname()[:80]
    default_groups = filter_valid_groups(cfg.get("groups") or [])
    no_autostart = "--no-autostart-scan" in sys.argv

    print("=" * 68)
    print(f"  RADAR IMOBILIARIO — AGENTE LOCAL v{AGENT_VERSION} (IP RESIDENCIAL)")
    print("=" * 68)
    log(f"Computador: {host}")
    log(f"Ponte local ativa em: http://127.0.0.1:{port}")
    log(f"Grupos configurados: {len(default_groups)}")
    log("Deixe esta janela aberta (pode minimizar). Pressione Ctrl+C para sair.")
    print("-" * 68)

    try:
        server = ThreadingHTTPServer(("127.0.0.1", port), create_handler(cfg))
    except OSError as e:
        log(f"ERRO ao abrir a porta local {port}: {e}")
        log("Verifique se voce ja nao tem outra janela do Agente Local aberta.")
        sys.exit(1)

    if default_groups and not no_autostart:
        log("Iniciando primeira coleta automatica dos seus grupos em segundo plano...")
        start_scan_thread(default_groups, host)

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        log("Agente Local encerrado pelo usuario.")
        server.server_close()


if __name__ == "__main__":
    main()
`;

  const windowsBat = `@echo off
chcp 65001 >nul
title Radar Imobiliario - Agente Local v${LOCAL_AGENT_VERSION}
cd /d "%~dp0"

echo ========================================================
echo   RADAR IMOBILIARIO - AGENTE LOCAL v${LOCAL_AGENT_VERSION} (IP RESIDENCIAL)
echo ========================================================
echo.

if not exist "%~dp0radar_local_agent.py" (
  echo [!] ERRO: Voce abriu o arquivo dentro do ZIP sem extrair!
  echo.
  echo Clique com o botao direito no arquivo .zip, escolha "Extrair Tudo..."
  echo e depois abra Iniciar_Radar.bat na pasta extraida.
  echo.
  goto :end
)

if not exist "%~dp0config.json" (
  echo [!] ERRO: config.json nao encontrado nesta pasta.
  echo Extraia todos os arquivos do ZIP na mesma pasta e tente novamente.
  echo.
  goto :end
)

py -3 -c "import sys; raise SystemExit(0 if sys.version_info >= (3, 9) else 1)" >nul 2>nul
if %errorlevel%==0 (
  py -3 "%~dp0radar_local_agent.py"
  goto :end
)

python -c "import sys; raise SystemExit(0 if sys.version_info >= (3, 9) else 1)" >nul 2>nul
if %errorlevel%==0 (
  python "%~dp0radar_local_agent.py"
  goto :end
)

python3 -c "import sys; raise SystemExit(0 if sys.version_info >= (3, 9) else 1)" >nul 2>nul
if %errorlevel%==0 (
  python3 "%~dp0radar_local_agent.py"
  goto :end
)

echo [!] Python 3.9+ nao foi encontrado neste computador.
echo     (Aviso: o atalho padrao da Microsoft Store no Windows 10/11 nao e o Python real.)
echo.
echo Instale o Python 3 gratuitamente (leva 1 minuto):
echo   1. Acesse: https://www.python.org/downloads/
echo   2. Na instalacao, marque a opcao "Add python.exe to PATH"
echo   3. Depois de instalar, clique duas vezes em Iniciar_Radar.bat novamente.
echo.

:end
pause
`;

  const macCommand = `#!/bin/bash
cd "$(dirname "$0")"
if [ ! -f "./radar_local_agent.py" ] || [ ! -f "./config.json" ]; then
  echo "ERRO: Extraia todos os arquivos do ZIP na mesma pasta antes de executar."
  read -p "Pressione Enter para sair..."
  exit 1
fi
if command -v python3 >/dev/null 2>&1; then
  python3 ./radar_local_agent.py
else
  echo "Python 3 nao encontrado. Instale em https://www.python.org/downloads/"
  read -p "Pressione Enter para sair..."
fi
`;

  const readmeTxt = `RADAR IMOBILIARIO — AGENTE LOCAL v${LOCAL_AGENT_VERSION} (IP RESIDENCIAL)
=================================================================

Este pacote ja vem 100% pre-configurado com seus grupos e seu token pessoal.
Sem extensao no Chrome, sem F12 e sem pip install.

COMO USAR NO WINDOWS:
1. Extraia TODOS os arquivos do .zip para uma pasta (ex.: Area de Trabalho).
2. Clique duas vezes em "Iniciar_Radar.bat".
3. Ele ja inicia automaticamente a coleta dos seus grupos usando seu IP residencial
   e salva o resultado em "coleta_radar.json" na mesma pasta!

COMO ENVIAR OS POSTS PARA O RADAR (2 FORMAS):
- FORMA 1 (Automatica — 1 clique):
  Clique em "Abrir Radar em Nova Aba" na aba Configuracoes do Radar (fora do
  preview do AI Studio). O navegador conecta direto em http://127.0.0.1:${LOCAL_AGENT_PORT}
  e o botao "Rodar Varredura Agora" funciona automaticamente!
- FORMA 2 (Funciona em qualquer navegador, mesmo dentro do preview do AI Studio):
  Na aba Configuracoes, clique em "Importar coleta_radar.json" e selecione o
  arquivo "coleta_radar.json" criado nesta pasta. O Gemini classifica tudo na hora!

PAINEL LOCAL DE ACOMPANHAMENTO:
  Abra http://127.0.0.1:${LOCAL_AGENT_PORT}/ no navegador para acompanhar o andamento
  ou rodar uma nova coleta quando quiser.
`;

  return [
    { path: 'config.json', content: configJson },
    { path: 'radar_local_agent.py', content: pythonAgent },
    { path: 'Iniciar_Radar.bat', content: windowsBat },
    { path: 'Iniciar_Radar.command', content: macCommand },
    { path: 'LEIA-ME.txt', content: readmeTxt },
  ];
}

export async function buildLocalAgentZip(params: {
  appUrl: string;
  syncToken: string;
  intervalMinutes: number;
  groups?: LocalAgentGroupConfig[];
}): Promise<Buffer> {
  const files = buildLocalAgentFiles(params);
  const zip = new JSZip();
  const root = zip.folder('radar-imobiliario-agente-local');
  if (!root) {
    throw new Error('Falha ao inicializar pasta do ZIP do Agente Local.');
  }

  const now = new Date();
  for (const file of files) {
    const isExec = file.path.endsWith('.command') || file.path.endsWith('.py');
    root.file(file.path, file.content, {
      date: now,
      compression: 'DEFLATE',
      unixPermissions: isExec ? '755' : '644',
    });
  }

  return zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
    platform: 'UNIX',
  });
}
