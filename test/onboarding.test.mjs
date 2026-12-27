import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import {
  ONBOARDING_KEY,
  markOnboardingSeen,
  shouldShowOnboarding,
} from '../app/public/onboarding.js'

function memoryStorage(initial = {}) {
  const values = new Map(Object.entries(initial))
  return {
    getItem(key) { return values.has(key) ? values.get(key) : null },
    setItem(key, value) { values.set(key, String(value)) },
    values,
  }
}

test('首次打开显示引导，完成后同一存储不再显示', () => {
  const storage = memoryStorage()
  assert.equal(shouldShowOnboarding(storage), true)
  markOnboardingSeen(storage)
  assert.equal(storage.values.get(ONBOARDING_KEY), 'done')
  assert.equal(shouldShowOnboarding(storage), false)
})

test('已有完成标记时不显示，存储异常时仍允许首次引导', () => {
  const existing = memoryStorage({ [ONBOARDING_KEY]: 'done' })
  assert.equal(shouldShowOnboarding(existing), false)

  const broken = {
    getItem() { throw new Error('blocked') },
    setItem() { throw new Error('blocked') },
  }
  assert.equal(shouldShowOnboarding(broken), true)
  assert.doesNotThrow(() => markOnboardingSeen(broken))
})

test('首次打开自动弹出，关闭后标记 seen；此后重新挂载不再显示', async () => {
  const storage = memoryStorage()
  // NativeApp initializes onboardingOpen from this exact expression.
  assert.equal(shouldShowOnboarding(storage), true)
  // closeOnboarding marks seen before unmount/remount.
  markOnboardingSeen(storage)
  assert.equal(shouldShowOnboarding(storage), false)
  // A fresh install with a blocked storage still attempts the intro; the
  // in-memory onboardingOpen state still works even though marking throws.
  assert.equal(shouldShowOnboarding({ getItem() { throw new Error('blocked') } }), true)
})

test('设置/更多菜单不再提供手动“新手引导”，自动触发与关闭标记已接线', async () => {
  const app = await readFile(new URL('../app/public/native-app.js', import.meta.url), 'utf8')
  assert.match(app, /const \[onboardingOpen, setOnboardingOpen\] = useState\(\(\) => shouldShowOnboarding\(storage\)\)/)
  assert.match(app, /const closeOnboarding = \(after\) => \{\s*markOnboardingSeen\(storage\)\s*setOnboardingOpen\(false\)/)
  assert.match(app, /onboardingOpen && booted/)
  assert.match(app, /onDone: \(\) => closeOnboarding\(\)/)
  assert.doesNotMatch(app, /\bopenOnboarding\b/)
  assert.doesNotMatch(app, /'新手引导'/)
  assert.doesNotMatch(app, /rtn-gear-menu-item[\s\S]{0,300}新手引导/)
  assert.doesNotMatch(app, /rtn-top-menu-item[\s\S]{0,300}新手引导/)
})
