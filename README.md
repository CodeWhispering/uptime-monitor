![Pulso — monitor de disponibilidade](.github/banner.png)

# Pulso — monitor de disponibilidade

[![Testes](https://github.com/CodeWhispering/uptime-monitor/actions/workflows/testes.yml/badge.svg)](https://github.com/CodeWhispering/uptime-monitor/actions/workflows/testes.yml)

Monitora sites, APIs e portas e avisa quando algo cai. Para HTTP/HTTPS, confere o status esperado, uma palavra que deve (ou não) aparecer na página e o certificado TLS. Para TCP, testa banco de dados, SMTP ou SSH.

Um incidente só abre depois de falhas **confirmadas** e fecha sozinho quando o serviço volta. Os avisos saem por **webhook** (Discord, Slack ou JSON para n8n e Zapier), e o certificado é avisado antes de vencer. Uma **página de status pública** mostra 90 dias de disponibilidade para os seus clientes.

É feito em Node.js 22 e SQLite embutido (`node:sqlite`), **sem dependências de produção**.

![Pulso — painel com um serviço fora do ar](screenshots/desktop.png)

## Como funciona

| Regra | Detalhe |
|---|---|
| **Checagem de verdade** | `node:http`/`https` e `node:net` direto, para medir o tempo e ler o certificado. Segue redirecionamentos (até 5), com tempo limite por monitor. Erros vêm explicados: "conexão recusada (nada escutando nessa porta)", "endereço não encontrado (DNS)", "certificado TLS vencido", "sem resposta em 10 s" |
| **Sem alarme falso** | O incidente abre só depois de N falhas seguidas ("Alarmar após", padrão 2). Uma oscilação isolada não acorda ninguém de madrugada |
| **Duração honesta** | O incidente começa na **primeira** falha da sequência, não na confirmação, e termina na primeira checagem boa |
| **Disponibilidade pelo tempo** | 99,9% quer dizer tempo fora do ar sobre tempo monitorado, calculado pela duração dos incidentes, não pela proporção de checagens. Nunca arredonda para 100% se houve queda |
| **Certificado TLS** | Avisa quando faltar o número de dias configurado (padrão 14), **uma vez por certificado**: renovou, o aviso volta a valer para o novo |
| **Pausar** | Pausar fecha o incidente aberto e para as checagens, sem contar o tempo pausado como queda |
| **Avisos transparentes** | Cada envio para um webhook fica registrado (entregue ou o motivo da falha). Há um botão **Mandar teste** |
| **Página pública segura** | Mostra nome, situação e disponibilidade dos monitores marcados como públicos. **Não** mostra endereços nem erros técnicos |
| **Retenção** | Checagens com mais de `RETENTION_DAYS` (padrão 90) são apagadas; os incidentes ficam |

## Funcionalidades

- **Monitores**:
  - lista com estado (símbolo e texto, não só cor);
  - últimas 40 checagens em barras;
  - disponibilidade de 30 dias;
  - tempo médio de 24 h;
  - os que estão fora do ar aparecem primeiro;
  - atualiza sozinha a cada 20 s.
- **Detalhe**:
  - disponibilidade de 24 h, 7 e 30 dias;
  - tempo de resposta médio e o valor que 95% das respostas não passam;
  - certificado (dias restantes, vencimento, emissor);
  - **gráfico do tempo de resposta** (24 h, 7 ou 30 dias) com as falhas marcadas;
  - **90 barras diárias**;
  - incidentes e últimas checagens;
  - botões Checar agora, Pausar, Editar e Apagar.
- **Monitor HTTP**:
  - endereço;
  - status esperado (`200-299`, `200,301`);
  - GET ou HEAD;
  - palavra que deve ou não aparecer (por exemplo "Comprar", ou "manutenção" que não pode aparecer);
  - aviso do certificado.
- **Monitor TCP**: servidor e porta.
- **Opções de todos os monitores**: intervalo de 30 s a 1 h, tempo limite, "alarmar após" e se aparece na página pública.
- **Incidentes**: lista geral com duração e causa.
- **Configurações**: título e descrição da página de status, webhooks por evento (caiu, voltou, certificado), teste de envio e últimos envios.
- **Página de status** (`/status`):
  - situação geral;
  - cada serviço com 90 dias de barras;
  - incidentes dos últimos 30 dias;
  - atualiza sozinha a cada minuto.

### Avisos

Mensagens em português, por exemplo:

```
🔴 Loja virtual está FORA DO AR (https://minhaloja.com.br/)
Motivo: status 502 (esperado 200-399)
Desde 07/12/2026, 10:00:00
```

- **Discord** (`discord.com/api/webhooks/…`) e **Slack** (`hooks.slack.com`): recebem a mensagem pronta.
- **Qualquer outro endereço**: recebe um JSON com `event` (`down`, `up` ou `ssl`), `text`, `monitor`, `incident` e `cert`, para n8n, Zapier, Make ou um bot próprio.

## Como rodar

> **No Windows:** dois cliques em `iniciar.bat` instalam as dependências (só na primeira vez) e abrem o projeto com os dados de demonstração.

```bash
npm install
cp .env.example .env     # defina ADMIN_KEY se o painel ficar acessível pela rede
npm run build
npm start                # http://localhost:3022 · página de status em /status
```

Para desenvolver: `npm run dev` (API em :3022 e Vite em :5173).

### Demonstração

```bash
npm run build
npm run demo
```

O modo demonstração sobe **sites fictícios aqui mesmo**: servidores locais de uma loja, uma API, um painel, um banco (TCP) e um blog. Depois monta **30 dias de histórico fazendo checagens de verdade contra eles, com o relógio adiantado**. Os sites respondem conforme a hora simulada:

- a API fica mais lenta no almoço e trava por 1 h 12 min num dia;
- a loja cai duas vezes;
- o blog está fora do ar agora.

Um webhook local recebe os avisos de verdade. Em seguida o Pulso segue checando em tempo real. Usa um banco temporário e não mexe no seu `data/pulso.db`.

### Variáveis (`.env`)

| Variável | Padrão | Para quê |
|---|---|---|
| `PORT` / `HOST` | `3022` / `127.0.0.1` | Endereço do painel e da API |
| `DATABASE_FILE` | `data/pulso.db` | Banco SQLite |
| `ADMIN_KEY` | (vazio) | Chave do painel (`X-Api-Key`), mínimo de 16 caracteres; a página de status é sempre pública |
| `PUBLIC_URL` | (vazio) | Entra nos avisos com o link do monitor |
| `RETENTION_DAYS` | `90` | Dias de checagens guardadas |
| `CONCURRENCY` | `8` | Checagens ao mesmo tempo |
| `CORS_ORIGINS`, `RATE_LIMIT`, `TRUST_PROXY` | | Como nos outros projetos |

## API

O painel usa `X-Api-Key: <ADMIN_KEY>`.

| Método e rota | O que faz |
|---|---|
| `GET /api/public/status` | Página de status (pública, sem chave) |
| `GET /api/overview` | Totais por estado e incidentes abertos |
| `GET /api/monitors` · `POST /api/monitors` | Lista · cria (e já faz a primeira checagem) |
| `GET` · `PUT` · `DELETE /api/monitors/:id` | Detalhe · edita · apaga |
| `POST /api/monitors/:id/check` · `/pause` · `/resume` | Checar agora · pausar · retomar |
| `GET /api/monitors/:id/series?range=24h\|7d\|30d` | Tempo de resposta por faixa e falhas |
| `GET /api/monitors/:id/checks?failed=1` · `/daily` | Últimas checagens · 90 dias |
| `GET /api/incidents?monitor=` | Incidentes |
| `GET` · `PUT /api/settings` · `POST /api/settings/test-webhook` | Página de status, webhooks e teste |

Erros de validação voltam com status 422 e a mensagem de cada campo (`error.details`).

## Tecnologias

- **Node.js 22.13+**: `node:http`, `node:https` e `node:net` (checagens), `node:sqlite` (banco), `fetch` (avisos). Não há dependências de produção.
- Infraestrutura HTTP e cliente da API compartilhados pelos projetos desde o #30.
- **Painel e página de status**: Vite com duas páginas, sem framework. Gráficos em SVG. Fontes Manrope e Martian Mono (Fontsource).
- **Vitest** + **jsdom** nos testes.

## Estrutura

```
uptime-monitor/
├── server/
│   ├── checker.js     # HTTP(S) e TCP de verdade, certificado, mensagens de erro
│   ├── monitors.js    # Monitores, checagens, incidentes, disponibilidade, página pública (SQLite)
│   ├── scheduler.js   # Quem checar e quando (sem checar o mesmo monitor duas vezes ao mesmo tempo)
│   ├── alerts.js      # Mensagens e webhooks (Discord, Slack, JSON)
│   ├── app.js         # Rotas
│   └── index.js · http.js · db.js
├── src/               # Painel (main.js), página de status (status.js), style.css, lib/
├── index.html · status.html
├── scripts/demo.mjs   # Demonstração com sites fictícios locais
└── tests/
```

## Testes

```bash
npm test
```

27 testes:

- **Checagens contra servidores locais de verdade**:
  - sucesso;
  - status errado;
  - redirecionamento seguido e laço de redirecionamentos;
  - palavra que deve ou não aparecer;
  - **tempo limite**;
  - porta fechada;
  - DNS;
  - TCP;
  - certificado;
  - faixas de status.
- **Incidentes**:
  - **só depois de N falhas seguidas**;
  - começo na primeira falha;
  - sem aviso repetido;
  - fecha na volta;
  - disponibilidade pelo tempo;
  - **aviso do certificado uma vez por certificado**;
  - pausar fecha o incidente;
  - série e barras diárias;
  - **página pública sem endereço nem erro técnico**;
  - retenção.
- **Avisos**:
  - mensagem em português;
  - formato do Discord, do Slack e JSON;
  - cada webhook recebe só os eventos que assina;
  - falha de entrega registrada.
- **API**:
  - chave;
  - página pública;
  - criar (já checado), cair, voltar, editar, pausar e apagar;
  - erros por campo;
  - teste de webhook.
- **Painel (jsdom)** contra o servidor real com um site local que dá para derrubar:
  - chave errada;
  - formulário com erros;
  - criar e abrir o detalhe;
  - **o site cai e volta com "Checar agora"**;
  - editar e pausar;
  - incidentes;
  - página de status e webhook com teste de verdade;
  - página pública.
- **Infraestrutura HTTP** compartilhada.

## Capturas de tela

As capturas são do `npm run demo`: sites fictícios locais e histórico montado com checagens de verdade.

| Monitor (7 dias) | Página de status pública | Configurações e avisos | Formulário com erro | Celular |
|---|---|---|---|---|
| ![Detalhe da loja](screenshots/monitor.png) | ![Status público](screenshots/status.png) | ![Webhooks](screenshots/settings.png) | ![Validação](screenshots/form.png) | ![Lista no celular](screenshots/mobile.png) |

## Projetos relacionados

Três monitores que olham para coisas diferentes:

- [#18 Monitor de servidores](https://github.com/CodeWhispering/server-monitor): a máquina: CPU, memória, disco, rede e processos do servidor, ao vivo.
- **#45 Monitor de disponibilidade de sites (este):** o site visto de fora: disponibilidade, incidentes confirmados e página de status pública.
- [#95 Métricas de aplicações em tempo real](https://github.com/CodeWhispering/realtime-metrics-dashboard): a aplicação por dentro: métricas enviadas pelo código, percentis de tempo e alertas.

## Licença

MIT
