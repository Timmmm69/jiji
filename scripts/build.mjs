import { readFileSync,writeFileSync,mkdirSync,lstatSync } from 'node:fs'
import { join,posix } from 'node:path'
import { fileURLToPath } from 'node:url'
import { zipSync,unzipSync } from 'fflate'
import { createShop } from '../server/core/index.mjs'
import { names } from '../server/core/config.mjs'
import { digest } from '../server/core/db.mjs'
import { publicStart } from './public-start.mjs'

const root=fileURLToPath(new URL('../',import.meta.url))
const files={}
const paths=new Set([
  'package.json','package-lock.json','Start-Shop.cmd','scripts/manage.mjs','server/index.mjs',
  'docs/OPERATIONS.md','docs/ADMIN.md','docs/IMPORT.md','docs/TELEGRAM.md','docs/fulfillment.md',
  ...names.flatMap(n=>['server/'+n+'/index.mjs','server/'+n+'/texts.mjs']),'server/desk/texts.mjs',
  'public/index.html','public/admin.html','public/mini/index.html','public/mini/bot.html',
  'public/store/fonts/inter-cyrillic-wght-normal.woff2','public/store/fonts/inter-latin-wght-normal.woff2',
  'public/store/fonts/OFL.txt','public/store/fonts/SOURCE.txt',
  'public/store/index.mjs','public/store/methods.mjs','public/desk/index.mjs','public/intake/index.mjs',
  'node_modules/fflate/package.json','node_modules/fflate/LICENSE','node_modules/fflate/esm/index.mjs',
  'node_modules/saxes/package.json','node_modules/saxes/README.md','node_modules/saxes/saxes.js',
  'node_modules/xmlchars/package.json','node_modules/xmlchars/LICENSE',
  'node_modules/xmlchars/xml/1.0/ed5.js','node_modules/xmlchars/xml/1.1/ed2.js','node_modules/xmlchars/xmlns/1.0/ed3.js'
])
function read(path) {
  let file=root
  for (const part of path.split('/')) {
    file=join(file,part)
    if (lstatSync(file).isSymbolicLink()) throw Error('Ссылка в сборке '+path)
  }
  const bytes=readFileSync(file)
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----|\b\d{7,16}:[a-zA-Z0-9_-]{34,}\b/.test(bytes.toString())) throw Error('Проверьте содержимое '+path)
  return bytes
}
// Follow only the local module graph. No recursive copy of the installation, data or environment.
for (const path of paths) {
  if (!/^(?:public|server|scripts|docs|node_modules)\//.test(path)&&!['package.json','package-lock.json','Start-Shop.cmd'].includes(path))
    throw Error('Недопустимый путь '+path)
  // Distributable archives start the original neutral demo only.
  const source=read(path==='Start-Shop.cmd'?'Start-Demo.cmd':path)
  const body=path==='public/shared/start.mjs'?Buffer.from(publicStart(source.toString())):source
  files[path]=body
  if (path.startsWith('node_modules/')) continue
  if (path==='package.json') {
    const pkg=JSON.parse(body)
    delete pkg.scripts.local
    delete pkg.scripts.test
    delete pkg.scripts.build
    delete pkg.scripts['build:cloud']
    delete pkg.scripts['test:cloud']
    files[path]=Buffer.from(JSON.stringify(pkg,null,2))
  }
  const pattern=path.endsWith('.mjs')?/\b(?:from\s+|import\s*(?:\(\s*)?)['"]([./][^'"]+\.mjs)['"]/g:
    path.endsWith('.html')?/(?:src|href)="(\/[^"]+)"/g:
    path.endsWith('.css')?/@import\s+(?:url\()?["']([^"']+)["']/g:null
  if (!pattern) continue
  for (const [,spec] of body.toString().matchAll(pattern)) {
    const target=spec.startsWith('/')?'public'+spec:posix.join(posix.dirname(path),spec)
    if (!/^(public|server)\/[\w/-]+\.(mjs|css|svg)$/.test(target)) throw Error('Неподдерживаемая зависимость '+target)
    paths.add(target)
  }
}
const shop=createShop({file:':memory:',mode:'demo'})
try {
  shop.seed()
  const owner={id:'owner',role:'owner',channel:'desk'}
  const preview=shop.invoke(owner,{action:'settings.preview',input:{config:shop.context(owner).config}})
  if (!preview.ok) throw Error('Реестр '+JSON.stringify(preview.error))
  const response=shop.invoke({id:'local',role:'buyer',channel:'web'},{action:'catalog.search'})
  if (!(response.data?.total>=48)||!shop.adapter.handle||!shop.adapter.pump) throw Error('Проверьте общую сборку')
} finally { shop.close() }
const archive=zipSync(files,{level:6,mtime:new Date(2026,0,1)})
const unpacked=unzipSync(archive)
for (const [path,data] of Object.entries(files)) {
  if (!data.equals(unpacked[path])) throw Error('Повреждён файл '+path)
}
const dist=join(root,'dist')
mkdirSync(dist,{recursive:true})
const output=join(dist,'Shop.zip')
const info=lstatSync(output,{throwIfNoEntry:false})
if (lstatSync(dist).isSymbolicLink()||info&&(!info.isFile()||info.nlink!==1)) throw Error('Проверьте папку dist')
writeFileSync(output,archive)
console.log('dist/Shop.zip · '+paths.size+' файлов · SHA-256 '+digest(archive))
