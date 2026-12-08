#!/usr/bin/env node
/**
 * Empacota o que vai para dentro do public_html da Hostinger.
 *
 * O repositório contém coisas que NÃO são o site: o Markdown fonte dos posts,
 * o gerador, as dependências do npm, a documentação, o workflow do CI. Subir
 * tudo por File Manager desperdiça tempo e inode, e coloca no servidor
 * arquivos que não têm por que estar lá.
 *
 * A lista abaixo é um ALLOWLIST, não um denylist: qualquer coisa nova na raiz
 * do repositório fica de fora até ser incluída aqui de propósito. Assim, um
 * arquivo de credencial criado no futuro não vai junto por descuido.
 *
 * Uso:
 *   node tools/package-deploy.mjs          gera dist/ e deploy.zip
 *   node tools/package-deploy.mjs --no-zip só a pasta dist/
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const ZIP = path.join(ROOT, 'deploy.zip');
const NO_ZIP = process.argv.includes('--no-zip');

/** Diretórios que vão inteiros para o public_html. */
const DIRS = ['assets', 'en', 'blog', 'admin', '.well-known'];

/** Arquivos avulsos da raiz. Padrões glob simples só de sufixo/nome exato. */
const FILES = ['.htaccess', 'robots.txt', 'sitemap.xml', 'feed.xml', 'send.php', 'smtp.php', 'token.php', 'antispam.php', 'turnstile.php'];
const FILE_PATTERNS = [/^[a-z0-9-]+\.html$/i];   // index.html, sobre.html, 404.html…

/**
 * Nada que case com isto pode entrar no pacote, venha de onde vier.
 * É a última barreira: se um dia alguém adicionar assets/bocchi-oauth.php
 * por engano, o empacotamento falha em vez de publicar a credencial.
 */
const NUNCA = [
  /(^|\/)bocchi-(smtp|oauth|turnstile)[^/]*\.php$/i,   // credenciais reais e os modelos
  /(^|\/)\.git(\/|$)/,
  /(^|\/)node_modules(\/|$)/,
  /(^|\/)\.env/i,
  /\.(key|pem|p12|pfx)$/i,
  /(^|\/)smtp-diag/i,
  /\.(zip|tar|tgz|gz|7z)$/i,
];

const problemas = [];

function walk(dir, base = '') {
  const out = [];
  for (const entry of fs.readdirSync(path.join(dir, base), { withFileTypes: true })) {
    const rel = base ? `${base}/${entry.name}` : entry.name;
    if (entry.isSymbolicLink()) {
      problemas.push(`recusado: ${rel} é um link simbólico`);
      continue;
    }
    if (entry.isDirectory()) out.push(...walk(dir, rel));
    else out.push(rel);
  }
  return out;
}

function copiar(relOrigem, relDestino) {
  for (const re of NUNCA) {
    if (re.test(relOrigem)) {
      problemas.push(`recusado: ${relOrigem} casa com um padrão que nunca pode ser publicado`);
      return 0;
    }
  }
  const src = path.join(ROOT, relOrigem);
  // fs.copyFileSync segue links simbólicos. Recuse-os também para os arquivos
  // avulsos da raiz, que não passam por walk().
  if (fs.lstatSync(src).isSymbolicLink()) {
    problemas.push(`recusado: ${relOrigem} é um link simbólico`);
    return 0;
  }
  const dst = path.join(DIST, relDestino);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
  return 1;
}

// ------------------------------------------------------------------ montar

fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(DIST, { recursive: true });

let n = 0;

for (const nome of fs.readdirSync(ROOT)) {
  const full = path.join(ROOT, nome);
  if (fs.lstatSync(full).isDirectory()) continue;
  if (FILES.includes(nome) || FILE_PATTERNS.some((re) => re.test(nome))) {
    n += copiar(nome, nome);
  }
}

for (const dir of DIRS) {
  const full = path.join(ROOT, dir);
  if (!fs.existsSync(full)) { problemas.push(`faltando: o diretório ${dir}/ não existe`); continue; }
  for (const rel of walk(ROOT, dir)) n += copiar(rel, rel);
}

// ------------------------------------------------------------- conferências

// O .htaccess é o que faz as URLs limpas, os headers de segurança e o bloqueio
// dos arquivos de backend funcionarem. Sem ele o site sobe "funcionando" e
// silenciosamente sem nada disso — o pior tipo de falha.
// send.php agora depende de antispam.php e token.php: um pacote sem eles sobe
// com o formulário respondendo erro em todo envio.
for (const obrigatorio of ['.htaccess', 'index.html', 'admin/.htaccess',
                           'admin/vendor/sveltia-cms.js', 'admin/vendor/chunks/fs.js',
                           'admin/vendor/chunks/git.js', 'assets/css/style.css',
                           'send.php', 'antispam.php', 'token.php', 'turnstile.php', '.well-known/security.txt']) {
  if (!fs.existsSync(path.join(DIST, obrigatorio))) problemas.push(`faltando no pacote: ${obrigatorio}`);
}

if (!fs.existsSync(path.join(DIST, 'blog', 'index.html'))) {
  problemas.push('faltando no pacote: blog/index.html — rode "npm run build:blog" antes');
}

// RFC 9116: security.txt vencido é lido como inválido. O arquivo não avisa
// sozinho que caducou, então o empacotamento avisa — sem falhar, porque um
// deploy travado por causa de uma data é pior que um security.txt velho.
const sec = path.join(DIST, '.well-known', 'security.txt');
if (fs.existsSync(sec)) {
  const m = fs.readFileSync(sec, 'utf8').match(/^Expires:\s*(\S+)/mi);
  const quando = m && Date.parse(m[1]);
  const dias = quando ? Math.round((quando - Date.now()) / 86400000) : null;
  if (dias === null)      console.warn('AVISO: .well-known/security.txt sem campo Expires válido (RFC 9116).');
  else if (dias < 0)      console.warn(`AVISO: .well-known/security.txt venceu há ${-dias} dia(s) — renove o campo Expires.`);
  else if (dias < 30)     console.warn(`AVISO: .well-known/security.txt vence em ${dias} dia(s) — renove o campo Expires.`);
}

if (problemas.length) {
  console.error('\nEmpacotamento falhou:\n' + problemas.map((p) => '  - ' + p).join('\n') + '\n');
  process.exit(1);
}

// ---------------------------------------------------------------------- zip

let tamanho = 0;
for (const rel of walk(DIST)) tamanho += fs.statSync(path.join(DIST, rel)).size;

if (!NO_ZIP) {
  fs.rmSync(ZIP, { force: true });
  // -r recursivo, -q silencioso, -X sem metadados de sistema.
  // O "." como alvo garante que os dotfiles (.htaccess!) entrem no zip.
  execFileSync('zip', ['-rqX', ZIP, '.'], { cwd: DIST });
  const dentro = execFileSync('unzip', ['-Z1', ZIP], { encoding: 'utf8' }).trim().split('\n');
  if (!dentro.includes('.htaccess')) {
    console.error('\nO .htaccess não entrou no zip. Abortando — subir sem ele quebra as URLs limpas e os headers.\n');
    process.exit(1);
  }
  console.log(`deploy.zip: ${dentro.length} entradas, ${(fs.statSync(ZIP).size / 1024 / 1024).toFixed(1)} MB`);
}

console.log(`dist/: ${n} arquivo(s), ${(tamanho / 1024 / 1024).toFixed(1)} MB`);
console.log('\nO conteúdo de dist/ (ou do deploy.zip) vai DENTRO do public_html.');
console.log('Os bocchi-smtp.php, bocchi-oauth.php e bocchi-turnstile.php ficam UM NÍVEL ACIMA — não entram aqui, de propósito.');
