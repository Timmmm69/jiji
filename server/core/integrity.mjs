import { migrationSteps } from './db.mjs'

export function inspectStore(db,modules) {
  migrationSteps(db,modules,true)
  const installs=db.prepare('SELECT id,mode,policy FROM core_install LIMIT 2').all()
  const install=installs[0]
  if (installs.length!==1||!install.id||!['demo','closed','pilot','local'].includes(install.mode)||
      !Array.isArray(JSON.parse(install.policy)?.categories)) throw Error('Неверные параметры установки.')
  if (!db.prepare("SELECT 1 FROM core_users WHERE id='owner' AND login='owner' AND role='owner' AND active=1 AND length(hash)>0").get())
    throw Error('Нет действующего владельца установки.')
  const current=db.prepare('SELECT version,config FROM core_versions ORDER BY version DESC LIMIT 1').get()
  const settings=db.prepare('SELECT revision,draft FROM core_settings WHERE id=1').get()
  if (!current||!settings||current.version<1||settings.revision<current.version||
      JSON.parse(current.config)?.version!==current.version||
      (settings.draft!==null&&JSON.parse(settings.draft)?.version!==current.version))
    throw Error('Нарушена последовательность редакций магазина.')
  return {id:install.id,mode:install.mode,version:current.version}
}
