# Painel solar v1.10 — como instalar

Fox ESS (produção, automático) + E-Redes (rede, por upload de Excel), com histórico guardado numa base de dados da Vercel.

## Ficheiros
```
index.html      painel
eredes.js       leitura do Excel da E-Redes
fatura.js       leitura do PDF da fatura e divisão por mês
fluxo.js        lógica do fluxo de energia (produção, casa, rede)
version.js      número da versão (canto superior direito; também versiona a cache da app)
package.json    dependência da base de dados
manifest.webmanifest, sw.js, icon-*.png, apple-touch-icon.png   a app instalável (PWA)
lib/db.js       ligação à base de dados + palavra-passe
lib/fox.js      chamadas à FoxESS Cloud
api/fox.js      vai buscar a produção à Fox
api/upload.js   grava os dias do Excel sem duplicar
api/data.js     devolve os dados guardados ao painel
api/solar.js    curva do dia, potência atual e total da Fox
api/potencia.js maiores picos e contagem de leituras acima de limiares
api/fatura.js   guarda as faturas (só números)
api/excedente.js guarda as faturas de venda do excedente (só números)
api/status.js   estado da API Fox e da base de dados (indicadores no topo)
```

## 1. GitHub
Crie um repositório (pode ser privado) e envie **todos** os ficheiros acima, mantendo as pastas `lib` e `api`.

## 2. Vercel
*Add New → Project* → escolha o repositório → *Deploy* (não precisa de configurar build).

## 3. Variáveis de ambiente
*Project → Settings → Environment Variables*, nos três ambientes:

| Nome | Valor |
|---|---|
| `FOX_API_KEY` | chave da FoxESS Cloud (Perfil → API Management) |
| `FOX_SN` | número de série do inversor |
| `DASH_PASSWORD` | palavra-passe à sua escolha (obrigatória; sem ela as APIs recusam tudo). Mudar o valor termina todas as sessões |
| `DASH_SESSION_SECRET` | segredo de sessão independente da palavra-passe (obrigatório, mínimo 32 caracteres aleatórios; sem ele as APIs recusam tudo). Gere um valor aleatório longo — por exemplo `openssl rand -base64 48` — e guarde-o só na Vercel. Mudar o valor termina todas as sessões. **Quem já tinha o painel instalado tem de acrescentar esta variável antes do redeploy**, senão o login fica indisponível |
| `DASH_SESSION_TTL_SECONDS` | opcional: duração da sessão em segundos (omissão 28800 = 8 h) |
| `DASH_REMEMBER_TTL_SECONDS` | opcional: duração com «Lembrar neste dispositivo» (omissão 2592000 = 30 dias) |
| `DASH_AUTH_MAX_FAILURES` / `DASH_AUTH_WINDOW_SECONDS` | opcional: tentativas de login por IP (todas as rotas partilham o limite) antes de bloquear / janela (omissão 10 / 900) |
| `DASH_AUTH_LOCK_BASE_SECONDS` / `DASH_AUTH_LOCK_MAX_SECONDS` | opcional: bloqueio progressivo inicial / teto (omissão 60 / 3600) |
| `FOX_TIMEOUT_MS` / `FOX_RETRIES` | opcional: timeout por chamada Fox e repetições em timeout/rede/HTTP 5xx/429 (mesmo com corpo JSON) (omissão 8000 ms / 1; as chamadas Fox são só leituras) |
| `STATUS_CACHE_TTL_MS` | opcional: cache do estado DB/Fox no topo do painel (omissão 60000 ms; cache vem rotulada com a idade no texto e qualquer alteração — upload, fatura, excedente, import, apagar/restaurar, migração — invalida-a de imediato) |
| `DATA_PAGE_MAX` / `POTENCIA_K_MAX` | opcional: teto de página de `/api/data` (também quando só vem `offset`) e de top-K de `/api/potencia` (omissão 1000 / 50) |
| `DATA_DEFAULT_DAYS` / `DATA_DEFAULT_LIMIT` / `POTENCIA_DEFAULT_DAYS` | opcional: sem parâmetros, `/api/data` e `/api/potencia` são limitados por omissão aos últimos dias/página indicados, nunca varrem o histórico todo (omissão 366 / 366 / 366; histórico completo só com `from`/`to` ou paginação explícitos, como a UI faz) |

## 4. Base de dados
*Project → Storage → Create Database* → **Upstash (Redis)** → plano gratuito, região na Europa → ligar ao projeto.
A Vercel acrescenta sozinha as variáveis de ligação (`KV_REST_API_URL` e `KV_REST_API_TOKEN`, ou `UPSTASH_REDIS_REST_*`); o código aceita ambas.

## 5. Redeploy
*Deployments → ⋯ → Redeploy*, para as variáveis passarem a valer.

## 6. Primeiro uso
1. Abra o site, clique em **⚙ Definições**, escreva a palavra-passe e carregue em Guardar (opcionalmente «Lembrar neste dispositivo», que só alarga a sessão — a palavra-passe nunca fica guardada no browser). Se o painel responder «Palavra-passe inválida», as Definições abrem sozinhas.
2. Em «Adicionar Excel(s)», escolha o ficheiro (ou vários, ou um com vários meses).
3. Aparece um resumo, por exemplo: `300 dias novos · 0 já existiam · 0 atualizados · 0 mantidos · 1 rejeitado`.
   Dias com valores inválidos, duplicados ou lacunas são rejeitados e listados com o motivo (nunca convertidos em zeros); o ficheiro tem de trazer as colunas «Data», «Hora», «Consumo medido», «Injeção na rede medida» e «Estado».
4. Escolha em «Ver» um mês ou o ano completo.

## Separador «Solar» (só API da Fox)
- **Três cartões «agora»**, cada um com a sua cor: **Produção** (vermelho), **Consumo da casa** (preto) e **Rede** (azul quando compra; verde quando injeta). Mostram a hora da leitura e há quantos minutos foi. Se a Fox não tiver medidor, o consumo e a rede aparecem como «—, sem medidor».
- **Fluxo animado:** painéis, casa e rede ligados por setas animadas. Lógica: sol → casa = produção que não é injetada (limitada ao consumo); sol → rede = injeção; rede → casa = compra à rede. As setas só aparecem onde há fluxo (acima de 0,03 kW), ficam mais grossas e mais rápidas com mais potência, e mantêm a cabeça de seta mesmo com «reduzir movimento» ativo no telemóvel (aí ficam paradas). Uma frase por cima descreve o que se passa.
- **Atualização automática de 5 em 5 minutos** enquanto o separador Solar está aberto e visível (pára ao sair ou com o ecrã desligado); «Atualizar» força já. As leituras da Fox chegam de poucos em poucos minutos, não ao segundo.
- **Cartões do período:** produção de hoje, do mês, do ano e total desde a instalação (este último só se a Fox o fornecer).
- **Curva do dia:** produção, consumo da casa, compra à rede e injeção ao longo do dia (médias de 5 min), com setas e seletor de data.
- **Produção diária** do mês escolhido, com média, melhor e pior dia.
- **Produção mensal** do ano escolhido, com o acumulado.
- A Fox limita as chamadas por dia: o separador só consulta ao abrir e quando carrega em «Atualizar». Variáveis que o seu inversor não suporte aparecem como aviso no topo do separador; o resto continua a funcionar.
- Se a hora do dia vier desfasada, defina a variável opcional `FOX_TZ` (por omissão, `Europe/Lisbon`).

## Separador «Poupança»
- **Quadrado grande:** o que os painéis pouparam nas faturas importadas (e, por baixo, uma estimativa do período ainda sem fatura).
- **Como se calcula:** só conta o autoconsumo (produção da Fox − energia injetada). Simula-se cada fatura sem painéis: acrescenta-se ao consumo da rede os kWh autoconsumidos e recalculam-se energia, IEC e IVA (6% até 200 kWh por 30 dias, 23% acima). Potência e taxas fixas ficam iguais. O que a energia injetada rendeu vem à parte, das faturas de venda do excedente.
- **Venda do excedente:** carregue o PDF da fatura de autofaturação (EZU); o painel mostra as linhas lidas, confirma e guarda só os números. A mesma fatura não duplica e faturas com períodos sobrepostos são recusadas. O valor recebido soma-se à poupança no quadrado grande, no gráfico e no retorno.
- **Retorno do investimento:** escreva o valor investido (fica só guardado no seu browser) e o painel mostra quanto já recuperou e quando se paga, ao ritmo da média mensal.
- Usa os dados da Fox (um relatório por mês, em cache 5 min), as faturas importadas e a injeção da E-Redes.

## Separador «Potência»
- Escolha a potência contratada (por omissão 6,9 kVA). O painel usa as leituras de 15 min da E-Redes já guardadas.
- Mostra o **pico do período**, quanto da potência usa, a **menor potência com 10 % de margem**, o gráfico do pico diário com as linhas das potências possíveis e uma tabela com o n.º de leituras acima de 80 %, 90 % e 100 % de cada potência.
- Lista os 10 maiores picos (data, hora, kW).
- **Poupar baixando a potência:** escolha a potência alternativa; o preço atual vem da última fatura. O preço alternativo é uma estimativa (assume preço proporcional aos kVA): escreva o preço real da sua tarifa no campo para afinar. A poupança é calculada com IVA a 23 %.
- Limites: são médias de 15 min (o contador/disjuntor reage à potência instantânea) e só contam a energia vinda da rede. Confirme sempre com a comercializadora as condições de alteração da potência.

## Aspeto e navegação (desenho «Sinal»)
- Amarelo de sinalética e preto, tipo Archivo, numerais grandes e réguas grossas.
- Os cinco separadores (Painel, Solar, Poupança, Potência, Faturas) ficam numa **barra fixa em baixo**; as ⚙ Definições estão na linha dos indicadores, junto ao topo.

## Instalar como aplicação (PWA)
- **Android/Chrome:** abra o site → ⚙ Definições → «Instalar» (ou menu ⋮ → «Instalar aplicação»).
- **iPhone/Safari:** Partilhar → «Adicionar ao ecrã principal».
- **Computador (Chrome/Edge):** ícone de instalar na barra de endereço.
- A app abre mesmo sem rede, mas os **dados** (Fox, base de dados) precisam de ligação e nunca ficam guardados no telemóvel. Ao publicar uma versão nova, a app atualiza-se sozinha na vez seguinte em que abrir com rede.

## Sem medidor na Fox
Se a Fox só mede a produção (sem medidor/pinça ligado ao inversor), devolve zeros para consumo, compra à rede e injeção. O painel deteta isso e usa a E-Redes para a rede e a injeção; os cartões «agora» mostram «sem medidor» para o consumo e a rede, e a curva do dia só tem a produção. Tudo o resto (Painel, Poupança, Potência, Faturas) continua a funcionar com a E-Redes.

## Separador «Faturas»
- **Em falta:** por cima da tabela «Faturas importadas», uma linha a vermelho diz que períodos não têm fatura (entre a primeira e a última importadas), com os meses e o n.º aproximado de faturas; a verde quando não falta nenhum.
- **Limpeza da v1.9:** a v1.9 deixava guardar faturas «manuais»; essa função foi retirada e, ao abrir este separador, a aplicação apaga sozinha as que existirem (só essas; as faturas em PDF não são tocadas) e avisa quantas apagou.
1. Carregue o PDF da fatura (formato EDP Comercial). O painel lê-o no browser e mostra um formulário com os valores: confirme ou corrija e carregue em «Guardar fatura».
2. Só ficam guardados números (período, kWh, valores). Nunca o nome, a morada, o NIF nem o IBAN.
3. A chave é o início do período: guardar a mesma fatura outra vez só a atualiza. Uma fatura que se sobreponha a outra é recusada (apague a errada com «Apagar»).
4. A tabela «Valor mensal» divide cada fatura pelos meses e **só mostra meses completos**: como as faturas fecham a dia 20, um mês só fica completo quando as faturas seguidas cobrem todos os seus dias (os incompletos são listados por baixo, sem contar para o total). Energia: segundo o consumo diário da E-Redes (dias sem dados usam a média dos restantes; sem dados nenhuns, igual por dia); potência e taxas: igual por dia; IVA: proporcional. Pode mudar para «A meio» no seletor.

## Regras do upload (sem duplicados)
- A chave de cada registo é a **data**: enviar o mesmo ficheiro duas vezes não duplica nada.
- Só entram dias **completos** (96 leituras de 15 min; 92 ou 100 nos dias de mudança de hora). O dia parcial no início/fim de um ficheiro é rejeitado e indicado.
- Dia já existente e igual → ignorado. Existente mas diferente → atualizado.
- Um dia com dados **reais** nunca é substituído por um com leituras **estimadas**.

## Atualizar para uma nova versão
Substitua os ficheiros no GitHub pelos do novo zip; a Vercel publica sozinha. Os dados guardados mantêm-se. A versão vê-se no canto superior direito.

## Indicadores no topo
O painel mostra sempre `API Fox: OK` ou `API Fox: ERRO — <motivo>`, e o mesmo para a base de dados. É verificado ao abrir a página e quando muda a palavra-passe.

## Se algo falhar
- *«Base de dados não ligada»* → passo 4 e depois Redeploy.
- *«Palavra-passe inválida»* → confirme `DASH_PASSWORD`, escreva-a em ⚙ Definições e carregue em Guardar.
- *«A Fox devolveu um erro»* → confirme `FOX_API_KEY` e `FOX_SN`; copie aqui o código de erro (`errno`) que aparece.
- Para testar a base de dados: abra `/api/data` no browser (com palavra-passe definida dará erro 401; sem ela deve mostrar `{"days":[...]}`).

## Backup e eliminação recuperável (N150)

- Definições → «Exportar backup JSON»: exportação completa (faturas, excedentes,
  dias E-Redes e auditoria, incluindo apagados) com schema/versão/checksum.
  O ficheiro não vai encriptado — guarde-o em local seguro (decisão pendente).
- Apagar fatura/excedente é soft-delete recuperável: os apagados aparecem
  nos separadores «Faturas»/«Poupança» com botão «Restaurar» (confirmação
  manual) e nas APIs (`deleted` no GET; restore por
  `POST /api/fatura?action=restore` / `POST /api/excedente?action=restore`);
  não há purga automática enquanto a retenção não for decidida.
- Reimportar: `POST /api/backup` com o JSON exportado (idempotente; conflito
  com registo diferente devolve 409 sem escrever nada). O import valida cada
  registo como nas APIs, rejeita duplicados diferentes/sobreposições dentro
  do ficheiro e corre sob os mesmos locks das escritas; a auditoria
  exportada é fundida sem apagar nem alterar entradas existentes
  (append-only), com as entradas vindas do ficheiro marcadas
  `imported: true` para não se confundirem com as geradas localmente.
  A exportação inclui entradas de auditoria órfãs (fora do índice) e,
  se alguma entrada do índice tiver perdido o valor, falha em vez de
  entregar um histórico incompleto como se estivesse completo. Se uma
  escrita falhar entre os dados e a auditoria (erro visível), repetir
  a mesma operação repara a auditoria em falta, uma só vez. Cada
  operação tem um identificador único na intenção de auditoria, por
  isso operações distintas sobre o mesmo registo (ex.: apagar,
  restaurar e apagar outra vez) têm entradas distintas e nenhuma
  consome a intenção pendente de outra.
- As faturas «manuais» antigas arquivadas pela migração aparecem na lista
  de apagadas recuperáveis e podem ser restauradas; restauradas ficam
  visíveis numa secção própria, fora dos cálculos e sem voltar a ser
  arquivadas pela migração.

## Testes, restore e rollback (N156)

Instalação pelo lockfile: `npm ci` e comando único `npm run check`
(verificação offline de lockfile com hashes fixados/CDN+SRI/sintaxe/README
+ testes em test/ com fixtures sintéticas e Redis falso, sem rede nem
dados reais; o check não prova `npm ci` nem serviços reais). Backup,
restore (import idempotente, conflito 409 sem sobrescrever) e rollback
(só código; dados em Redis não fazem rollback e o procedimento ainda não
foi testado de ponta a ponta): ver limites em [README.md](README.md).
