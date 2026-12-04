# Radar Local de Demanda Imobiliária (Facebook Groups + Gemini AI)

Aplicação **100% local (Local-First)** em Python que monitora passivamente Grupos do Facebook focados em imóveis e classificados regionais, filtra ruído usando a API gratuita do **Google Gemini** (`google-genai`) com saída estruturada (JSON Schema) e organiza leads reais em um dashboard FastAPI local.

## Princípios Anti-Ban e Conformidade
1. **Apenas Leitura (Read-Only):** nunca curte, comenta, compartilha ou envia mensagens automáticas.
2. **Contato 100% Humano:** o dashboard exibe o resumo e os links diretos (post, perfil e WhatsApp quando informado no texto) para abordagem manual no seu navegador principal.
3. **Sessão Persistente com Login Manual:** nenhuma senha é armazenada; o perfil do navegador fica salvo localmente em `data/fb_session/`.
4. **Baixo Volume e Comportamento Humano:** rolagem gradual, delays aleatórios (`jitter`), limite de posts por grupo e pausa longa (15–35s) entre grupos.

---

## Pré-requisitos
- Python **3.11+**
- Conta secundária do Facebook já aceita nos grupos que deseja monitorar
- Chave gratuita da API do Google Gemini: [https://aistudio.google.com/apikey](https://aistudio.google.com/apikey)

---

## Instalação Rápida (Windows e Linux)

### 1. Criar e ativar ambiente virtual

**Linux / macOS:**
```bash
cd radar-imobiliario
python3 -m venv .venv
source .venv/bin/activate
```

**Windows (PowerShell):**
```powershell
cd radar-imobiliario
python -m venv .venv
.\.venv\Scripts\Activate.ps1
```

### 2. Instalar dependências e o navegador do Playwright
```bash
pip install -r requirements.txt
playwright install chromium
```

### 3. Configurar variáveis de ambiente (`.env`)
Copie o arquivo de exemplo e insira sua chave do Gemini:

**Linux / macOS:**
```bash
cp .env.example .env
```

**Windows (PowerShell):**
```powershell
Copy-Item .env.example .env
```

Edite `.env`:
```env
GEMINI_API_KEY="sua_chave_aqui"
GEMINI_MODEL="gemini-2.5-flash"
PLAYWRIGHT_HEADLESS="false"
GEMINI_BATCH_SIZE="6"
```

### 4. Configurar os grupos monitorados
Edite `config/groups.json` adicionando os grupos locais (comece com **5 a 10 grupos ativos**):
```json
[
  {
    "name": "Classificados Imóveis - Sua Região",
    "url": "https://www.facebook.com/groups/SEU_GRUPO_AQUI/",
    "active": true,
    "max_posts": 15
  }
]
```

### 5. Fazer o primeiro login manual no Facebook
Execute o modo de setup de sessão:
```bash
python -m src.scraper --login
```
O navegador abrirá em `https://www.facebook.com`. Faça login manualmente (incluindo verificação em 2 etapas, se houver) na sua conta secundária e pressione **ENTER** no terminal para salvar os cookies em `data/fb_session/`.

### 6. Iniciar o Dashboard Web Local
```bash
uvicorn src.app:app --host 127.0.0.1 --port 8000 --reload
```
Acesse no navegador: **http://127.0.0.1:8000**

---

## Uso Diário Recomendado
- Clique em **Rodar Varredura Agora** manualmente **2 a 3 vezes ao dia** (manhã, início da tarde e início da noite) em vez de rodar um loop contínuo 24h.
- Se aparecer um alerta de **Checkpoint do Facebook**, interrompa as varreduras e abra a conta manualmente para verificar.
- Os posts já analisados ficam salvos em `raw_posts_seen` no banco `data/leads.db` para evitar chamadas duplicadas e economizar sua cota gratuita do Gemini.
