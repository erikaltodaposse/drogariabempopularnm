# SPEC — Checkpoint Drogaria

Registro do escopo e das decisões. A base veio do Checkpoint Nil (sistema da Nil Cosméticos, uma funcionária);
aqui ficam as regras herdadas que continuam valendo e o que mudou para a Drogaria Bem Popular.

## 1. Resumo

Aplicação web mobile-first para a Drogaria Bem Popular. Dois funcionários registram o checklist diário com
fotos e o fechamento do dia, cada um no próprio celular e com as próprias tarefas. A gerência
distribui as tarefas, confere o dia de cada um e compara o desempenho dos dois.

## 2. Perfis

| Papel | Entrada | Pode |
| --- | --- | --- |
| employee | PIN de 4 a 6 dígitos (único por pessoa) | Próprio dia: marcar as próprias tarefas, anexar foto, fechar dia, trocar PIN |
| manager (gerência) | e-mail e senha | Painel da equipe, editor de tarefas com responsável, ajustes, equipe, exportação |

O seed cria dois funcionários, com PINs iniciais `1234` e `5678` e troca obrigatória no primeiro acesso. Até trocar,
a API só responde `/api/me`, `/api/auth/change-pin` e `/api/auth/logout`.

## 3. Regras de negócio

- **Responsável por tarefa** (`checklist_tasks.assignee`): id de um funcionário ou nulo (todos). O snapshot do dia
  de cada pessoa leva só as tarefas dela e as de todos; blocos que ficam vazios saem do dia dela.
- **Sem registro de ponto.** Não há entrada, saída nem etiqueta NFC. A única tarefa automática é "fechar o dia",
  que é de todos (cada um fecha o seu) e pode ser feita a qualquer hora do dia.
- **Meta diária por pessoa** (`settings.meta_pontos`, padrão 100). O checklist padrão dá exatamente 100 para cada um.
- **Sem postagens.** A drogaria não faz postagens: não há roteiro, prompts nem tarefa de postagens. As tabelas
  `posts` e `post_checks` continuam no banco (migrações publicadas não mudam), mas nada as usa.
- `pontos_dia` = soma das tarefas marcadas no snapshot do dia daquela pessoa.
- `adesão` = pontos totais / (dias trabalhados × meta). Dia trabalhado = registro com pelo menos um check.
- **Contagem de estoque** (`stock_counts`, `stock_count_parts`, migração 6): lista ordenada de partes, compartilhada
  pelos funcionários. Cada parte guarda quem contou e quando, e uma anotação de onde parou (apagada quando a parte é
  contada). A próxima parte é a primeira não contada. A contagem fecha quando todas estão contadas e reabre se uma
  for desmarcada. Não guarda quantidades. A gerência edita nome e partes sem perder o andamento
  (parte contada não sai) e pode cancelar. Rotas em `/api/counts`.
- **Tarefa de contagem** (`auto = 'count'`, migração 7): tarefa do checklist que mostra as partes da contagem em
  andamento e fica feita enquanto a pessoa tiver contado pelo menos uma parte naquele dia. Sem contagem em andamento,
  é marcada à mão. Não pede foto.
- **Resumo para o painel da Selma** (`/api/painel/resumo`, 17/12): rota sem sessão, protegida pela variável
  `PAINEL_CHAVE`, lida pelo dashboard externo da Selma. Só agregados (contagem, equipe do dia, adesão 30d).
- Expediente de segunda a sábado (`dias_expediente = 1,2,3,4,5,6`).
- Faixas: Ouro ≥ 95%, Prata 88–94%, Bronze 80–87%, Abaixo < 80%. Só cálculo e exibição.
- Snapshot congelado no primeiro registro do dia. Editar o checklist cria nova versão; o dia de hoje ainda vazio
  é regravado, já filtrado para o dono do dia.
- Foco de limpeza por dia da semana substitui `{foco}` no texto da tarefa.
- Nenhuma rota altera checks de dias anteriores.

## 4. Arquitetura

Igual ao Checkpoint Nil: Node 20+, Express 4, SQLite pelo libSQL (Turso na Vercel, arquivo local no
desenvolvimento), frontend em HTML, CSS e JS puros sem build, fotos no Vercel Blob ou em disco, testes com
`node:test` + `supertest`.

## 5. Decisões

1. **Código copiado do Checkpoint Nil** em vez de começar do zero — o Erik pediu "a ideia do projeto da Nil";
   fotos, exportação e backup vêm prontos.
2. **Responsável na própria tarefa do checklist** (migração 4), e não uma tabela de atribuição à parte — o
   checklist já é por dia da semana e versionado; a atribuição segue a mesma versão. O editor filtra por pessoa
   ("Ver tarefas de") e a tarefa nova nasce da pessoa escolhida.
3. **Responsável guardado como id do funcionário.** Trocar a pessoa do cargo é renomear o funcionário em Ajustes;
   o histórico continua ligado ao mesmo registro.
4. **"Todos" significa que cada um faz a sua**, no próprio dia, e não "quem fizer primeiro" — mantém o placar
   individual simples e justo.
5. **Meta igual para os dois** — o editor mostra a soma de cada funcionário e avisa quem ficou abaixo da meta, em
   vez de uma meta por pessoa.
6. **Login continua só por PIN**, sem escolher o nome — os PINs nunca se repetem (troca e PIN provisório recusam
   PIN de outra pessoa).
7. **Novo `GET /api/manager/team`**: o resumo do painel (o mesmo `summarize`) para cada funcionário ativo, as 3
   tarefas que mais falham e o dia de hoje. As rotas individuais (`summary`, `days`, `failures`, `export.csv`)
   continuam com `?user_id`.
8. **Painel com "Equipe lado a lado"** no topo (cartões por pessoa e barras de adesão, tarefas feitas e
   pontualidade, com a frase de quem está à frente) e "Desempenho de …" com seletor de pessoa para o detalhe.
   Cada pessoa tem uma cor, sempre acompanhada do nome.
9. **Equipe em Ajustes**: renomear (`PUT /api/manager/employees/:id`) e PIN provisório
   (`POST /api/manager/employees/:id/reset-pin`), que obriga a troca e derruba as sessões abertas.
10. **Cores da logo oficial (enviada pelo Erik em 05/11, fundo branco)**: vermelho `#E00000` no cabeçalho, botões e
    abas; verde `#1FA51C`/`#037D02` para o que foi feito (tarefa marcada, barras, anel de pontos), já que vermelho em
    progresso leria como erro; amarelo `#FEDF03` na faixa do cabeçalho; azul `#0028AE` como cor de uma pessoa no
    comparativo; texto quase preto, como o "POPULAR BRASIL" da logo. A logo completa fica num cartão branco na tela
    de entrada; o ícone (cabeçalho e navegador) é a cruz da logo em SVG. Fonte cursiva da Nil removida.
11. **Checklist padrão por função** (pedido do Erik em 05/11): o primeiro funcionário, Jaqueline, é do caixa e
    atendimento (abrir a loja, caixa, limpeza do foco, gôndolas, preços, WhatsApp, fechamento de caixa); o segundo,
    Bruno, é o farmacêutico (geladeira com foto da temperatura, receitas e SNGPC, validade, recebimento, reposição,
    controlados). 14 tarefas, 100 pontos para cada um. "Restaurar padrão" aceita vários dias de uma vez.
12. **Roteiro de postagens removido** (05/11: "eles não fazem postagens"): sai a aba Roteiro, a tarefa de
    postagens, os prompts, o estilo da marca em Ajustes e as rotas `/api/manager/posts` e `/api/day/:date/posts`.
    O seed troca o checklist antigo pelo novo só se nenhum dia tiver sido registrado.
13. **Registro de ponto removido** (05/11: "não tem necessidade desse botão de registrar entrada"): saem
    entrada, saída, etiqueta NFC, saída após a tolerância e as colunas de entrada e saída da planilha. Os pontos das
    duas tarefas de ponto foram para as tarefas de cada um. Num checklist antigo, as tarefas de ponto ficam fora dos
    dias novos e somem ao abrir o editor; o dia de hoje ainda vazio é remontado sem elas. As colunas do banco ficam.
14. **Removido o ajuste do snapshot antigo da Nil** (`upgradeLegacyDay`) — esta base começa com banco novo.
15. **Contagem de estoque dentro da tarefa** (05/11, Erik achou o cartão separado redundante): a contagem aparece
    dentro da tarefa de contagem do checklist e a marca sozinha quando a pessoa conta uma parte no dia, valendo os
    pontos da tarefa. Quem não tem essa tarefa no checklist vê a contagem num cartão à parte.
16. **Fuso de Manaus mantido** — a confirmar com o Erik.
17. **Contagem guiada pelo Inova Pharma** (17/12, Erik: "Jaqueline começar a desempenhar com base na realidade do Inova";
    o Bruno fica de fora por enquanto). Migração 8: `inova_items` (produtos dos CSVs, chave = código de barras ou
    nome), `inova_imports`, `inova_counts` (lista do dia por pessoa, com o estoque do Inova congelado na hora em que
    a lista é montada) e `task_checks.points` (pontos parciais; nulo = pontos cheios). Tarefa `auto = 'inova'`.
    - 15 produtos por dia (combinado com o Erik). Prioridade: negativo → falta com estoque → curva A zerado com venda
      em 60 dias → outros zerados com venda. Controlados da Portaria 344 saem pelo nome (C1, B1, A3, 344/98).
      Contado há menos de 30 dias não volta.
    - Estoque completo (28/12, Erik: a contagem começa pelos negativos e depois segue para as outras partes): com o
      `estoque_completo.csv` importado (migração 9, `inova_items.in_full`), acabadas as prioridades a lista segue pelo
      resto da loja com estoque: nunca contados primeiro, depois os contados há mais tempo, curva A antes de B e C.
    - Contagem às cegas: a API da funcionária não devolve estoque do sistema nem o motivo.
    - Pontos proporcionais (`round(pontos × contados / total)`), para contar pela metade não valer a tarefa inteira.
    - Importação manual de CSV pela gerência (Fase 1). Ler direto da pasta do Drive fica para a Fase 2.
    - **Não grava no Inova**: não há API pública de escrita. A gerência ajusta à mão e marca "Ajustado no Inova";
      a planilha das diferenças tem `ean;produto;quantidade_contada;...`.
    - **Arquivo de coletor** (17/12, o suporte da Inova confirmou que o Inventário importa arquivo de coletor):
      `GET /api/inova/coletor.txt` gera `CodigoBarras;Quantidade` (ponto e vírgula, sem cabeçalho) com as diferenças
      em aberto que têm EAN; `POST /api/inova/divergences/resolve-coletor` marca essas como ajustadas. Importar no
      mesmo dia da contagem, porque venda depois de contado muda o estoque.
18. **Bônus semanal** (17/12, a Selma paga R$ 25 por semana a quem bater a meta): `bonus_semana_valor` (25),
    `bonus_semana_pontos` (450 = 90% de 5 × 100) e `bonus_semana_dias_contagem` (4 dias com a lista completa; era 540 e 5 até 28/12,
    quando cada um passou a trabalhar 5 dias por semana). Sem
    essa trava, daria para pular a contagem um dia e ainda bater 90%. Só aparece para quem tem a tarefa `inova`.
19. **Busca automática no Drive** (17/12, Erik escolheu a conta de serviço do Google): cron da Vercel às 10h UTC chama
    `GET /api/inova/cron` (protegido por `CRON_SECRET`), que acha os dois CSVs na pasta `INOVA_DRIVE_FOLDER_ID` com a
    conta de serviço (`GOOGLE_SERVICE_ACCOUNT_JSON`, escopo `drive.readonly`, JWT assinado com `node:crypto`, sem
    dependência nova) e importa. Link público por id de arquivo fica como alternativa. Importação à mão continua.
20. **Meta do dia** (30/12, pedido do Erik): meta e supermeta de vendas da loja na tela dos funcionários, por dia. O Erik
    não quer que eles vejam quanto a loja vende no mês, então o mês aparece só em porcentagem. Os valores ficam no painel
    da Selma (repositório privado), porque este repositório é público. O prêmio não aparece no app.

## 6. Pendências

- Horários de turno e cidade (fuso).
- Revisar com o Erik o checklist padrão e a divisão de tarefas.
- Testar a primeira importação do arquivo de coletor no Inventário do Inova com a Selma e o suporte.
- Um CSV com o estoque completo deixaria a lista da contagem guiada rodar toda a curva A, e não só os zerados.
- Deploy: criar o banco no Turso, conectar o Blob e cadastrar as variáveis (README, Deploy na Vercel).
