# Versões

## v1.9
- Faturas sem PDF: cole linhas da sua folha (emitida, início, fim, dias, valor, kWh) e guardam-se como «manual» (só total e kWh; o total reparte-se por igual por dia nos meses). Aceita os dois modos de contar os dias e avisa se as datas ou os números não batem.
- Ao lado de «Faturas importadas» aparece o que falta: períodos sem fatura entre a primeira e a última, com os meses e o n.º aproximado de faturas.
- A simulação da Poupança e a Potência ignoram as faturas manuais (precisam do detalhe de energia, taxas e IVA).

## v1.8
- Painel: cada cartão tem agora uma legenda de uma linha (Produção solar, Consumo total da casa, Autoconsumo, Autossuficiência, Pico de consumo) e o contador de comprado/injetado explica o que mede.
- Deteção de «sem medidor» na Fox (a Fox devolve zeros para consumo, rede e injeção): a conferência E-Redes vs Fox explica em vez de mostrar diferenças falsas; os cartões «agora» mostram «sem medidor»; a curva do dia só desenha a produção; a Poupança não usa a injeção da Fox quando vem a zeros.

## v1.7
- Solar: três cartões «agora» em cores diferentes (produção, consumo da casa, rede a comprar/injetar) e diagrama de fluxo animado painéis, casa e rede, com a lógica de repartição e uma frase explicativa.
- Atualização automática de 5 em 5 minutos com o separador Solar aberto; mostra a hora e a idade da leitura.
- Respeita «reduzir movimento» (setas sem animação).

## v1.6
- Novo desenho «Sinal» (amarelo e preto, numerais grandes, réguas grossas); separadores numa barra fixa em baixo; novos ícones.
- Corrigido: o envio do Excel da E-Redes dava «Pipeline is empty» quando todos os dias já estavam guardados.
- O envio do Excel continua nos grupos seguintes se um grupo falhar, e o erro aparece no resumo.

## v1.5
- Novo desenho («Medidor»): verde-garrafa e cobre, tipo Barlow, separadores em pastilhas e os totais comprado/injetado em tambores de contador (o último, a vermelho, é a décima de kWh).
- Corrigido: leitura das faturas de venda do excedente (EZU) com preços de 2 casas decimais («0,03 €»), como a de 2024; cada linha é confirmada por kWh × preço.
- Novo separador «Potência»: pico do período, % da potência usada, leituras acima de 80/90/100 % por potência, 10 maiores picos e estimativa de poupança ao baixar a potência.
- Poupança: o gráfico acumulado inclui a venda do excedente anterior ao primeiro mês; avisos em formato português.

## v1.4
- Novo separador «Faturas»: importar PDF (EDP), confirmar valores, tabela das faturas importadas e tabela do valor mensal (divisão por consumo diário ou a meio), só com meses completos e linha de total.
- Leitura testada em 6 faturas EDP (inclui fatura com várias linhas de consumo e desconto de 100% na potência).
- Novo separador «Solar» (só API da Fox): cartões «Agora», curva do dia, produção diária do mês e produção mensal do ano.
- Aplicação instalável (PWA): manifesto, ícones, service worker (abre sem rede; dados nunca em cache) e botão «Instalar» nas Definições.
- Poupança: importação das faturas de venda do excedente (EZU), somada ao ganho total e ao retorno do investimento.
- Novo separador «Poupança»: quadrado com o valor poupado, simulação das faturas sem painéis (só autoconsumo), gráfico mensal real vs sem painéis, tabela por fatura e retorno do investimento.
- Separadores «Painel», «Solar», «Poupança» e «Faturas»; Definições passou para a barra dos separadores.

## v1.3
- Indicadores no topo: API Fox OK/ERRO (com o motivo) e Base de dados OK/ERRO.
- Menu «⚙ Definições» com a palavra-passe (opção de lembrar neste dispositivo); abre sozinho se a palavra-passe for inválida.

## v1.2
- Corrigido: o ficheiro de vários meses (com a coluna «Contador») já é lido; as colunas são localizadas pelo nome do cabeçalho, por isso os dois formatos da E-Redes funcionam.
- Um dia estimado que passe a real (mesmo com valores iguais) é atualizado; um dia real nunca é substituído por estimado.

## v1.1
- Histórico guardado numa base de dados da Vercel (Upstash Redis).
- Upload de um ou vários ficheiros (vários meses) com validação e sem duplicados.
- Seletor de mês e vista do ano; versão no canto superior direito.
- Ficheiro INSTALAR.md.

## v1.0
- Primeira versão: carregar o Excel da E-Redes de cada vez, produção da Fox por API.
