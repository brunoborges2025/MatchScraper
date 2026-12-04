# MatchScraper

Plataforma personalizável para monitoramento de grupos do Facebook e qualificação automática de leads com **Gemini AI** — configurável para **qualquer ramo de atuação**.

> [!WARNING]
> **Aviso Legal e Isenção de Responsabilidade:** Este projeto é disponibilizado exclusivamente para fins educacionais, de estudo e produtividade pessoal. O uso de coleta automatizada ou semiautomatizada em plataformas de terceiros (como Facebook / Meta) pode estar sujeito a limites de taxa, verificações de segurança (*checkpoints*), restrições temporárias ou **banimento de contas** segundo os Termos de Serviço da plataforma. **O autor não se responsabiliza por bloqueios, suspensões, banimentos de contas, perda de acesso a grupos ou quaisquer danos diretos ou indiretos decorrentes do uso desta ferramenta.** Utilize por sua conta e risco, com intervalos moderados e abordagem humana sem spam.

---

## Principais recursos

- **Modelos prontos por nicho + Personalizado:** 8 nichos pré-configurados (*Mercado Imobiliário*, *Veículos e Automóveis*, *Energia Solar*, *Reformas e Serviços*, *Saúde e Estética*, *Seguros e Planos*, *Eventos e Festas*, *Educação e Aulas*) com prompts estruturados em Markdown (`.md`), além do modo **Personalizado** com esqueleto em branco para qualquer outro mercado.
- **Compilador de Prompt Markdown ao vivo:** todas as palavras-chave (CONSIDERAR) e filtros de ruído (IGNORAR) adicionados na interface são inseridos automaticamente no prompt `.md` enviado ao Gemini, com preview em tempo real e cópia em 1 clique.
- **Extensão do Chrome (Manifest V3 — v2.2):** coleta posts usando a sessão já autenticada no seu navegador (inclusive grupos privados) e captura a data real de publicação de cada post (GraphQL, React Fiber, texto visual desofuscado e tooltip).
- **Fila de Demanda:** ordenação pela data original da postagem, busca rápida, filtros por status (`Novos`, `Contatados`, `Descartados`), abordagem sugerida pela IA com cópia em 1 clique e exclusão permanente (individual ou em lote) dos descartados.
- **Grupos Monitorados:** cadastro, edição inline, limite de posts por ciclo e ativação/pausa por grupo.
- **Varredura automática:** intervalos configuráveis (`10 min`, `30 min`, `1 hora`, `2 horas`, `5 horas`, `24 horas`).
- **Banco local SQLite + nuvem opcional (Firebase):** funciona 100% localmente sem precisar configurar nuvem; sincronização Google/Firestore é opcional.

---

## Arquitetura e Estrutura de Pastas

O sistema segue uma arquitetura full-stack em TypeScript com servidor **Express** (servindo a API REST e o frontend **React + Vite**), persistência local em **SQLite**, geração dinâmica da **Extensão Chrome MV3** e integração opcional com **Firebase Auth/Firestore**.

```text
matchscraper/
├── index.html                           # Ponto de entrada HTML da interface web
├── server.ts                            # Servidor Express (API REST, rotas de leads, grupos, extensão, critérios e agendador)
├── firestore.rules                      # Regras de segurança do Cloud Firestore (modo nuvem opcional)
├── firebase-applet-config.example.json  # Modelo de configuração Firebase (opcional)
├── .env.example                         # Modelo de variáveis de ambiente (GEMINI_API_KEY)
├── package.json                         # Dependências e scripts (dev, build, start)
├── DESIGN.md                            # Diretrizes visuais e sistema de design da interface
│
├── src/                                 # Frontend React + TypeScript + Tailwind CSS
│   ├── main.tsx                         # Bootstrap da aplicação React
│   ├── App.tsx                          # Shell principal (sidebar retrátil, Fila de Demanda, estado local/nuvem)
│   ├── index.css                        # Tokens de tema e estilos globais
│   ├── types/
│   │   └── radar.ts                     # Tipos compartilhados (Lead, MonitoredGroup, RadarSettings, SearchCriteriaConfig)
│   ├── components/
│   │   ├── LeadCard.tsx                 # Card de lead (data do post, abordagem sugerida, status, exclusão)
│   │   ├── GroupsManagerView.tsx        # Gestão e edição inline de grupos monitorados
│   │   ├── SettingsView.tsx             # Configurações (Extensão, Nuvem, Agendador, Nichos, Chips e Preview .md)
│   │   ├── BatchAnalyzerView.tsx        # Análise manual de lotes de posts
│   │   └── ErrorBoundary.tsx            # Tratamento seguro de falhas de renderização
│   └── lib/
│       ├── nichePresets.ts              # Catálogo dos 8 nichos prontos + modelo Personalizado (Markdown)
│       ├── searchCriteria.ts            # Normalização de critérios e compilador único do prompt Markdown
│       ├── radarRules.ts                # Regras de validação, parsing de datas do Facebook e ordenação de leads
│       ├── fbGraphqlParser.ts           # Parser de respostas GraphQL do Facebook Comet
│       ├── fbSessionAuth.ts             # Utilitários de validação de sessão/cookies
│       ├── apifyFacebookParser.ts       # Parser de datasets Apify e intervalos permitidos do agendador
│       ├── firebase.ts                  # Inicialização opcional do Firebase (funciona sem arquivo local)
│       ├── firestoreStore.ts            # Operações CRUD e assinaturas em tempo real no Firestore
│       └── *.test.ts                    # Testes unitários das regras, parsers e compilador de prompt
│
├── server/                              # Módulos de backend (Node.js + SQLite + Gemini + Coletores)
│   ├── db.ts                            # Persistência SQLite (leads, deduplicação, backfill de datas, config, fila nuvem)
│   ├── geminiFilter.ts                  # Classificação em lote via @google/genai usando o prompt compilado
│   ├── extensionBuilder.ts              # Gerador dinâmico da Extensão Chrome MV3 (.zip: background, bridge, popup)
│   ├── groupsStore.ts                   # Leitura, validação e gravação de grupos locais
│   ├── localBrowserScraper.ts           # Coletor local via Chrome/Edge CDP (com extração React Fiber)
│   ├── cloudFbScraper.ts                # Coletor GraphQL direto (opcional)
│   ├── apifyFbScraper.ts                # Integração opcional com Apify
│   ├── localAgentBuilder.ts             # Gerador de agente local empacotado
│   ├── localProjectExporter.ts          # Exportador do projeto/extensão local
│   └── *.test.ts                        # Testes unitários dos módulos de servidor
│
└── radar-imobiliario/                   # Pasta de dados locais (ignorada) + módulo Python legado de referência
    ├── config/
    │   ├── groups.example.json          # Modelo vazio de grupos (groups.json local é ignorado pelo Git)
    ├── data/                            # [Ignorado no Git] Banco SQLite leads.db e perfis locais
    └── src/                             # Implementação Python legada (referência)
```

### Fluxo resumido de dados

```text
Extensão Chrome (sessão do usuário) ──► /api/extension/ingest ──► Deduplicação + Backfill de datas (SQLite)
                                                                            │
                                                                            ▼
Painel Web (React) ◄── SQLite / Firestore ◄── Filtro de Confiança ◄── Gemini AI (Prompt Markdown compilado)
```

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
   - Abra **Configurações** (ícone de engrenagem no canto inferior esquerdo), escolha um **modelo pronto por nicho** ou **Personalizado**, ajuste palavras-chave/ruídos e salve.
   - Baixe e instale a **Extensão do Chrome** pelo botão em **Configurações**.
   - Cadastre seus grupos na aba **Grupos**.

### Build e Testes

```bash
# Build de produção do frontend
npm run build

# Suíte de testes unitários
node --import tsx --test src/lib/*.test.ts server/*.test.ts
```

---

## Sincronização na nuvem com Firebase (opcional)

Por padrão, o MatchScraper armazena tudo localmente em SQLite (`radar-imobiliario/data/leads.db`) e `radar-imobiliario/config/groups.json` (ambos ignorados pelo `.gitignore`).

Para ativar login Google + sincronização Firestore:
1. Copie `firebase-applet-config.example.json` para `firebase-applet-config.json`.
2. Preencha os dados do seu projeto Firebase.
3. Faça deploy das regras em `firestore.rules`.

---

## Privacidade, Segurança e Boas Práticas de Uso

- Suas senhas e cookies do Facebook **nunca** são armazenados no projeto.
- `.env*`, `firebase-applet-config.json`, `radar-imobiliario/data/`, `radar-imobiliario/config/groups.json` e `extensao-chrome/` estão bloqueados no `.gitignore`.
- **Boas práticas para reduzir risco de bloqueios na conta do Facebook:**
  - Evite intervalos muito agressivos em muitos grupos simultâneos (prefira **1 hora ou mais** na varredura automática).
  - Mantenha um limite moderado de posts por ciclo por grupo.
  - Realize sempre abordagens humanas e personalizadas — o MatchScraper apenas identifica e organiza demandas, sem enviar mensagens automáticas nem comentários em massa.
  - Considere utilizar uma conta dedicada e sempre respeite as regras de cada grupo e os Termos de Serviço da Meta.
