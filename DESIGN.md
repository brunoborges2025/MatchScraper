# DESIGN.md — Radar Imobiliário

> Sistema de Design e Direção Visual oficial do **Radar Imobiliário**, alinhado ao guia de redesign SaaS minimalista com sidebar lateral recolhível e **zero uso de laranja**.

---

## 1. Direção Estética

- **Conceito:** SaaS minimalista claro (inspirado na clareza operacional de produtos modernos como ChatGPT / Linear).
- **Hierarquia:** Fundo cinza muito claro (`#F7F8FA`), cards brancos (`#FFFFFF`) com bordas delicadas (`#E5E7EB`) e sombra sutil (`0 2px 8px rgba(16, 24, 40, 0.04)`).
- **Ação principal:** Grafite/Preto (`#111827`, hover `#273244`) com texto branco.
- **Verde (`#16A34A` / `#EAF8EF`):** Reservado exclusivamente a estados positivos, conexões ativas, switches ligados e confirmações.
- **Regra absoluta:** Não utilizar laranja em nenhum componente (botões, bordas, ícones, sliders ou destaques).

---

## 2. Tokens de Cor

| Token CSS | HEX | Uso |
| :--- | :--- | :--- |
| `--color-canvas` | `#F7F8FA` | Fundo geral da área principal |
| `--color-surface` | `#FFFFFF` | Sidebar, cards, tabelas e inputs |
| `--color-surface-subtle` | `#EEF0F3` | Item ativo na sidebar, filtros inativos |
| `--color-surface-hover` | `#F3F4F6` | Hover suave em superfícies |
| `--color-text-primary` | `#111827` | Títulos, números KPI, texto principal |
| `--color-text-secondary` | `#667085` | Subtítulos, descrições, labels secundários |
| `--color-text-aux` | `#98A2B3` | Placeholders e detalhes auxiliares |
| `--color-border` | `#E5E7EB` | Bordas hairline `1px` de cards e divisores |
| `--color-border-strong` | `#D0D5DD` | Bordas de campos de formulário e botões secundários |
| `--color-ink` | `#111827` | Botão primário, filtro ativo, thumb do slider, foco |
| `--color-ink-hover` | `#273244` | Hover do botão primário |
| `--color-success` | `#16A34A` | Ponto verde ativo, switch ligado, ícone de sucesso |
| `--color-success-text` | `#15803D` | Texto verde acessível sobre `#EAF8EF` |
| `--color-success-soft` | `#EAF8EF` | Banner de extensão conectada, badge de grupos ativos |
| `--color-danger` | `#B91C1C` | Erros reais, checkpoint do Facebook, confirmação de exclusão |

---

## 3. Tipografia e Geometria

- **Fonte principal:** `Inter` (`400`, `500`, `600`, `700`).
- **Dados / Timestamps / URLs:** `JetBrains Mono` com `tabular-nums`.
- **Escala:**
  - Título de página (`h1`): `24px–26px`, peso `700`, tracking `-0.025em`.
  - Título de card (`h2`): `15px–16px`, peso `600`.
  - KPI numérico: `26px–28px`, peso `700`, `tabular-nums`.
  - Corpo / tabela: `13px–14px`, peso `400–500`.
- **Raios:** Cards `14px–16px` (`rounded-2xl`), botões/inputs `8px–10px` (`rounded-[9px]`), pills `9999px`.

---

## 4. Estrutura Global (Sidebar Lateral + Área de Conteúdo)

- **Sidebar esquerda (`#FFFFFF`, borda direita `1px solid #E5E7EB`):**
  - Expandida (`224px`): topo com símbolo da casa + `Radar Imobiliário` à esquerda e botão `PanelLeft` de recolher/expandir à direita; navegação principal com `Leads` e `Grupos`; rodapé com perfil do usuário (`Avatar` + nome/status) e botão compacto de engrenagem (`Configurações`) ao lado.
  - Recolhida (`68px`): topo exibe apenas o ícone da casinha em repouso e alterna suavemente para `PanelLeft` + tooltip `"Expandir menu"` no hover/foco (estilo Gemini/ChatGPT); ícones de navegação centralizados com tooltip; rodapé com engrenagem e avatar empilhados com tooltips.
  - Item ativo: fundo `#EEF0F3`, texto/ícone `#111827` e filete lateral esquerdo discreto em `#111827`.
  - Mobile (`< md`): drawer lateral acessível acionado pelo cabeçalho compacto.
- **Cabeçalho da área de conteúdo:**
  - Discreto à direita: pill de status da Extensão (`Extensão ativa` com ponto verde quando conectada, ou estado neutro quando desconectada) e ação de varredura quando aplicável.
- **Telas:**
  1. **Leads (`Fila de Demanda`):** 4 cards de KPI individuais com ícone no topo, pills de status (ativo em grafite `#111827`), filtros compactos de intenção/ordenação, busca e estado vazio centralizado com botão `Rodar Varredura Agora`.
  2. **Grupos (`Grupos Monitorados`):** badge verde dinâmico de grupos ativos, card de cadastro em linha única no desktop e tabela com seletor de limite, switch verde `Ativo`/`Inativo` e remoção com confirmação inline.
  3. **Configurações:** grid em 2 colunas no desktop — esquerda (`Extensão do Chrome` + card próprio `Varredura automática`) e direita (`Conta na Nuvem` + `Critérios do filtro IA`).
  4. **Popup da Extensão Chrome (`server/extensionBuilder.ts`):** sincronizado com a mesma paleta grafite/branco/verde sem laranja.
