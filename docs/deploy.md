# Deploy

O site é estático. Publicar é copiar arquivos para dentro do `public_html` —
automaticamente pelo GitHub Actions, ou à mão pelo File Manager quando for
preciso.

## O layout do servidor

```
/                             ← raiz da conta (u323617778)
├── public_html/              ← o site vive AQUI dentro
├── bocchi-smtp.php           ← credenciais do formulário de contato
├── bocchi-oauth.php          ← credenciais do painel do blog  (você cria)
├── bocchi-turnstile.php      ← chave secreta do formulário (modo 0600)
├── .bocchi-state/           ← tokens e limites do formulário (modo 0700)
└── DO_NOT_UPLOAD_HERE
```

Os três `bocchi-*.php` ficam **fora** do `public_html` de propósito: nenhuma URL
os alcança, mesmo que um dia o PHP pare de executar e o servidor passe a
entregar `.php` como texto. É por isso que eles não entram no pacote de deploy —
e por isso o `bocchi-oauth.php` e o `bocchi-turnstile.php` vão ao lado do `bocchi-smtp.php` que já está lá,
não dentro do site.

---

## Publicar automaticamente (padrão)

Todo push na `main` — inclusive o que o painel do blog faz quando você salva um
post — dispara o workflow *Blog*: ele regenera o HTML, empacota, e o job
`publicar` envia o pacote por **FTPS** para o `public_html`. Não há passo
manual: o post fica no ar em um ou dois minutos.

### Configurar (uma vez)

**1. Crie uma conta de FTP dedicada** no hPanel (*Arquivos → Contas FTP*),
apontada para `public_html` e **só** para ela.

> Não use a conta de FTP principal. Ela alcança a raiz da conta, onde moram o
> `bocchi-smtp.php`, o `bocchi-oauth.php`, o `bocchi-turnstile.php` e o `.bocchi-state`. Uma conta
> limitada ao `public_html` faz com que o pior caso de um vazamento da
> credencial seja o conteúdo público do site — que já é público — em vez das
> credenciais de e-mail e do painel.

**2. Cadastre os secrets** em *Settings → Secrets and variables → Actions →
Secrets*:

| Secret | Valor |
| --- | --- |
| `FTP_HOST` | ver "Qual host usar" abaixo — a escolha tem consequência |
| `FTP_USER` | o usuário da conta dedicada (ex.: `u323617778.github`) |
| `FTP_PASSWORD` | a senha dessa conta |
| `ORIGIN_GATE_SECRET` | 64 caracteres hexadecimais minúsculos; mesmo valor da regra de cabeçalho da Cloudflare |

Sem as três credenciais de FTP, o job avisa e sai. Com FTP configurado, a
ausência de `ORIGIN_GATE_SECRET` interrompe a publicação antes do upload.

Na Cloudflare, crie uma **Request Header Transform Rule** para os hosts
`bocchi.company` e `www.bocchi.company`: **Set static** do cabeçalho
`X-Bocchi-Origin` com o mesmo valor de `ORIGIN_GATE_SECRET`. A Cloudflare
sobrescreve esse cabeçalho nas requisições encaminhadas. O job insere a
comparação no `.htaccess` somente no runner, depois de conferir o destino FTPS;
o valor não entra no Git nem no `deploy.zip` armazenado como artefato.

#### Qual host usar

O hPanel sugere `ftp.<seu-domínio>`, e é justamente o que **não** convém aqui.
O DNS do domínio é servido pela Cloudflare, então esse nome só resolveria se
você criasse o registro lá — e criar significa publicar um `A` apontando para o
IP de origem, sem proxy (FTP não passa por proxy HTTP). Isso entrega o IP real
do servidor: qualquer um passa a alcançar a origem direto, contornando a
Cloudflare para o site inteiro. Um subdomínio de FTP é a forma clássica de
vazar a origem sem perceber.

Em ordem de preferência:

1. **O hostname do servidor da Hostinger** (algo como `srvNNNN.hstgr.io`, no
   hPanel em *Plano de hospedagem*). É o único que costuma casar com o
   certificado do FTP, então dá para manter a verificação ligada, e não liga o
   seu domínio a IP nenhum publicamente.
2. **O IP direto** (`ftp://IP_DA_ORIGEM` no painel → use só `IP_DA_ORIGEM`).
   Guarde o valor apenas no secret; não o coloque no repositório. Em compensação **nenhum
   certificado casa com um IP**: o deploy vai falhar na verificação, e aí é
   preciso criar a variável `FTP_VERIFY_CERT=false` — uma decisão consciente,
   que mantém o canal cifrado mas abre mão de saber com quem se está falando.
3. **`ftp.<domínio>` na Cloudflare** — não faça, pelo motivo acima.

**3. Opcional**, em *Variables* (não são secrets, são só configuração):

| Variável | Padrão | Para quê |
| --- | --- | --- |
| `FTP_REMOTE_DIR` | `/` | onde publicar, se a conta não for presa ao `public_html` |
| `FTP_VERIFY_CERT` | `true` | `false` só se o `FTP_HOST` for um IP |
| `FTP_DELETE_STALE` | `true` | `false` preserva no servidor arquivos fora do repositório; use só quando houver um motivo documentado |

O padrão de `FTP_REMOTE_DIR` é `/` porque a conta dedicada é **presa** ao
diretório configurado: ao logar, ela já está dentro do `public_html` e o
enxerga como raiz. Se a conta que você usar não for presa, o job aborta
explicando, e aí basta pôr o caminho completo
(`/home/uXXXXXXX/domains/bocchi.company/public_html`) nessa variável.

`FTP_DELETE_STALE` vem ligado: arquivos retirados do repositório, como posts
despublicados, também saem do servidor. Só defina `false` se houver arquivos
que precisam permanecer no `public_html` fora deste repositório.

### O que o job garante

- **FTPS obrigatório** (`ftp:ssl-force`), com o canal de dados também cifrado
  (`ssl-protect-data`) — sem isso só o login sobe protegido e o conteúdo dos
  arquivos vai em claro — e certificado verificado.
- **Nunca roda em pull request**, e nunca fora da `main`. Um PR de fork não
  recebe secrets e não alcança o servidor.
- **Não cancela no meio.** O job tem grupo de concorrência próprio com
  `cancel-in-progress: false`: dois pushes seguidos enfileiram, em vez de
  abortar um upload pela metade.
- **Recusa destino suspeito, por conteúdo e não por nome.** Antes de enviar, o
  job lista o diretório de destino: se achar `bocchi-smtp.php`,
  `bocchi-oauth.php`, `bocchi-turnstile.php`, `.bocchi-state`, `domains` ou `public_html` ali dentro,
  ele está na raiz da conta e aborta; se não achar `index.html`, não é a raiz do
  site e também aborta. Conferir pelo nome do caminho não funcionaria: a conta
  presa enxerga o `public_html` como `/`, e um `/` de conta não presa é
  exatamente o lugar perigoso — mesmo nome, significados opostos.
- **Confere o pacote antes de subir** (tem `.htaccess`, tem `index.html`, não
  tem `bocchi-*.php` nem `.env`/`.key`/`.pem`).
- **Confere os arquivos enviados por FTPS** contra o pacote já com a guarda
  injetada. A checagem pública também testa as rotas; quando o Bot Fight Mode
  desafia o runner, ela registra a limitação sem confundir o desafio com uma
  falha da origem. Verifique a disponibilidade pública de outro acesso.

### Se o deploy automático falhar

O `deploy.zip` continua sendo publicado como artefato, mas **não contém a
guarda de origem**. Tente primeiro `workflow_dispatch` no GitHub Actions. Se
for necessário publicar manualmente, injete a guarda no `.htaccess` antes do
upload, seguindo o passo abaixo.

---

## Publicar à mão (alternativa)

### 1. Pegue o `deploy.zip`

**Pelo GitHub** (não precisa de nada instalado):
*Actions* → o run mais recente do workflow **Blog** → seção *Artifacts* →
baixar **deploy**.

**Ou localmente**, se tiver Node:

```bash
npm install
npm run build:blog
npm run package        # gera dist/ e deploy.zip
```

### 2. Suba e extraia

Com o repositório local e o valor de `ORIGIN_GATE_SECRET` em mãos, prepare um
zip protegido. O valor é lido sem eco e não aparece na linha de comando:

```bash
read -rs ORIGIN_GATE_SECRET
export ORIGIN_GATE_SECRET
unzip -q deploy.zip -d site
node tools/inject-origin-gate.mjs site/.htaccess
(cd site && zip -qr ../deploy-protected.zip .)
unset ORIGIN_GATE_SECRET
```

No File Manager, envie `deploy-protected.zip` para uma pasta **privada, fora de
`public_html`** (por exemplo, uma pasta de preparo ao lado dela). Extraia ali,
depois mova o conteúdo extraído, inclusive `.htaccess`, para `public_html`.
Confira que `.htaccess` está presente no destino e apague o ZIP e a pasta de
preparo. **Não envie o ZIP protegido para `public_html`:** ele contém o segredo
da guarda de origem e ficaria acessível por URL durante o upload e a extração.
Se o File Manager só permitir acesso a `public_html`, use o deploy automático
por FTPS acima, em vez de publicar o arquivo ZIP.

> **Confira os arquivos que começam com ponto.** O `.htaccess` faz as URLs
> limpas, os headers de segurança e o bloqueio dos arquivos de backend
> funcionarem. Sem ele o site sobe parecendo normal e sem essas proteções.
> O empacotador aborta se ele não entrar no ZIP; confira também após mover.

### 3. Confira

| Endereço | Esperado |
| --- | --- |
| `bocchi.company/sobre` | 200, sem `.html` na URL |
| `bocchi.company/sobre.html` | 301 para `/sobre` |
| `bocchi.company/blog/` | listagem do blog |
| `bocchi.company/smtp.php` | 403 |
| `bocchi.company/antispam.php` | 403 |
| `bocchi.company/turnstile.php` | 403 |
| `bocchi.company/token.php` | JSON com `"ok":true` |
| `bocchi.company/naoexiste` | página 404 do site |

Se `/sobre` der 404 mas `/sobre.html` funcionar, o `.htaccess` não subiu ou o
`mod_rewrite` está desligado.

---

## Anti-spam do formulário de contato

Cinco barreiras, do mais barato para o mais caro (código e motivos em
`antispam.php`):

| Barreira | O que corta |
| --- | --- |
| Honeypot (`website`) | Robô que preenche todo campo que encontra |
| Mesma origem | POST disparado de fora do site |
| **Token de envio** | POST direto no `send.php`, sem abrir a página — é assim que chega quase todo spam de formulário |
| **Turnstile** | Automação distribuída que obtém tokens e tenta esgotar o formulário |
| Pontuação do conteúdo | O que sobrou: texto ilegível, link plantado, alfabeto que o site não atende, e-mail sem MX |

Mais o rate limit por cliente: 5 tentativas/hora por IP (IPv6 por /64).
O antigo teto compartilhado de 60/hora foi removido porque um grupo de IPs
podia esgotá-lo e impedir contatos legítimos. O Turnstile valida cada envio
no servidor, inclusive quando o POST chega direto ao IP de origem.

O token é emitido pelo `token.php`, que o JavaScript da página busca no
carregamento — por isso `token.php` e `antispam.php` **precisam** subir junto
com o `send.php`. O empacotador aborta se algum faltar.

O widget Turnstile **Contato Bocchi Company**, modo gerenciado e hostname
`bocchi.company`, está na conta Cloudflare. A chave do site é pública e está nas
duas páginas de contato. Copie `bocchi-turnstile.example.php` para
`bocchi-turnstile.php` **um nível acima** do `public_html`, substitua o valor
`secret` pela chave secreta do widget no painel e aplique modo `0600`. Não
publique esse arquivo nem coloque a chave em GitHub Actions. O `send.php`
responde 503 sem essa configuração, por segurança.

**Efeito colateral aceito:** sem JavaScript o formulário deixa de enviar. As
duas páginas de contato avisam disso em `<noscript>` e oferecem o e-mail direto.

**Calibrar.** Mensagem que passa mas pontua leva no rodapé do e-mail uma linha
`Anti-spam: score N de 4`. Se aparecer um cliente de verdade com score alto,
suba o `$SPAM_LIMIT` no `send.php`; se passar spam, desça. O que foi descartado
vai para o log de erro do PHP (`[contato] descartado (score N: motivos)`), com o
motivo — dá para conferir sem adivinhar.

---

## Publicar só um post novo

Um post não muda o site inteiro. Depois que o Actions rodar, só quatro caminhos
mudam:

```
blog/          en/blog/          feed.xml          sitemap.xml
```

Dá para subir só esses em vez do pacote completo. Se tiver imagem nova no post,
some também `assets/img/blog/`.

---

## O que NÃO vai para o servidor

O `npm run package` monta o pacote por allowlist — o que não estiver
explicitamente listado fica de fora. Hoje isso exclui:

| Fora | Por quê |
| --- | --- |
| `content/` | Markdown fonte dos posts; o servidor entrega o HTML já gerado |
| `tools/` | O gerador roda no CI, não no servidor |
| `node_modules/` | Dependências de build; nada disso é servido |
| `docs/` | Documentação do repositório |
| `package*.json`, `.github/` | Build e CI |
| `bocchi-*.example.php` | Modelos de credencial; os reais ficam acima do `public_html` |

Além do allowlist há uma segunda barreira: qualquer caminho que case com
`bocchi-smtp*.php`, `bocchi-oauth*.php`, `bocchi-turnstile*.php`, `.env`, `.key`/`.pem` ou `smtp-diag*`
**aborta o empacotamento**, venha de onde vier. Se um dia um arquivo de
credencial for parar dentro de `assets/` por engano, o `npm run package` falha
em vez de publicá-lo.

---

## Configurar o painel do blog (uma vez)

Sem isso o blog funciona, mas `/admin/` responde *"painel não configurado no
servidor"*.

1. GitHub → *Settings* → *Developer settings* → *OAuth Apps* → *New OAuth App*

   | Campo | Valor |
   | --- | --- |
   | Application name | Bocchi Company — Painel |
   | Homepage URL | `https://bocchi.company` |
   | Authorization callback URL | `https://bocchi.company/admin/auth.php` |

2. Gere um *client secret*.

3. Copie `bocchi-oauth.example.php` para `bocchi-oauth.php`, preencha, e suba
   para a **raiz da conta** — ao lado do `bocchi-smtp.php`, **não** dentro do
   `public_html`.

4. Abra `bocchi.company/admin/` e faça login com o GitHub.

Detalhes das decisões de segurança do painel: [`blog.md`](blog.md).

---

## Se algo der errado

| Sintoma | Causa provável |
| --- | --- |
| `/sobre` dá 404, `/sobre.html` funciona | `.htaccess` não subiu, ou `mod_rewrite` desligado |
| Página sem CSS, layout quebrado | `assets/` incompleto — extraia o zip de novo |
| `/admin/auth.php` mostra código PHP | PHP não está executando em subdiretório: é configuração da hospedagem |
| `/admin/` diz "painel não configurado" | Falta o `bocchi-oauth.php` na raiz da conta |
| `/admin/` diz "autenticação cancelada" após o popup | O `admin/.htaccess` não subiu. Sem ele o `/admin/` herda o `Cross-Origin-Opener-Policy: same-origin` do site, que corta o `window.opener` do popup e o token nunca volta |
| `/admin/` diz "esta conta do GitHub não tem acesso" | Seu usuário não está em `allowed_logins` no `bocchi-oauth.php` |
| Tela do GitHub diz "redirect_uri mismatch" | O callback do OAuth App não é exatamente `https://bocchi.company/admin/auth.php` |
| Site parece desatualizado após o upload | Cache do navegador. O `.htaccess` manda `no-cache` no HTML, mas quem tem a versão antiga em cache pode precisar de um reload forçado uma vez |
| Formulário de contato não envia | `bocchi-smtp.php` fora do lugar ou app password revogada |
| Formulário diz "não foi possível validar o envio" | `token.php` ou `antispam.php` não subiram, ou o JavaScript da página está bloqueado |
