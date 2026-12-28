import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createShop } from '../../server/core/index.mjs'

test('Обновление словаря не блокирует редактор, черновик и восстановление', t => {
  const shop = createShop({ file: ':memory:', mode: 'demo' })
  t.after(() => shop.close())
  const actor = { role: 'owner', channel: 'desk', id: 'owner' }
  const invoke = (action, input = {}) => shop.invoke(actor, { action, input, key: randomUUID() })
  const settings = () => invoke('settings.get').data
  const original = settings().published
  const retired = 'trade.status.new'
  original.texts.common[retired] = 'Прежняя надпись'
  original.texts.desk[retired] = 'Прежний вариант'
  original.texts.web['store.cart'] = 'Мой список'
  delete original.texts.common['store.catalog']
  const raw = JSON.stringify(original)
  shop.db.prepare('UPDATE core_versions SET config=? WHERE version=1').run(raw)
  shop.db.prepare('UPDATE core_settings SET draft=? WHERE id=1').run(raw)

  const { published, draft, revision } = settings()
  for (const config of [published, draft, invoke('settings.version', { version: 1 }).data.config]) {
    assert.ok(!Object.hasOwn(config.texts.common, retired))
    assert.ok(!Object.hasOwn(config.texts.desk, retired))
    assert.equal(config.texts.web['store.cart'], 'Мой список')
    assert.equal(config.texts.common['store.catalog'], 'Каталог')
  }
  assert.equal(invoke('settings.save', { config: original, revision }).error?.code, 'VALIDATION')
  const saved = invoke('settings.save', { config: draft, revision })
  assert.ok(saved.ok)
  const live = invoke('settings.publish', { revision: saved.data.revision, reason: 'После обновления' })
  assert.ok(live.ok)
  const restored = invoke('settings.restore', { version: 1, revision: live.data.revision, reason: 'Первая редакция' })
  assert.ok(restored.ok)
  assert.equal(restored.data.published.texts.web['store.cart'], 'Мой список')
  assert.equal(shop.db.prepare('SELECT config FROM core_versions WHERE version=1').get().config, raw)
})
