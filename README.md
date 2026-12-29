# Solar

Painel solar pessoal: Fox ESS (produção, automático) + E-Redes (rede, por
upload de Excel), faturas em PDF lidas no browser e histórico em Redis
(Upstash via Vercel). Uso pessoal, autenticação fail-closed, segredos só no
servidor, confirmação manual antes de guardar. Guia completo de instalação
e uso: [INSTALAR.md](INSTALAR.md).

## Instalação limpa

Requer Node.js >= 20 (ver `.nvmrc` / `engines`).

```sh
npm ci        # instala exatamente o package-lock.json (versões fixadas)
npm run check # verificação offline + suite completa
```

Na Vercel não há build: importar o repositório e fazer deploy; a instalação
usa o lockfile. Bibliotecas do browser vão por CDN com versão exata e SRI
(xlsx 0.20.3, Chart.js 4.4.1, pdf.js 6.5.438 + worker); `scripts/check.js`
falha se alguma perder versão/SRI ou passar a `latest`.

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
npm test       # suite completa, offline, fixtures sintéticas, Redis falso
npm run check  # comando único reproduzível: check offline + suite
```

Os testes não usam rede, segredos nem dados reais: parsers/cálculos com
fixtures sintéticas e APIs com Redis falso. Cobrem as regressões da
auditoria A1–A12 (`test/n146*.test.js` … `test/n155.test.js`, mais
`test/n156.test.js` para esta reprodutibilidade). Cada teste novo deve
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

1. Na Vercel, *Deployments* → deployment anterior conhecido-bom → *Promote*
   (ou reverter o commit no GitHub e deixar a Vercel publicar).
2. Os dados em Redis mantêm-se; se a versão nova tiver escrito dados
   errados, restaurar a partir do backup JSON anterior (secção Restore) —
   registos diferentes dão 409 e nada é sobrescrito em silêncio.
3. Confirmar login, indicadores Fox/DB no topo e um mês conhecido antes
   de dar o rollback por concluído. Não apagar variáveis de ambiente:
   sem `DASH_SESSION_SECRET` o login fica indisponível (fail-closed).

## Decisões pendentes (Frederico)

CI, cobertura mínima e modularizar `index.html` continuam por decidir;
até lá o comando único reproduzível é `npm run check` e o monólito fica
como está. Local/encriptação do backup e retenção/purga também pendentes.
