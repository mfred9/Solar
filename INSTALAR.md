# Painel solar v1.3 — como instalar

Fox ESS (produção, automático) + E-Redes (rede, por upload de Excel), com histórico guardado numa base de dados da Vercel.

## Ficheiros
```
index.html      painel
eredes.js       leitura do Excel da E-Redes
version.js      número da versão (aparece no canto superior direito)
package.json    dependência da base de dados
lib/db.js       ligação à base de dados + palavra-passe
lib/fox.js      chamada à FoxESS Cloud
api/fox.js      vai buscar a produção à Fox
api/upload.js   grava os dias do Excel sem duplicar
api/data.js     devolve os dados guardados ao painel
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
| `DASH_PASSWORD` | palavra-passe à sua escolha (recomendado; protege dados e uploads) |

## 4. Base de dados
*Project → Storage → Create Database* → **Upstash (Redis)** → plano gratuito, região na Europa → ligar ao projeto.
A Vercel acrescenta sozinha as variáveis de ligação (`KV_REST_API_URL` e `KV_REST_API_TOKEN`, ou `UPSTASH_REDIS_REST_*`); o código aceita ambas.

## 5. Redeploy
*Deployments → ⋯ → Redeploy*, para as variáveis passarem a valer.

## 6. Primeiro uso
1. Abra o site, clique em **⚙ Definições**, escreva a palavra-passe e carregue em Guardar (opcionalmente «Lembrar neste dispositivo»). Se o painel responder «Palavra-passe inválida», as Definições abrem sozinhas.
2. Em «Adicionar Excel(s)», escolha o ficheiro (ou vários, ou um com vários meses).
3. Aparece um resumo, por exemplo: `300 dias novos · 0 já existiam · 0 atualizados · 0 mantidos · 1 rejeitado`.
4. Escolha em «Ver» um mês ou o ano completo.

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
