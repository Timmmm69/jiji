import { build } from 'esbuild'
import { readFileSync, mkdirSync, lstatSync, writeFileSync, readdirSync } from 'node:fs'
import { resolve, relative, join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { headers } from '../server/core/api.mjs'
import { publicStart } from '../scripts/public-start.mjs'
import './bundle-sign.mjs'

const root=fileURLToPath(new URL('../',import.meta.url))
const out=resolve(root,'dist/cloudflare')
export const files=new Map()
const assets={
  'store/fonts':'inter-cyrillic-wght-normal.woff2 inter-latin-wght-normal.woff2 OFL.txt SOURCE.txt',
  desk:'ui.mjs time.mjs style.css stock.mjs settings.mjs products.mjs products.css orders.mjs orders.css management.mjs index.mjs home.mjs home.css editor.mjs media.mjs insights.mjs dispatch.mjs fulfillment.mjs',
  intake:'style.css index.mjs channel.mjs channel.css',
  shared:'ui.mjs base.css start.mjs',
  store:'style.css normalize.mjs model.mjs item.mjs index.mjs components.mjs checkout.mjs checkout.css methods.mjs fulfillment.mjs engagement.mjs gallery.mjs filters.mjs interaction.mjs catalog.mjs art.mjs app.mjs account.mjs'
}
function regular(path) {
  for (const name of relative(root,path).split(/[\\/]/)) {
    if (!name || name==='..') throw Error('Недопустимый путь')
  }
  for (let file=path;relative(root,file);file=dirname(file)) {
    const info=lstatSync(file,{throwIfNoEntry:false})
    if (info && (info.isSymbolicLink() || (info.isFile() && info.nlink!==1))) throw Error('Ссылка в сборке')
  }
}
function add(from,to) {
  const file=join(root,from)
  regular(file)
  const source=readFileSync(file,from.endsWith('.woff2')?null:'utf8')
  files.set(to,from==='public/shared/start.mjs'?publicStart(source):source)
}
add('cloud/wrangler.jsonc','wrangler.jsonc')
for (const name of ['index.html','admin.html']) add('public/'+name,'assets/'+name)
for (const [dir,names] of Object.entries(assets)) for (const name of names.split(' ')) {
  add('public/'+dir+'/'+name,'assets/'+dir+'/'+name)
}
// The hosted desk inspects the workbook locally before its first upload.
const book=await build({absWorkingDir:root,entryPoints:['cloud/browser-book.mjs'],
  bundle:true,platform:'browser',format:'esm',write:false,target:'es2022',charset:'utf8'})
files.set('assets/intake/file.mjs',book.outputFiles[0].text)
files.set('assets/_headers','/*\n'+Object.entries(headers).map(([k,v])=>'  '+k+': '+v+'\n').join(''))
const {outputFiles}=await build({
  absWorkingDir:root,entryPoints:['cloud/worker.mjs'],bundle:true,platform:'browser',
  external:['node:*','cloudflare:workers'],format:'esm',write:false,charset:'utf8',
  define:{SHOP_REQUEST_ONLY:'true'},target:'es2022',banner:{js:"import { Buffer } from 'node:buffer';"},
  legalComments:'inline',minifySyntax:true
})
const script=outputFiles[0].text
if (/goods\/demo\.mjs|node:(?:sqlite|fs|http|worker_threads)|api\.telegram\.org|SHOP_TG_TOKEN|\.setAlarm\(|\.waitUntil\(|\bsetInterval\(|\bscheduled\s*\(/.test(script)) {
  throw Error('В Worker попал локальный или фоновый код')
}
const size=gzipSync(script).length
if (size>3*1024*1024) throw Error('Сборка больше 3 MiB')
files.set('worker.mjs',script)
regular(out)
mkdirSync(out,{recursive:true})
for (const file of readdirSync(out,{recursive:true,withFileTypes:true})) {
  const path=join(file.parentPath,file.name)
  if (file.isSymbolicLink() || (!file.isDirectory()&&!files.has(relative(out,path).replaceAll('\\','/'))))
    throw Error('В dist/cloudflare посторонний файл. Используйте чистый каталог.')
}
for (const [path,source] of files) {
  const file=join(out,path)
  regular(file)
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----|\b\d{7,16}:[a-zA-Z0-9_-]{34,}\b/.test(source)) throw Error('Проверьте '+path)
  mkdirSync(dirname(file),{recursive:true})
  writeFileSync(file,source)
}
console.log('dist/cloudflare · '+files.size+' файлов · Worker gzip '+size+' байт')
