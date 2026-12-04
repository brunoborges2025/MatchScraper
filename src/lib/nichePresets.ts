import type { SearchCriteriaConfig } from '../types/radar';

export interface NichePreset {
  id: string;
  label: string;
  shortDesc: string;
  isCustom?: boolean;
  criteria: SearchCriteriaConfig;
}

export const CUSTOM_NICHE_SKELETON = `## Perfil do Lead Qualificado
Identifique **pessoas reais ou empresas** demonstrando interesse ativo no seu produto ou serviço:
- Interessados em **comprar, contratar ou pedir orçamento** para: [descreva seu produto ou serviço].
- Pessoas pedindo **indicação ou recomendação** relacionada ao seu ramo, mesmo em posts curtos ou informais.

## Critérios de Qualificação
- Exija sinal claro de **demanda ativa** (quem precisa contratar ou comprar agora).
- Extraia o item/serviço solicitado, a região/bairro e o orçamento quando citados.
- Descarte anúncios de concorrentes, ofertas comerciais, spam e assuntos fora do tema.`;

export const NICHE_PRESETS: NichePreset[] = [
  {
    id: 'imobiliario',
    label: 'Mercado Imobiliário',
    shortDesc: 'Compra, locação, permuta e indicação de imóveis',
    criteria: {
      nicheName: 'Mercado Imobiliário',
      searchGoal: `## Perfil do Lead Qualificado
Identifique **pessoas físicas reais** publicando busca ativa por imóvel ou pedindo indicação para moradia, investimento ou temporada:
- Interessados em **comprar** casa, apartamento, terreno, chácara ou ponto comercial.
- Interessados em **alugar** (locação anual/definitiva ou temporada), mesmo em posts curtos ou informais (ex.: "alguém sabe de casa pra alugar no centro?").
- Pessoas buscando **permuta**, financiamento imobiliário ou **indicação de corretor/imobiliária de confiança**.

## Critérios de Qualificação
- Exija sinal claro de **demanda ativa** (quem quer adquirir ou locar).
- Extraia com precisão o tipo de imóvel, número de quartos, bairro/cidade e orçamento citado.
- Em caso de dúvida entre anúncio velado de corretor e cliente real, avalie o tom do texto: ofertas com tabela, CRECI, "oportunidade imperdível" ou "agende sua visita" são sempre ruído.`,
      includeKeywords: [
        'Procuro casa',
        'Alugar imóvel',
        'Compro casa',
        'Apartamento para alugar',
        'Terreno à venda',
        'Kitnet',
        'Indicação de imóvel',
        'Indicação de corretor',
        'Permuta de imóvel',
        'Casa 2 ou 3 quartos',
      ],
      excludeKeywords: [
        'Corretor ou imobiliária anunciando imóvel',
        'Proprietário vendendo ou alugando (Vendo / Alugo)',
        'Construtora anunciando lançamento na planta',
        'Serviços (pedreiro, mudança, carreto, faxina, reforma)',
        'CRECI, tabela promocional ou "agende sua visita"',
        'Memes, política ou assuntos fora do tema',
      ],
      intentLabels: {
        primary: 'Compra',
        secondary: 'Aluguel',
        other: 'Permuta / Outro',
      },
    },
  },
  {
    id: 'veiculos',
    label: 'Veículos e Automóveis',
    shortDesc: 'Compra, troca, financiamento e indicação de carros/motos',
    criteria: {
      nicheName: 'Veículos e Automóveis',
      searchGoal: `## Perfil do Lead Qualificado
Identifique **compradores reais** procurando veículos ou pedindo recomendação no grupo:
- Pessoas buscando **comprar** carro seminovo, usado, utilitário, caminhonete ou moto (à vista, financiado ou assumindo financiamento).
- Pessoas pedindo **indicação de concessionária, revenda confiável, despachante ou mecânico/vistoria pré-compra**.
- Interessados em **troca com volta** demonstrando intenção concreta de fechar negócio.

## Critérios de Qualificação
- Priorize posts com modelo desejado, ano, faixa de preço ou cidade.
- Descarte rigorosamente anúncios de vendedores, garagistas, lojistas, repasses ou rifas de veículos.`,
      includeKeywords: [
        'Procuro carro',
        'Compro carro usado',
        'Compro moto',
        'Financiamento de veículo',
        'Assumo financiamento',
        'Indicação de loja de carros',
        'Carro até R$',
        'Troco por carro',
        'Indicação de mecânico',
      ],
      excludeKeywords: [
        'Lojista, concessionária ou garagista anunciando estoque',
        'Vendedor particular anunciando ("Vendo", "Passo", "Repasse")',
        'Rifa, sorteio ou consórcio sendo ofertado',
        'Peças avulsas, som automotivo ou lava-rápido anunciando',
        'Publicações de sinistro, memes ou notícias de trânsito',
      ],
      intentLabels: {
        primary: 'Compra',
        secondary: 'Troca / Financ.',
        other: 'Indicação / Outro',
      },
    },
  },
  {
    id: 'energia-solar',
    label: 'Energia Solar',
    shortDesc: 'Orçamento de placas solares e redução de conta de luz',
    criteria: {
      nicheName: 'Energia Solar e Fotovoltaica',
      searchGoal: `## Perfil do Lead Qualificado
Identifique **proprietários de residências, comércios ou áreas rurais** com interesse real em energia solar:
- Pessoas pedindo **orçamento ou cotação** para instalar placas/painéis solares.
- Dúvidas práticas de compra (ex.: "quanto custa colocar energia solar pra conta de R$ 600?", "vale a pena instalar?", "alguém indica empresa boa de energia solar?").
- Buscas por **manutenção, limpeza ou ampliação** de sistema fotovoltaico existente.

## Critérios de Qualificação
- Considere leads tanto quem pede orçamento direto quanto quem pede indicação de empresa confiável na região.
- Descarte anúncios de integradores, kits promocionais, vagas de instalador e propaganda de financiamento solar.`,
      includeKeywords: [
        'Orçamento energia solar',
        'Instalar placa solar',
        'Indicação empresa energia solar',
        'Quanto custa energia solar',
        'Energia fotovoltaica',
        'Reduzir conta de luz',
        'Manutenção placa solar',
        'Kit solar residencial',
      ],
      excludeKeywords: [
        'Empresa ou integrador anunciando instalação/promoção',
        'Vendedor oferecendo financiamento ou desconto na conta de luz',
        'Vaga de emprego para instalador ou vendedor solar',
        'Notícias genéricas sobre tarifa ou política energética',
        'Spam ou corrente de grupo',
      ],
      intentLabels: {
        primary: 'Instalação',
        secondary: 'Manutenção',
        other: 'Orçamento / Dúvida',
      },
    },
  },
  {
    id: 'reformas-servicos',
    label: 'Reformas e Serviços',
    shortDesc: 'Pedreiro, eletricista, marcenaria, ar-condicionado e obras',
    criteria: {
      nicheName: 'Reformas, Construção e Serviços Residenciais',
      searchGoal: `## Perfil do Lead Qualificado
Identifique **clientes finais** precisando contratar mão de obra ou empresa para casa, apartamento ou comércio:
- Pedidos de **orçamento ou indicação** para pedreiro, pintor, eletricista, encanador, gesseiro, marceneiro, vidraceiro ou serralheiro.
- Demandas de **instalação/manutenção de ar-condicionado**, telhado, impermeabilização, piscina ou reforma completa.
- Urgências residenciais (vazamento, curto-circuito, reparo rápido) com intenção imediata de contratação.

## Critérios de Qualificação
- Extraia claramente o serviço solicitado, bairro/cidade e se há urgência ou metragem citada.
- Descarte qualquer prestador se oferecendo ("Faço serviços de...", "Orçamento sem compromisso", panfletos digitais).`,
      includeKeywords: [
        'Preciso de pedreiro',
        'Indicação de eletricista',
        'Indicação de pintor',
        'Orçamento de reforma',
        'Instalação de ar-condicionado',
        'Marceneiro móveis planejados',
        'Indicação de encanador',
        'Serralheiro ou vidraceiro',
        'Alguém indica profissional',
      ],
      excludeKeywords: [
        'Profissional ou empresa oferecendo serviços ("Faço", "Executamos")',
        'Divulgação de portfólio ou "orçamento sem compromisso"',
        'Loja de material de construção anunciando oferta',
        'Vaga de ajudante ou servente de obra',
        'Posts políticos, memes ou assuntos fora do tema',
      ],
      intentLabels: {
        primary: 'Obra / Reforma',
        secondary: 'Manutenção',
        other: 'Orçamento / Indicação',
      },
    },
  },
  {
    id: 'saude-estetica',
    label: 'Saúde e Estética',
    shortDesc: 'Odontologia, clínicas, exames e procedimentos estéticos',
    criteria: {
      nicheName: 'Saúde, Odontologia e Estética',
      searchGoal: `## Perfil do Lead Qualificado
Identifique **pacientes e clientes reais** procurando atendimento particular ou por convênio:
- Pedidos de **indicação de dentista** (implante, aparelho/ortodontia, clareamento, prótese, urgência odontológica).
- Buscas por **clínicas médicas, dermatologista, psicólogo, fisioterapia, nutricionista ou laboratório de exames**.
- Interesse em **procedimentos estéticos** (harmonização, depilação a laser, limpeza de pele, estética corporal) perguntando valores ou recomendações.

## Critérios de Qualificação
- Capte tanto perguntas diretas de preço/agenda quanto pedidos abertos de indicação na cidade.
- Descarte propagandas de clínicas, campanhas promocionais de procedimentos e anúncios de profissionais.`,
      includeKeywords: [
        'Indicação de dentista',
        'Implante dentário',
        'Aparelho ortodôntico',
        'Indicação de clínica',
        'Indicação de psicólogo',
        'Fisioterapia',
        'Limpeza de pele ou estética',
        'Quanto custa consulta',
        'Atendimento particular',
      ],
      excludeKeywords: [
        'Clínica ou profissional anunciando consulta ou promoção',
        'Combo promocional de estética ou "agende já sua avaliação"',
        'Venda de cosméticos, suplementos ou catálogo',
        'Vaga para recepcionista, auxiliar ou dentista',
        'Correntes, notícias ou conteúdo fora do tema',
      ],
      intentLabels: {
        primary: 'Consulta / Proc.',
        secondary: 'Estética / Plano',
        other: 'Indicação / Dúvida',
      },
    },
  },
  {
    id: 'seguros-planos',
    label: 'Seguros e Planos',
    shortDesc: 'Seguro auto, plano de saúde, vida e consórcios',
    criteria: {
      nicheName: 'Seguros, Planos de Saúde e Consórcios',
      searchGoal: `## Perfil do Lead Qualificado
Identifique **pessoas físicas ou empresas** procurando proteção patrimonial, saúde ou planejamento financeiro:
- Pedidos de **cotação ou indicação de corretor** para seguro automotivo, residencial, empresarial ou de vida.
- Pessoas buscando **plano de saúde** (individual, familiar, MEI ou PME) ou plano odontológico, comparando rede e valores.
- Interessados pesquisando **consórcio** de imóvel ou veículo com dúvida real de adesão.

## Critérios de Qualificação
- Valorize posts que citem idade, quantidade de vidas, modelo do veículo ou se possui CNPJ/MEI.
- Descarte qualquer corretor, consultor ou associação de proteção veicular fazendo propaganda.`,
      includeKeywords: [
        'Cotação de seguro',
        'Indicação de corretor de seguros',
        'Plano de saúde familiar',
        'Plano de saúde MEI',
        'Seguro de carro',
        'Seguro residencial',
        'Consórcio de imóvel ou carro',
        'Qual melhor plano de saúde',
      ],
      excludeKeywords: [
        'Corretor ou consultor anunciando planos ou tabelas',
        'Proteção veicular oferecendo adesão promocional',
        'Anúncio de empréstimo consignado ou cartão de crédito',
        'Reclamação genérica sem intenção de contratar novo plano',
        'Spam ou corrente de grupo',
      ],
      intentLabels: {
        primary: 'Nova Cotação',
        secondary: 'Renovação / Plano',
        other: 'Indicação / Dúvida',
      },
    },
  },
  {
    id: 'eventos-festas',
    label: 'Eventos e Festas',
    shortDesc: 'Buffet, espaços, decoração, fotografia e encomendas',
    criteria: {
      nicheName: 'Eventos, Festas e Gastronomia',
      searchGoal: `## Perfil do Lead Qualificado
Identifique **anfitriões, noivos, pais e organizadores** buscando fornecedores para eventos:
- Pedidos de **orçamento ou indicação** de buffet, salão de festas, chácara para evento, decoração, fotografia/filmagem ou DJ/som.
- Buscas por **bolos decorados, docinhos, salgados por encomenda, churrasqueiro ou bartender** para aniversário, casamento ou confraternização.
- Perguntas sobre disponibilidade de data ou espaço para número específico de convidados.

## Critérios de Qualificação
- Extraia o tipo de evento, data aproximada, região e quantidade de convidados quando citados.
- Descarte fornecedores divulgando agenda aberta, kits de festa ou cardápios.`,
      includeKeywords: [
        'Indicação de buffet',
        'Chácara ou salão para festa',
        'Orçamento decoração festa',
        'Indicação de fotógrafo',
        'Bolo e doces por encomenda',
        'Salgados para festa',
        'Churrasqueiro para evento',
        'DJ ou som para festa',
      ],
      excludeKeywords: [
        'Fornecedor anunciando kit festa, agenda aberta ou promoção',
        'Cardápio diário de marmitex ou delivery comum',
        'Divulgação de show, balada ou ingresso',
        'Venda de itens usados de festa',
        'Memes, rifas ou spam',
      ],
      intentLabels: {
        primary: 'Contratação',
        secondary: 'Locação / Espaço',
        other: 'Orçamento / Indicação',
      },
    },
  },
  {
    id: 'educacao-aulas',
    label: 'Educação e Aulas',
    shortDesc: 'Reforço escolar, idiomas, música, cursos e personal',
    criteria: {
      nicheName: 'Educação, Aulas Particulares e Cursos',
      searchGoal: `## Perfil do Lead Qualificado
Identifique **alunos ou pais/responsáveis** buscando aprendizado, aulas ou treinamento:
- Pedidos de **indicação de professor particular** (matemática, português, física, química, reforço escolar, alfabetização).
- Buscas por **aulas de inglês/idiomas, música (violão, piano, canto), informática, preparatório para vestibular/concurso ou autoescola**.
- Pessoas procurando **personal trainer, aulas de natação, pilates ou esportes** na região.

## Critérios de Qualificação
- Considere tanto buscas presenciais quanto online quando o autor pede indicação ou valor.
- Descarte professores, escolas e plataformas anunciando matrículas abertas ou descontos.`,
      includeKeywords: [
        'Professor particular',
        'Reforço escolar',
        'Aula de inglês',
        'Indicação de escola ou curso',
        'Aula de música',
        'Indicação de personal trainer',
        'Preparatório concurso ou ENEM',
        'Indicação de autoescola',
      ],
      excludeKeywords: [
        'Professor ou escola anunciando matrículas abertas',
        'Venda de apostilas, PDFs ou cursos gravados',
        'Divulgação de bolsa ou campanha comercial de faculdade',
        'Vaga de emprego para docente ou monitor',
        'Assuntos fora do tema ou spam',
      ],
      intentLabels: {
        primary: 'Curso / Matrícula',
        secondary: 'Aula Particular',
        other: 'Indicação / Dúvida',
      },
    },
  },
  {
    id: 'personalizado',
    label: 'Personalizado',
    shortDesc: 'Comece do zero com nicho, palavras-chave e ruídos em branco + esqueleto Markdown',
    isCustom: true,
    criteria: {
      nicheName: '',
      searchGoal: CUSTOM_NICHE_SKELETON,
      includeKeywords: [],
      excludeKeywords: [],
    },
  },
];

export function getNichePresetById(id: string): NichePreset | undefined {
  return NICHE_PRESETS.find((preset) => preset.id === id);
}
