import { isDeepStrictEqual as equal } from 'node:util'
import { plain, validate, validateFulfillment } from './validate.mjs'
import { storedConfig } from './config.mjs'

// core_settings and core_versions are created by the core migration.
export const schema = ''

function read(c, revision) {
  const state = c.db.prepare('SELECT revision,draft FROM core_settings WHERE id=1').get()
  if (revision !== undefined && revision !== state.revision)
    c.fail('CONFLICT', { revision: state.revision, version: c.config.version })
  return { revision: state.revision, draft: state.draft === null ? null : storedConfig(JSON.parse(state.draft), c.registry) }
}

function locked(c, revision) {
  if (!Number.isSafeInteger(revision) || revision < 1)
    c.fail('VALIDATION', { field: 'revision', reason: 'required' })
  const state = read(c, revision)
  // Saving or restoring replaces the entire draft, including any owner's edits.
  if (state.draft && !equal(critical(state.draft), critical(c.config))) c.require('settings')
  return state
}

function snapshot(c, version) {
  if (!Number.isSafeInteger(version) || version < 1)
    c.fail('VALIDATION', { field: 'version', reason: 'invalid' })
  const row = c.db.prepare('SELECT config FROM core_versions WHERE version=?').get(version)
  if (!row) c.fail('NOT_FOUND')
  return storedConfig(JSON.parse(row.config), c.registry)
}

function update(c, revision, draft) {
  const result = c.db.prepare('UPDATE core_settings SET draft=?, revision=revision+1 WHERE id=1 AND revision=?')
    .run(draft === null ? null : JSON.stringify(draft), revision)
  if (!result.changes) c.fail('CONFLICT', { revision: read(c).revision })
  return revision + 1
}

function critical(config) {
  const { currency, locale, contact, hours, timezone, schedule, features, fulfillment, pages } = config
  return { currency, locale, contact, hours, timezone, schedule, features, fulfillment, pages: pages.filter(p => p.id !== 'help') }
}

function changes(before, after, path = '') {
  if (equal(before, after)) return []
  if (!before || !after || typeof before !== 'object' || typeof after !== 'object') return [path]
  if (Array.isArray(before)) {
    if (!['pages', 'categories'].includes(path) && !path.endsWith('.fields')) return [path]
    const ids = rows => rows.map(row => row.id)
    const byId = rows => Object.fromEntries(rows.map(row => [row.id, row]))
    return [...(equal(ids(before), ids(after)) ? [] : [path]), ...changes(byId(before), byId(after), path)]
  }
  const keys = new Set([...Object.keys(before), ...Object.keys(after)])
  return [...keys].flatMap(key => changes(before[key], after[key], path ? path + '.' + key : key))
}

function checked(c, input) {
  const result = validate(c, input)
  if (!equal(critical(result.config), critical(c.config))) c.require('settings')
  return result
}

function get(c) {
  const history = c.db.prepare('SELECT version,at,actorId,reason FROM core_versions ORDER BY version DESC').all()
  return { published: c.config, ...read(c), registry: c.registry, history }
}

function preview(c, p) {
  const { config, samples } = checked(c, p.config)
  return { config, samples, changes: changes(c.config, config) }
}

function save(c, p) {
  locked(c, p.revision)
  const { config: draft } = checked(c, p.config)
  const revision = update(c, p.revision, draft)
  c.audit('settings.save', String(c.config.version), { revision, version: c.config.version })
  return { draft, revision }
}

function publish(c, p, restore) {
  c.require('content')
  const { draft } = locked(c, p.revision)
  const reason = plain(c, p.reason, 'reason', 500)
  const source = restore ? { ...snapshot(c, p.version), version: c.config.version } : draft
  if (!source) c.fail('INVALID_STATE')
  // Recheck rights and catalog dependencies at commit time, also on restore.
  const { config } = checked(c, source)
  if (config.fulfillment) validateFulfillment(c,config,true)
  const version = c.config.version + 1
  const published = { ...config, version }
  c.db.prepare('INSERT INTO core_versions(version,at,actorId,reason,config) VALUES(?,?,?,?,?)')
    .run(version, new Date(c.now).toISOString(), c.actor.id, reason, JSON.stringify(published))
  const revision = update(c, p.revision, null)
  c.audit(restore ? 'settings.restore' : 'settings.publish', String(version), {
    revision, version, from: restore ? p.version : c.config.version, reason
  })
  return { published, revision }
}

export const actions = {
  'settings.get': { access: 'content', run: get },
  'settings.version': { access: 'content', run: (c, p) => ({ config: snapshot(c, p.version) }) },
  'settings.preview': { access: 'content', run: preview },
  'settings.save': { access: 'content', write: true, run: save },
  'settings.publish': { access: 'publish', write: true, run: (c, p) => publish(c, p, false) },
  'settings.restore': { access: 'publish', write: true, run: (c, p) => publish(c, p, true) }
}
