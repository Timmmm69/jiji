import { build } from 'esbuild'
import { readFileSync, writeFileSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { zipSync, unzipSync } from 'fflate'
import { digest } from '../server/core/db.mjs'
import { collect } from '../telegram/build.mjs'
import { files } from './build.mjs'

const root=fileURLToPath(new URL('../',import.meta.url))
const archive={}
function add(name,bytes) {
  if (!/^[\w./-]+$/.test(name) || name.includes('..') || archive[name]) throw Error(name)
  archive[name]=Buffer.from(bytes)
}
function read(path) {
  let file=root
  for (const part of path.split('/')) {
    file=join(file,part)
    if (lstatSync(file).isSymbolicLink()) throw Error(path)
  }
  return readFileSync(file)
}

for (const [path,body] of files) add('cloudflare/'+path,body)
for (const [path,body] of collect(undefined,{cloud:true})) {
  if (!read('dist/telegram-cloud/'+path).equals(Buffer.from(body))) throw Error('Пересоберите Telegram')
  add('telegram-cloud/'+path,body)
}
for (const name of ['owner-hash','transfer-cli']) {
  const {outputFiles}=await build({absWorkingDir:root,entryPoints:['cloud/'+name+'.mjs'],
    bundle:true,platform:'node',format:'esm',target:'node24',write:false,charset:'utf8',
    define:{SHOP_REQUEST_ONLY:'true'},minifySyntax:true,
    legalComments:'inline'})
  if (/api\.telegram\.org|SHOP_TG_TOKEN|goods\/demo\.mjs/.test(outputFiles[0].text)) throw Error(name)
  add('cloud/'+name+'.mjs',outputFiles[0].contents)
}
for (const name of ['CLOUD','CLOUD-TRANSFER','CLOUD-STORAGE','CLOUD-TELEGRAM','ADMIN','IMPORT','OPERATIONS','fulfillment']) {
  const path='docs/'+name+'.md'
  const doc=read(path).toString('utf8')
  add(path,name==='ADMIN' ? doc.replaceAll('[OPERATIONS.md](OPERATIONS.md)','[CLOUD.md](CLOUD.md)')
    .replaceAll('[TELEGRAM.md](TELEGRAM.md)','[CLOUD-TELEGRAM.md](CLOUD-TELEGRAM.md)') : doc)
}
add('README.md','# Shop 1.4.0\n\nНачните с [инструкции](docs/CLOUD.md). Перед включением доставки или самовывоза проверьте [настройки получения и ключ](docs/fulfillment.md). Для Cloudflare предназначена только папка `cloudflare`, для Telegram только `telegram-cloud`. Утилиты `cloud` работают на компьютере оператора. Не загружайте весь архив.\n')
for (const name of ['fflate','xmlchars']) add('licenses/'+name+'.txt',read('node_modules/'+name+'/LICENSE'))
add('licenses/saxes.txt',`saxes · ISC License
Copyright Louis-Dominique Dubeau and contributors

Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted, provided that the above copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
`)
const zip=zipSync(archive,{level:6,mtime:new Date(2026,0,1)})
const check=unzipSync(zip)
for (const [name,bytes] of Object.entries(archive)) {
  if (!bytes.equals(check[name])) throw Error(name)
}
const dest=join(root,'dist/Shop-Cloud.zip')
const existing=lstatSync(dest,{throwIfNoEntry:false})
if (existing && (!existing.isFile() || existing.nlink!==1)) throw Error('Проверьте выходной архив')
writeFileSync(dest,zip)
console.log('dist/Shop-Cloud.zip · '+Object.keys(archive).length+' файлов · SHA-256 '+digest(zip))
