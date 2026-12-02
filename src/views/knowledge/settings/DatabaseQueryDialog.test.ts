import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import test from 'node:test'
import { compileScript, parse } from '@vue/compiler-sfc'
import ts from 'typescript'
import { createRenderer, h, nextTick, ref } from 'vue'

const require = createRequire(import.meta.url)
const filename = fileURLToPath(new URL('./DatabaseQueryDialog.vue', import.meta.url))
const { descriptor } = parse(readFileSync(filename, 'utf8'), { filename })
const script = compileScript(descriptor, { id: 'database-query-test' }).content
  .replace('__expose();', '')
  .replace('return __returned__', '__expose(__returned__); return __returned__')
const compiled = ts.transpileModule(script, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText

function mountDialog(options: {
  query?: (...args: unknown[]) => Promise<unknown>
  generate?: (...args: unknown[]) => Promise<unknown>
} = {}) {
  const calls: unknown[][] = []
  const generations: unknown[][] = []
  const errors: string[] = []
  const exports: any = {}
  runInNewContext(compiled, {
    exports,
    require(name: string) {
      if (name === 'vue') return require('vue')
      if (name === 'vue-i18n') return { useI18n: () => ({ t: (key: string) => key }) }
      if (name === 'tdesign-vue-next') return { MessagePlugin: { error: (message: string) => errors.push(message) } }
      if (name === '@/api/datasource') return {
        async queryDatabaseSource(...args: unknown[]) {
          calls.push(args)
          if (options.query) return options.query(...args)
          return { data: { sql: 'SELECT id FROM ai.tickets LIMIT 100', rows: [[1]], truncated: false } }
        },
        async generateDatabaseSQL(...args: unknown[]) {
          generations.push(args)
          if (options.generate) return options.generate(...args)
          return { data: { sql: 'SELECT id FROM ai.tickets' } }
        },
      }
      throw new Error(`Unexpected dependency ${name}`)
    },
    Error,
  })
  exports.default.render = () => null
  const renderer = createRenderer<any, any>({
    createElement: () => ({}), createText: () => ({}), createComment: () => ({}),
    insert() {}, remove() {}, setElementText() {}, setText() {}, patchProp() {},
    parentNode: () => null, nextSibling: () => null,
  })
  const instance = ref<any>()
  const sourceId = ref('approved-source')
  const visible = ref(true)
  const app = renderer.createApp({ render: () => h(exports.default, { sourceId: sourceId.value, visible: visible.value, ref: instance }) })
  app.mount({})
  return { instance: instance.value, app, calls, generations, errors, sourceId, visible }
}

test('database console separates schema discovery and clears stale results on denied queries', async () => {
  let deny = false
  const { instance, app, calls, errors } = mountDialog({
    query: async () => {
      if (deny) throw new Error('query denied')
      return { data: { sql: 'SELECT id FROM ai.tickets LIMIT 100', rows: [[1]] } }
    },
  })
  try {
    instance.question = 'List tickets'
    instance.sql = 'SELECT id FROM ai.tickets'
    await instance.run(true)
    assert.deepEqual(calls[0], ['approved-source', '', 'List tickets'])
    await instance.run(false)
    assert.deepEqual(calls[1], ['approved-source', 'SELECT id FROM ai.tickets', 'List tickets'])
    assert.match(instance.output, /LIMIT 100/)
    deny = true
    await instance.run(false)
    assert.equal(instance.output, '')
    assert.equal(instance.busy, false)
    assert.deepEqual(errors, ['query denied'])
  } finally { app.unmount() }
})

test('Enter generates a draft without executing; confirmation submits the reviewed SQL', async () => {
  const { instance, app, calls, generations } = mountDialog()
  try {
    instance.question = 'List tickets'
    let prevented = false
    instance.onQuestionKeydown({ key: 'Enter', preventDefault() { prevented = true } })
    await new Promise(setImmediate)
    assert.equal(prevented, true)
    assert.deepEqual(generations, [['approved-source', 'List tickets']])
    assert.equal(instance.sql, 'SELECT id FROM ai.tickets')
    assert.equal(instance.output, '')
    assert.equal(calls.length, 0)
    instance.sql = 'SELECT id FROM ai.tickets LIMIT 5'
    await instance.run(false)
    assert.deepEqual(calls, [['approved-source', 'SELECT id FROM ai.tickets LIMIT 5', 'List tickets']])
  } finally { app.unmount() }
})

test('Shift+Enter and IME confirmation do not generate or execute SQL', async () => {
  const { instance, app, calls, generations } = mountDialog()
  try {
    instance.question = 'List tickets'
    for (const modifier of [{ shiftKey: true }, { isComposing: true }, { keyCode: 229 }]) {
      instance.onQuestionKeydown({
        key: 'Enter', ...modifier,
        preventDefault() { assert.fail('newline or composition must not be prevented') },
      })
    }
    await nextTick()
    assert.equal(generations.length, 0)
    assert.equal(calls.length, 0)
  } finally { app.unmount() }
})

test('generation failure removes old draft and results and cannot be executed', async () => {
  const { instance, app, calls, errors } = mountDialog({
    generate: async () => { throw new Error('model unavailable') },
  })
  try {
    instance.question = 'List tickets'
    instance.sql = 'SELECT id FROM ai.tickets'
    await instance.run(false)
    await instance.generateSQL()
    assert.equal(instance.sql, '')
    assert.equal(instance.output, '')
    assert.equal(instance.busy, false)
    assert.deepEqual(errors, ['model unavailable'])
    await instance.run(false)
    assert.equal(calls.length, 1)
  } finally { app.unmount() }
})

for (const change of ['question', 'source', 'close']) {
  test(`in-flight generation ignores stale responses after ${change} changes`, async () => {
    let resolve!: (value: unknown) => void
    const { instance, app, sourceId, visible, generations, calls } = mountDialog({
      generate: () => new Promise((done) => { resolve = done }),
    })
    try {
      instance.question = 'List tickets'
      const pending = instance.generateSQL()
      await instance.generateSQL()
      assert.equal(generations.length, 1)
      if (change === 'question') instance.question = 'Count tickets'
      if (change === 'source') sourceId.value = 'other-source'
      if (change === 'close') visible.value = false
      await nextTick()
      resolve({ data: { sql: 'SELECT id FROM ai.tickets' } })
      await pending
      assert.equal(instance.sql, '')
      assert.equal(instance.output, '')
      assert.equal(instance.busy, false)
      assert.equal(calls.length, 0)
    } finally { app.unmount() }
  })
}

test('question changes clear a draft and late query results are discarded', async () => {
  let resolve!: (value: unknown) => void
  const { instance, app } = mountDialog({
    query: () => new Promise((done) => { resolve = done }),
  })
  try {
    instance.question = 'List tickets'
    await instance.generateSQL()
    const pending = instance.run(false)
    instance.question = 'Count tickets'
    resolve({ data: { rows: [[1]] } })
    await pending
    assert.equal(instance.sql, '')
    assert.equal(instance.output, '')
  } finally { app.unmount() }
})
