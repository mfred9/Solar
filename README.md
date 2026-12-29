# Solar

Painel solar pessoal: Fox ESS (produção, automático) + E-Redes (rede, por
upload de Excel), faturas em PDF lidas no browser e histórico em Redis
(Upstash via Vercel). Uso pessoal, autenticação fail-closed, segredos só no
servidor, confirmação manual antes de guardar. Guia completo de instalação
e uso: [INSTALAR.md](INSTALAR.md).

## Instalação limpa

Requer Node.js >= 20 (ver `.nvmrc` / `engines`).

```sh
npm ci        # instala pelo package-lock.json e verifica a integrity
npm run check # verificação offline + testes em test/
```

Na Vercel não há build: importar o repositório e fazer deploy; a instalação
usa o lockfile. Bibliotecas do browser vão por CDN com versão exata e SRI
(xlsx 0.20.3, Chart.js 4.4.1, pdf.js 6.5.438 + worker); `scripts/check.js`
fixa URL+SRI e a integrity de todas as entradas do lockfile (incluindo
transitivas) e falha se algum divergir, se entrar script externo novo ou
`latest`. Exceção: o CSS do Google Fonts é dinâmico, não admite SRI e fica
contido pela CSP. O check é offline: não descarrega npm/CDN, não prova que
o registo/CDN serve hoje esses bytes nem que `npm ci` passa — a instalação
limpa tem de ser confirmada onde houver npm/preview, antes de dar a
reprodutibilidade por provada.

## Variáveis de ambiente

Definir na Vercel (nunca no repositório nem em chat). Obrigatórias:
`FOX_API_KEY`, `FOX_SN`, `DASH_PASSWORD`, `DASH_SESSION_SECRET` (mínimo 32
caracteres aleatórios; sem ele o login recusa tudo) e as de ligação Redis
acrescentadas pela integração Upstash (`KV_REST_API_URL`/`KV_REST_API_TOKEN`
ou `UPSTASH_REDIS_REST_*`). Opcionais e valores por omissão: tabela em
[INSTALAR.md](INSTALAR.md#3-variáveis-de-ambiente). Mudar `DASH_PASSWORD` ou
`DASH_SESSION_SECRET` termina todas as sessões.

## Testes

```sh
npm test       # testes em test/ (descoberta recursiva, sem glob da shell)
npm run check  # comando único: check offline + os mesmos testes
```

Os testes não usam rede, segredos nem dados reais: parsers/cálculos com
fixtures sintéticas e APIs com Redis falso. Há ficheiros de regressão dos
temas da auditoria A1–A10 (`test/n146*.test.js` … `test/n155.test.js`), mais
`test/n156*.test.js` para este tema A11. O tema A12 ainda está pendente:
não há cartão nem testes dele, e nada aqui o cobre — e presença de ficheiro não
é prova de cobertura completa de cada tema, e nada disto prova Redis,
Vercel, Fox, browser ou ficheiros reais: isso só se confirma em preview. Cada teste novo deve
registar entrada sintética, estado inicial, resultado esperado, estado
persistido e evidência; fronteiras e regressão normal são obrigatórias.

## Backup

Definições → «Exportar backup JSON»: exportação completa (faturas,
excedentes, dias E-Redes e auditoria, incluindo apagados) com
schema/versão/checksum. O ficheiro não vai encriptado — guardar em local
seguro. Apagar é soft-delete recuperável (botão «Restaurar», confirmação
manual); não há purga automática enquanto a retenção não for decidida.

## Restore

1. Confirmar que o painel responde e fazer login.
2. Reimportar o JSON exportado: `POST /api/backup` com o ficheiro
   (autenticado). É idempotente — repetir devolve `same` sem duplicar;
   conflito com registo diferente devolve 409 sem escrever nada.
3. Verificar contagens/totais nos separadores e repetir o import para
   confirmar idempotência. A auditoria exportada é fundida append-only,
   sem apagar nem alterar entradas existentes.

## Rollback

Procedimento documentado, ainda não testado de ponta a ponta; fazer backup
JSON antes de deploy e antes de rollback.

1. Na Vercel, *Deployments* → deployment anterior conhecido-bom → *Promote*
   (ou reverter o commit no GitHub e deixar a Vercel publicar). Isto faz
   rollback só do código.
2. Os dados em Redis NÃO fazem rollback: mantêm-se como a versão nova os
   deixou. O restore por import também não os repõe — funde registos em
   falta e, perante registo diferente, devolve 409 sem sobrescrever nada.
   Dados errados escritos pela versão nova exigem resolução manual caso a
   caso (apagar/restaurar registos no painel); não há botão que os desfaça.
3. Confirmar que a versão antiga lê os dados/formatos atuais e as variáveis
   de ambiente existentes (versões antigas podem não conhecer variáveis ou
   formatos novos, e vice-versa). Confirmar login, indicadores Fox/DB no
   topo e um mês conhecido antes de dar o rollback por concluído. Não
   apagar variáveis de ambiente: sem `DASH_SESSION_SECRET` o login fica
   indisponível (fail-closed) nas versões que o exigem.

## Decisões pendentes (Fred, operador)

Quem decide é o Fred (operador do painel; secções 3 e 14 dos requisitos
N156/A11), não quem implementa nem quem revê. Continuam por decidir por
ele: CI, cobertura mínima e modularizar `index.html` — até lá o comando
único reproduzível é `npm run check` e o monólito fica como está — e
também local/encriptação do backup e retenção/purga. Nenhuma destas
decisões está tomada nem deve ser assumida por omissão.
