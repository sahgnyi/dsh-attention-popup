import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const readJson = (relative) => JSON.parse(readFileSync(path.join(root, relative), 'utf8'))

test('manifest exposes Host, Client, locales, icon, and helper binary', () => {
  const pkg = readJson('package.json')
  assert.equal(pkg.name, 'dsh-attention-popup')
  assert.equal(pkg.version, '1.0.0')
  assert.equal(pkg.private, true)
  assert.equal(pkg.license, 'MIT')
  assert.equal(pkg.repository.url, 'git+https://github.com/sahgnyi/dsh-attention-popup.git')
  assert.equal(pkg.engines.dsh, '>=0.4.0-rc.2')
  assert.equal(pkg.type, 'module')
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(pkg.dsh.client.platform, 'web')
  assert.equal(pkg.dsh.client.immediately, true)
  assert.deepEqual(pkg.dsh.client.inject, [
    '@deepseek-ai/dsh-client-ui-session',
    '@deepseek-ai/dsh-client-ui-approval',
    '@deepseek-ai/dsh-client-ui-user-questions',
  ])
  assert.equal(pkg.exports['.'], './index.js')
  assert.equal(pkg.exports['./client'], './client.js')
  assert.equal(pkg.exports['./icon'], './icon.svg')
  assert.equal(pkg.exports['./locale/*.json'], './locale/*.json')
  for (const file of ['index.js', 'client.js', 'cordis.patch.yml', 'bin/attention-popup.exe', 'icon.svg', 'README.md', 'LICENSE', 'docs/DETAIL.md', 'docs/DETAIL.zh.md', 'docs/preview.svg']) {
    assert.equal(existsSync(path.join(root, file)), true, `${file} should exist`)
  }
  for (const removed of ['src/demo-driver.js', 'test/demo-driver.test.js']) {
    assert.equal(existsSync(path.join(root, removed)), false, `${removed} should be removed`)
  }
})

test('bundle patch inserts the expected Host row', () => {
  const patch = readFileSync(path.join(root, 'cordis.patch.yml'), 'utf8')
  assert.match(patch, /- insert:/)
  assert.match(patch, /id: attention-popup/)
  assert.match(patch, /name: 'dsh-attention-popup'/)
})

test('locales describe interactive handling, have plain metadata, and valid detail documents', () => {
  for (const locale of ['en', 'zh']) {
    const data = readJson(`locale/${locale}.json`)
    assert.equal(typeof data.meta.title, 'string')
    assert.equal(typeof data.meta.description, 'string')
    assert.ok(data.meta.title.length > 3)
    assert.ok(data.meta.description.length > 20)
    assert.match(data.meta.description, /(弹窗|popup)/i)
    assert.match(data.meta.description, /(批准|approve|answer|回答|处理)/i)
    assert.doesNotMatch(data.meta.title + data.meta.description, /<|https?:/i)
    const detailPath = path.join(root, data.meta.detail)
    assert.equal(existsSync(detailPath), true, `${data.meta.detail} should exist`)
    const detail = readFileSync(detailPath, 'utf8').trim()
    assert.equal(detail.split('\n').length, 1)
    assert.match(detail, /^!\[[^\]]+\]\(preview\.svg\)$/)
  }
})

test('icon and preview stay within documented size budgets and avoid active content', () => {
  const icon = readFileSync(path.join(root, 'icon.svg'), 'utf8')
  assert.ok(statSync(path.join(root, 'icon.svg')).size <= 256 * 1024)
  assert.match(icon, /viewBox="0 0 64 64"/)
  assert.doesNotMatch(icon, /<script|onload=|href=/i)
  const preview = readFileSync(path.join(root, 'docs', 'preview.svg'), 'utf8')
  assert.ok(Buffer.byteLength(preview) <= 1024 * 1024)
  assert.match(preview, /width="640" height="360" viewBox="0 0 640 360"/)
  assert.doesNotMatch(preview, /<script|<text|<foreignObject|onload=/i)
})

test('package files list covers the helper binary, Client half, and runtime modules', () => {
  const pkg = readJson('package.json')
  for (const entry of ['index.js', 'client.js', 'src', 'bin', 'native', 'tools', 'cordis.patch.yml', 'locale/*.json', 'docs', 'assets', 'screenshots.json', 'icon.svg', 'README.md', 'README.en.md', 'LICENSE']) {
    assert.ok(pkg.files.includes(entry), `${entry} should be in files`)
  }
})

test('README documents the interactive features and contains no demo feature', () => {
  const readme = readFileSync(path.join(root, 'README.md'), 'utf8')
  for (const phrase of ['在 DSH 中查看', '允许一次', '请求修改', '其他回答', '多选', '错误', 'MIT']) {
    assert.match(readme, new RegExp(phrase))
  }
  assert.doesNotMatch(readme, /attention-popup-demo|demo-driver|模拟演示|模拟请求|演示模式/i)
  const license = readFileSync(path.join(root, 'LICENSE'), 'utf8')
  assert.match(license, /^MIT License/)
  assert.match(license, /SHANG SHAOLONG \(sahgnyi\)/)
})

test('market storefront assets are raster images and screenshots.json points at them', () => {
  const iconPath = path.join(root, 'assets', 'icon.png')
  assert.equal(existsSync(iconPath), true, 'assets/icon.png should exist')
  const icon = readFileSync(iconPath)
  assert.deepEqual([...icon.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  assert.ok(icon.length <= 512 * 1024)

  const shots = JSON.parse(readFileSync(path.join(root, 'screenshots.json'), 'utf8'))
  assert.ok(Array.isArray(shots))
  assert.ok(shots.length >= 1 && shots.length <= 8)
  for (const relative of shots) {
    assert.equal(typeof relative, 'string')
    assert.equal(relative.startsWith('/'), false)
    assert.equal(relative.split('/').includes('..'), false)
    const file = path.join(root, relative)
    assert.equal(existsSync(file), true, `${relative} should exist`)
    assert.deepEqual([...readFileSync(file).subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  }
  const readme = readFileSync(path.join(root, 'README.md'), 'utf8')
  for (const relative of shots) assert.match(readme, new RegExp(relative.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  assert.match(readme, /github:sahgnyi\/dsh-attention-popup/)
  const english = readFileSync(path.join(root, 'README.en.md'), 'utf8')
  assert.match(english, /SHANG SHAOLONG \(sahgnyi\)/)
})
