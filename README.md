# MatchScraper

Plataforma personalizável para monitoramento de grupos do Facebook e qualificação automática de leads com **Gemini AI** — configurável para **qualquer ramo de atuação**.

## Principais recursos

- **Critérios de IA personalizáveis:** defina seu nicho, regra de qualificação, palavras-chave de interesse, filtros de ruído, regiões prioritárias e nível de confiança mínima diretamente em **Configurações**.
- **Extensão do Chrome (Manifest V3):** coleta posts usando a sessão já autenticada no seu navegador (inclusive grupos privados) e captura a data real de publicação de cada post.
- **Fila de Demanda:** ordenação pela data original da postagem, busca rápida, filtros por status (`Novos`, `Contatados`, `Descartados`), abordagem sugerida pela IA com cópia em 1 clique e exclusão permanente (individual ou em lote) dos descartados.
- **Grupos Monitorados:** cadastro, edição inline, limite de posts por ciclo e ativação/pausa por grupo.
- **Varredura automática:** intervalos configuráveis (`10 min`, `30 min`, `1 hora`, `2 horas`, `5 horas`, `24 horas`).
- **Banco local SQLite + nuvem opcional (Firebase):** funciona 100% localmente sem precisar configurar nuvem; sincronização Google/Firestore é opcional.

---

## Como rodar localmente

**Pré-requisitos:** Node.js 22+

1. **Instale as dependências:**
   ```bash
   npm install
   ```

2. **Configure as variáveis de ambiente:**
   Copie `.env.example` para `.env` e informe sua chave da API Gemini:
   ```bash
   cp .env.example .env
   ```
   Edite `.env` e preencha `GEMINI_API_KEY`.

3. **Inicie a aplicação:**
   ```bash
   npm run dev
   ```
   Acesse [http://localhost:3000](http://localhost:3000).

4. **Configure seu nicho e grupos:**
   - Abra **Configurações** (ícone de engrenagem no canto inferior esquerdo) para definir seu ramo, regra de busca e palavras-chave.
   - Baixe e instale a **Extensão do Chrome** pelo botão em **Configurações**.
   - Cadastre seus grupos na aba **Grupos**.

---

## Sincronização na nuvem com Firebase (opcional)

Por padrão, o MatchScraper armazena tudo localmente em SQLite (`radar-imobiliario/data/leads.db`) e `radar-imobiliario/config/groups.json` (ambos ignorados pelo `.gitignore`).

Para ativar login Google + sincronização Firestore:
1. Copie `firebase-applet-config.example.json` para `firebase-applet-config.json`.
2. Preencha os dados do seu projeto Firebase.
3. Faça deploy das regras em `firestore.rules`.

---

## Privacidade & Segurança

- Suas senhas e cookies do Facebook **nunca** são armazenados no projeto.
- `.env*`, `firebase-applet-config.json`, `radar-imobiliario/data/`, `radar-imobiliario/config/groups.json` e `extensao-chrome/` estão bloqueados no `.gitignore`.
