import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import test from 'node:test'
import { compileScript, parse } from '@vue/compiler-sfc'
import ts from 'typescript'
import { createRenderer, h, nextTick, reactive, ref } from 'vue'

const require = createRequire(import.meta.url)
const filename = fileURLToPath(new URL('./DataSourceEditorDialog.vue', import.meta.url))
const { descriptor } = parse(readFileSync(filename, 'utf8'), { filename })
const script = compileScript(descriptor, { id: 'datasource-editor-test' }).content
  .replace('__expose();', '')
  .replace('return __returned__', '__expose(__returned__); return __returned__')
const compiled = ts.transpileModule(script, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText

// Lets un-awaited API calls (e.g. loadResources fired by nextStep) settle.
const flush = async () => {
  await new Promise(resolve => setImmediate(resolve))
  await nextTick()
}

async function fixture({
  configured = true,
  create = false,
  type = 'gitlab',
  settings = { projects: [{ project_id: '123', paths: [] }] },
  resources = [],
  redmineProjectError = '',
  resourceError = '',
  dataSource = null,
}: {
  configured?: boolean
  create?: boolean
  type?: string
  settings?: Record<string, unknown>
  resources?: any[]
  redmineProjectError?: string
  resourceError?: string
  dataSource?: any
} = {}) {
  const calls: Array<{ method: string; args: any[] }> = []
  const warnings: string[] = []
  let storedToken = configured ? 'expired-token' : ''
  const api = {
    async validateCredentials(type: string, credentials: Record<string, string>) {
      calls.push({ method: 'validateCredentials', args: [type, { ...credentials }] })
      if (type === 'redmine') return
      if (['postgres_dictionary', 'mysql_dictionary', 'postgres_database', 'mysql_database'].includes(type)) return
      if (credentials.access_token !== 'rotated-token') throw new Error('gitlab API /user: status 401')
    },
    async validateConnection(id: string) {
      calls.push({ method: 'validateConnection', args: [id] })
      if (storedToken !== 'rotated-token') throw new Error('gitlab API /user: status 401')
    },
    async listRedmineProjects(request: Record<string, unknown>) {
      calls.push({ method: 'listRedmineProjects', args: [request] })
      if (redmineProjectError) throw new Error(redmineProjectError)
      return { data: [
        { identifier: 'shop', name: 'Shop' },
        { identifier: 'shop-api', name: 'Shop API', parent_id: 'shop' },
      ] }
    },
    async updateDataSource(id: string, data: any) {
      calls.push({ method: 'updateDataSource', args: [id, JSON.parse(JSON.stringify(data))] })
      // The main update endpoint deliberately preserves stored credentials.
    },
    async triggerSync(id: string) {
      calls.push({ method: 'triggerSync', args: [id] })
    },
    async putDataSourceCredentials(id: string, credentials: Record<string, string>) {
      calls.push({ method: 'putDataSourceCredentials', args: [id, { ...credentials }] })
      storedToken = credentials.access_token
    },
    async createDataSource(data: any) {
      calls.push({ method: 'createDataSource', args: [JSON.parse(JSON.stringify(data))] })
      return { data: { id: 'source-temp' } }
    },
    async previewDatabaseRows(id: string, ids: string[], settings: Record<string, unknown>) {
      calls.push({ method: 'previewDatabaseRows', args: [id, [...ids], JSON.parse(JSON.stringify(settings))] })
      return { data: { documents: [{ title: 'Ticket', markdown: '# Approved preview' }], truncated: false } }
    },
    // Lazy picker: the first call lists roots, later calls list one level.
    async listResources(id: string, parentId?: string) {
      calls.push({ method: 'listResources', args: [id, parentId] })
      if (resourceError) throw new Error(resourceError)
      return { data: resources.filter(r => (parentId ? r.parent_id === parentId : !r.parent_id)) }
    },
    async resolveResourceAncestors(id: string, ids: string[]) {
      calls.push({ method: 'resolveResourceAncestors', args: [id, ids] })
      return { data: { ancestors: [] } }
    },
  }
  const props = reactive({
    visible: false, kbId: 'kb-one',
    dataSource: create ? null : dataSource || {
      id: 'source-one', name: 'GitLab', type,
      credentials: { credentials: { configured } },
      config: { resource_ids: [], settings },
      sync_schedule: '0 0 */6 * * *', sync_mode: 'incremental',
      conflict_strategy: 'overwrite', sync_deletions: true,
    },
  })
  const exports: any = {}
  runInNewContext(compiled, {
    exports,
    require(name: string) {
      if (name === 'vue') return require('vue')
      if (name === 'vue-i18n') return { useI18n: () => ({ t: (key: string) => key }) }
      if (name === 'tdesign-vue-next') return { MessagePlugin: { warning(msg: string) { warnings.push(msg) }, success() {}, error() {} } }
      if (name === '@/api/datasource') return api
      return { default: {} }
    },
    URL, TextEncoder, console,
  })
  const component = exports.default
  component.render = () => null
  const renderer = createRenderer<any, any>({
    createElement: () => ({}), createText: () => ({}), createComment: () => ({}),
    insert() {}, remove() {}, setElementText() {}, setText() {}, patchProp() {},
    parentNode: () => null, nextSibling: () => null,
  })
  const instance = ref<any>()
  const app = renderer.createApp({ render: () => h(component, { ...props, ref: instance }) })
  app.mount({})
  props.visible = true
  await nextTick()
  const vm = instance.value
  async function replace(token = 'rotated-token') {
    vm.enterReplaceCredentials()
    vm.form.config.credentials = { base_url: 'https://gitlab.example.com', access_token: token }
    await nextTick()
  }
  return { vm, calls, warnings, replace, storedToken: () => storedToken, close: () => app.unmount() }
}

test('rotated GitLab credentials are tested without updating the saved data source', async () => {
  const f = await fixture()
  try {
    await f.replace()
    await f.vm.testConnection()
    assert.equal(f.vm.testResult, 'success')
    assert.deepEqual(f.calls, [{ method: 'validateCredentials', args: ['gitlab', {
      base_url: 'https://gitlab.example.com', access_token: 'rotated-token',
    }] }])
    assert.equal(f.storedToken(), 'expired-token')
  } finally { f.close() }
})

for (const type of ['postgres_database', 'mysql_database']) {
  test(`${type} requires row mappings and persists only selected approved tables`, async () => {
    const resourceId = `${type === 'postgres_database' ? 'pgrow' : 'mysqlrow'}:support.tickets`
    const f = await fixture({ create: true, resources: [{
      external_id: resourceId, name: 'support.tickets', metadata: { columns: ['id', 'title', 'updated_at'] },
    }] })
    try {
      f.vm.selectType(f.vm.connectorDefs.find((definition: any) => definition.type === type))
      f.vm.form.config.credentials = {
        host: '10.12.34.56', port: type === 'postgres_database' ? '5432' : '3306',
        database: 'support', username: 'dictionary_user', password: 'fixture-password',
      }
      await nextTick()
      await f.vm.nextStep()
      assert.equal(f.vm.step, 2)
      f.vm.selectedResourceIds = [resourceId]
      await f.vm.nextStep()
      assert.equal(f.vm.step, 2)
      assert.ok(f.warnings.includes('datasource.database.invalidMapping'))
      assert.deepEqual(Array.from(f.vm.mappingColumns(resourceId)), ['id', 'title', 'updated_at'])
      f.vm.rowMappings[0].primary_key = 'id'
      f.vm.rowMappings[0].updated_at = 'updated_at'
      f.vm.setFieldSelected(f.vm.rowMappings[0], 'title', true)
      f.vm.setFieldDescription(f.vm.rowMappings[0], 'title', 'Customer issue')
      await f.vm.previewMappedRows()
      assert.match(f.vm.previewOutput, /Approved preview/)
      const preview = f.calls.find(call => call.method === 'previewDatabaseRows')!
      assert.equal(preview.args[0], 'source-temp')
      assert.equal(preview.args[2].mappings[0].body_template, 'title (Customer issue): {{.title}}')
      assert.equal(f.calls.some(call => call.method === 'updateDataSource'), false)
      await f.vm.nextStep()
      assert.equal(f.vm.step, 3)
      await f.vm.handleSubmit()
      const saved = f.calls.find(call => call.method === 'updateDataSource')!.args[1]
      assert.deepEqual(saved.config.credentials, {})
      assert.equal(saved.sync_deletions, true)
      assert.equal(saved.config.settings.mappings[0].primary_key, 'id')
      assert.equal(saved.config.settings.mappings[0].body_template, 'title (Customer issue): {{.title}}')
      assert.deepEqual(saved.config.settings.mappings[0].selected_columns, ['title'])
      assert.deepEqual(saved.config.settings.mappings[0].column_descriptions, { title: 'Customer issue' })
      f.vm.selectedResourceIds = []
      f.vm.syncRowMappings()
      assert.equal(f.vm.rowMappings.length, 0)
    } finally { f.close() }
  })
}

test('database query-only creation saves business semantics without sync templates or sync execution', async () => {
  const id = 'pgrow:public.orders'
  const f = await fixture({ create: true, resources: [{ external_id: id, name: 'public.orders', metadata: { columns: ['id'] } }] })
  try {
    f.vm.selectType(f.vm.selectableConnectorDefs.find((def: any) => def.type === 'database'))
    f.vm.databaseSyncEnabled = false
    f.vm.form.config.credentials = { host: '10.12.34.56', port: '5432', database: 'app', username: 'reader', password: 'fixture' }
    await f.vm.nextStep()
    f.vm.toggleResource(id)
    const mapping = f.vm.queryMappings[0]
    mapping.description = 'Customer orders'
    mapping.column_descriptions.id = 'Business order number'
    f.vm.addFieldEnum(mapping, 'id')
    mapping.column_enums.id[0] = { value: '0', label: 'Pending' }
    await f.vm.nextStep()
    assert.equal(f.vm.step, 3)
    assert.equal(f.vm.drawerConfirmText, 'datasource.save')
    assert.equal(f.vm.stepTitles[2], 'datasource.database.confirmationTitle')
    await f.vm.handleSubmit()
    const saved = f.calls.find(call => call.method === 'updateDataSource')!.args[1]
    assert.equal(saved.sync_schedule, '')
    assert.equal(saved.config.settings.query_enabled, true)
    assert.equal(saved.config.settings.sync_enabled, false)
    assert.deepEqual(saved.config.settings.query_resource_ids, [id])
    assert.deepEqual(saved.config.settings.query_mappings, [{
      resource_id: id, description: 'Customer orders',
      column_descriptions: { id: 'Business order number' },
      column_enums: { id: [{ value: '0', label: 'Pending' }] },
    }])
    assert.equal(f.calls.some(call => call.method === 'triggerSync'), false)
    f.vm.selectedResourceIds = []
    f.vm.syncRowMappings()
    assert.equal(f.vm.queryMappings.length, 0)
  } finally { f.close() }
})

test('query-only semantics validate before saving and never mutate the original source', async () => {
  const id = 'pgrow:public.orders'
  const original = {
    resource_id: id, description: 'Orders', column_descriptions: { status: 'Order status' },
    column_enums: { status: [{ value: '0', label: 'Pending' }] },
  }
  const f = await fixture({ dataSource: {
    id: 'source-one', name: 'Orders', type: 'postgres_database', credentials: { credentials: { configured: true } },
    config: { resource_ids: [id], settings: { query_enabled: true, sync_enabled: false, query_mappings: [original] } },
  }, resources: [{ external_id: id, name: 'public.orders', metadata: { columns: ['status'] } }] })
  try {
    await f.vm.nextStep()
    const mapping = f.vm.queryMappings[0]
    mapping.description = '{{invalid}}'
    await f.vm.nextStep()
    assert.equal(f.vm.step, 2)
    assert.ok(f.warnings.includes('datasource.database.invalidDescription'))
    mapping.description = 'Current orders'
    mapping.column_descriptions.status = 'Current status'
    mapping.column_enums.status[0].label = ''
    await f.vm.nextStep()
    assert.equal(f.vm.step, 2)
    assert.ok(f.warnings.includes('datasource.database.invalidEnums'))
    mapping.column_enums.status[0].label = 'Changed'
    await f.vm.nextStep()
    assert.equal(f.vm.step, 3)
    assert.equal(original.description, 'Orders')
    assert.equal(original.column_descriptions.status, 'Order status')
    assert.equal(original.column_enums.status[0].label, 'Pending')
  } finally { f.close() }
})

test('database usage scopes can be chosen independently', async () => {
  const a = 'pgrow:public.orders'
  const b = 'pgrow:public.articles'
  const f = await fixture({ create: true, resources: [a, b].map(id => ({
    external_id: id, name: id, metadata: { columns: ['id', 'title'] },
  })) })
  try {
    f.vm.selectType(f.vm.selectableConnectorDefs.find((def: any) => def.type === 'database'))
    f.vm.form.config.credentials = { host: '10.12.34.56', port: '5432', database: 'app', username: 'reader', password: 'fixture' }
    await f.vm.nextStep()
    f.vm.toggleResource(a)
    f.vm.toggleResource(b)
    f.vm.databaseQueryTables = [a]
    f.vm.databaseSyncTables = [b]
    f.vm.syncRowMappings()
    f.vm.rowMappings[0].primary_key = 'id'
    f.vm.setFieldSelected(f.vm.rowMappings[0], 'title', true)
    await f.vm.nextStep()
    assert.equal(f.vm.step, 3)
    await f.vm.handleSubmit()
    const saved = f.calls.find(call => call.method === 'updateDataSource')!.args[1]
    assert.deepEqual(saved.config.settings.query_resource_ids, [a])
    assert.deepEqual(saved.config.settings.sync_resource_ids, [b])
    assert.deepEqual(saved.config.settings.mappings.map((m: any) => m.resource_id), [b])
    assert.equal(f.calls.some(call => call.method === 'triggerSync'), true)
  } finally { f.close() }
})

test('database field descriptions are validated and removed with deselected fields', async () => {
  const id = 'pgrow:public.orders'
  const f = await fixture({ create: true, resources: [{
    external_id: id, name: 'public.orders',
    metadata: { columns: ['id', 'title', 'password'], sensitive_columns: ['password'] },
  }] })
  try {
    f.vm.selectType(f.vm.selectableConnectorDefs.find((def: any) => def.type === 'database'))
    f.vm.form.config.credentials = { host: '10.12.34.56', port: '5432', database: 'app', username: 'reader', password: 'fixture' }
    await f.vm.nextStep()
    f.vm.toggleResource(id)
    const mapping = f.vm.rowMappings[0]
    mapping.primary_key = 'id'
    f.vm.setFieldSelected(mapping, 'title', true)
    assert.deepEqual(Array.from(f.vm.sensitiveColumns(id)), ['password'])
    f.vm.setFieldDescription(mapping, 'title', '{{password}}')
    await f.vm.nextStep()
    assert.equal(f.vm.step, 2)
    assert.ok(f.warnings.includes('datasource.database.invalidDescription'))
    f.vm.setFieldDescription(mapping, 'title', '字'.repeat(342))
    assert.equal(f.vm.validFieldDescriptions(), false)
    f.vm.setFieldDescription(mapping, 'title', 'Issue title')
    f.vm.setFieldSelected(mapping, 'title', false)
    assert.deepEqual(Object.keys(mapping.column_descriptions), [])
    assert.equal(mapping.body_template, '')
  } finally { f.close() }
})

test('database field enum entries are validated, persisted, and removed on deselection', async () => {
  const id = 'pgrow:public.orders'
  const f = await fixture({ create: true, resources: [{
    external_id: id, name: 'public.orders', metadata: { columns: ['id', 'status'] },
  }] })
  try {
    f.vm.selectType(f.vm.selectableConnectorDefs.find((def: any) => def.type === 'database'))
    f.vm.form.config.credentials = { host: '10.12.34.56', port: '5432', database: 'app', username: 'reader', password: 'fixture' }
    await f.vm.nextStep()
    f.vm.toggleResource(id)
    const mapping = f.vm.rowMappings[0]
    mapping.primary_key = 'id'
    f.vm.setFieldSelected(mapping, 'status', true)
    f.vm.addFieldEnum(mapping, 'status')
    await f.vm.nextStep()
    assert.equal(f.vm.step, 2)
    assert.ok(f.warnings.includes('datasource.database.invalidEnums'))
    mapping.column_enums.status[0] = { value: '0', label: 'Failed' }
    f.vm.addFieldEnum(mapping, 'status')
    mapping.column_enums.status[1] = { value: '0', label: 'Duplicate' }
    assert.equal(f.vm.validFieldEnums(), false)
    mapping.column_enums.status[1] = { value: '1', label: 'In progress' }
    await f.vm.previewMappedRows()
    const preview = f.calls.find(call => call.method === 'previewDatabaseRows')!
    assert.deepEqual(preview.args[2].mappings[0].column_enums.status, [{ value: '0', label: 'Failed' }, { value: '1', label: 'In progress' }])
    await f.vm.nextStep()
    assert.equal(f.vm.step, 3)
    await f.vm.handleSubmit()
    const saved = f.calls.find(call => call.method === 'updateDataSource')!.args[1].config.settings.mappings[0]
    assert.deepEqual(saved.column_enums.status, [{ value: '0', label: 'Failed' }, { value: '1', label: 'In progress' }])
    f.vm.setFieldSelected(mapping, 'status', false)
    assert.deepEqual(Object.keys(mapping.column_enums), [])
  } finally { f.close() }
})

test('editing enum values does not mutate the existing data source', async () => {
  const id = 'pgrow:public.orders'
  const settings = { mappings: [{
    resource_id: id, primary_key: 'id', title_template: '{{.id}}', body_template: '{{.status}}',
    metadata_columns: [], selected_columns: ['status'], column_enums: { status: [{ value: '0', label: 'Failed' }] },
  }] }
  const f = await fixture({ type: 'postgres_database', settings, dataSource: {
    id: 'existing', name: 'DB', type: 'postgres_database',
    credentials: { credentials: { configured: true } }, config: { resource_ids: [id], settings },
    sync_schedule: '0 0 */6 * * *', sync_mode: 'incremental', conflict_strategy: 'overwrite', sync_deletions: true,
  } })
  try {
    f.vm.rowMappings[0].column_enums.status[0].label = 'Changed'
    assert.equal(settings.mappings[0].column_enums.status[0].label, 'Failed')
  } finally { f.close() }
})

test('editing database mappings does not mutate the saved source before submit', async () => {
  const id = 'pgrow:public.orders'
  const settings = { mappings: [{
    resource_id: id, primary_key: 'id', title_template: '{{.id}}',
    body_template: '{{.title}}', metadata_columns: ['id'],
  }] }
  const f = await fixture({ type: 'postgres_database', settings, dataSource: {
    id: 'existing', name: 'DB', type: 'postgres_database',
    credentials: { credentials: { configured: true } },
    config: { resource_ids: [id], settings },
    sync_schedule: '0 0 */6 * * *', sync_mode: 'incremental',
    conflict_strategy: 'overwrite', sync_deletions: true,
  } })
  try {
    assert.equal(f.vm.rowMappings[0].selected_columns, undefined)
    f.vm.updateFieldMapping(f.vm.rowMappings[0])
    assert.equal(f.vm.rowMappings[0].body_template, '{{.title}}')
    f.vm.rowMappings[0].body_template = '{{.other}}'
    f.vm.rowMappings[0].metadata_columns.push('other')
    assert.equal(settings.mappings[0].body_template, '{{.title}}')
    assert.deepEqual(settings.mappings[0].metadata_columns, ['id'])
  } finally { f.close() }
})

test('switching a legacy template requires new fields and only changes the saved mapping on submit', async () => {
  const id = 'pgrow:public.orders'
  const settings = { mappings: [{
    resource_id: id, primary_key: 'id', title_template: 'Order {{.id}}',
    body_template: '# {{.title}}', metadata_columns: ['id'],
  }] }
  const f = await fixture({ type: 'postgres_database', settings, dataSource: {
    id: 'existing', name: 'DB', type: 'postgres_database',
    credentials: { credentials: { configured: true } },
    config: { resource_ids: [id], settings },
    sync_schedule: '0 0 */6 * * *', sync_mode: 'incremental',
    conflict_strategy: 'overwrite', sync_deletions: true,
  } })
  try {
    f.vm.step = 2
    const mapping = f.vm.rowMappings[0]
    f.vm.replaceLegacyMapping(mapping)
    assert.deepEqual(Array.from(mapping.selected_columns), [])
    assert.deepEqual(Array.from(mapping.metadata_columns), [])
    assert.equal(mapping.body_template, '')
    assert.equal(settings.mappings[0].body_template, '# {{.title}}')
    assert.deepEqual(settings.mappings[0].metadata_columns, ['id'])
    await f.vm.nextStep()
    assert.equal(f.vm.step, 2)
    assert.ok(f.warnings.includes('datasource.database.invalidMapping'))
    f.vm.setFieldSelected(mapping, 'title', true)
    f.vm.setFieldDescription(mapping, 'title', 'Order name')
    f.vm.replaceLegacyMapping(mapping)
    assert.equal(mapping.body_template, 'title (Order name): {{.title}}')
    await f.vm.nextStep()
    assert.equal(f.vm.step, 3)
    await f.vm.handleSubmit()
    const saved = f.calls.find(call => call.method === 'updateDataSource')!.args[1].config.settings.mappings[0]
    assert.deepEqual(saved.selected_columns, ['title'])
    assert.equal(saved.title_template, '{{.id}}')
    assert.equal(saved.body_template, 'title (Order name): {{.title}}')
    assert.deepEqual(saved.metadata_columns, [])
    assert.equal(settings.mappings[0].title_template, 'Order {{.id}}')
  } finally { f.close() }
})

for (const type of ['postgres_dictionary', 'mysql_dictionary']) {
  test(`${type} creates a URL-allowlisted dictionary with no stale connector settings`, async () => {
    const resourceId = `${type === 'postgres_dictionary' ? 'pgdict' : 'mysqldict'}:support.tickets`
    const f = await fixture({ create: true, resources: [{ external_id: resourceId, name: 'support.tickets' }] })
    try {
      f.vm.form.config.settings = { projects: ['unrelated'] }
      f.vm.form.sync_deletions = false
      f.vm.selectType(f.vm.connectorDefs.find((def: any) => def.type === type))
      assert.deepEqual(Object.keys(f.vm.form.config.settings), [])
      assert.equal(f.vm.form.sync_deletions, true)
      f.vm.form.config.credentials = {
        host: '10.12.34.56', port: type === 'postgres_dictionary' ? '5432' : '3306',
        database: 'support', username: 'dictionary_user', password: 'fixture-password',
      }
      await nextTick()
      await f.vm.nextStep()
      assert.equal(f.vm.step, 2)
      assert.deepEqual(f.calls.map(c => c.method), ['validateCredentials', 'createDataSource', 'listResources'])
      assert.deepEqual(f.calls[1].args[0].config.credentials, {
        host: '10.12.34.56', port: type === 'postgres_dictionary' ? '5432' : '3306',
        database: 'support', username: 'dictionary_user', password: 'fixture-password',
      })
      assert.equal(f.calls[1].args[0].status, 'paused')
      f.vm.selectedResourceIds = [resourceId]
      await f.vm.nextStep()
      await f.vm.handleSubmit()
      const saved = f.calls.find(c => c.method === 'updateDataSource')!.args[1]
      assert.deepEqual(saved.config.resource_ids, [resourceId])
      assert.equal(saved.sync_deletions, true)
      assert.deepEqual(saved.config.settings, {})
    } finally { f.close() }
  })

  test(`${type} keeps the credential step when resources cannot be loaded`, async () => {
    const f = await fixture({ create: true, resourceError: 'policy unavailable' })
    try {
      f.vm.selectType(f.vm.connectorDefs.find((def: any) => def.type === type))
      f.vm.form.config.credentials = {
        host: '10.12.34.56', port: type === 'postgres_dictionary' ? '5432' : '3306',
        database: 'support', username: 'dictionary_user', password: 'fixture-password',
      }
      await nextTick()
      await f.vm.nextStep()
      assert.equal(f.vm.step, 1)
      assert.equal(f.vm.loadingResources, false)
    } finally { f.close() }
  })

  test(`${type} saves replacement credentials before listing approved resources`, async () => {
    const f = await fixture({ type, settings: {} })
    try {
      f.vm.enterReplaceCredentials()
      f.vm.form.config.credentials = {
        host: '10.12.34.56', port: type === 'postgres_dictionary' ? '5432' : '3306',
        database: 'support', username: 'dictionary_user', password: 'fixture-password',
      }
      await nextTick()
      await f.vm.nextStep()
      assert.equal(f.vm.step, 2)
      assert.deepEqual(f.calls.map(c => c.method), ['validateCredentials', 'putDataSourceCredentials', 'listResources'])
      assert.equal(f.vm.replaceCredentialsMode, false)
      assert.deepEqual(Object.keys(f.vm.form.config.credentials), [])
    } finally { f.close() }
  })
}

test('Next tests the replacement and final save commits credentials before settings', async () => {
  const f = await fixture()
  try {
    await f.replace()
    await f.vm.nextStep()
    assert.equal(f.vm.step, 2)
    await f.vm.nextStep()
    assert.equal(f.vm.step, 3)
    await f.vm.handleSubmit()
    assert.deepEqual(f.calls.map(call => call.method), [
      'validateCredentials', 'putDataSourceCredentials', 'updateDataSource',
    ])
    assert.equal(f.storedToken(), 'rotated-token')
    assert.deepEqual(f.calls[2].args[1].config.credentials, {})
  } finally { f.close() }
})

test('invalid replacement stays on the credentials step and can be corrected', async () => {
  const f = await fixture()
  try {
    await f.replace('invalid-token')
    await f.vm.nextStep()
    assert.equal(f.vm.step, 1)
    assert.equal(f.vm.testResult, 'error')
    assert.match(f.vm.testErrorMsg, /401/)
    assert.equal(f.storedToken(), 'expired-token')
    await f.replace()
    await f.vm.nextStep()
    assert.equal(f.vm.step, 2)
  } finally { f.close() }
})

test('testing unchanged credentials still validates the stored token', async () => {
  const f = await fixture()
  try {
    await f.vm.testConnection()
    assert.equal(f.vm.testResult, 'error')
    assert.deepEqual(f.calls.map(call => call.method), ['updateDataSource', 'validateConnection'])
  } finally { f.close() }
})

test('an existing data source with no saved credentials tests the entered token', async () => {
  const f = await fixture({ configured: false })
  try {
    await f.replace()
    await f.vm.testConnection()
    assert.equal(f.vm.testResult, 'success')
    assert.deepEqual(f.calls.map(call => call.method), ['validateCredentials'])
    assert.equal(f.storedToken(), '')
  } finally { f.close() }
})

test('new GitLab data sources continue to test credentials without persistence', async () => {
  const f = await fixture({ create: true })
  try {
    f.vm.selectType(f.vm.connectorDefs.find((def: any) => def.type === 'gitlab'))
    await f.replace()
    await f.vm.testConnection()
    assert.equal(f.vm.testResult, 'success')
    assert.deepEqual(f.calls.map(call => call.method), ['validateCredentials'])
  } finally { f.close() }
})

test('new data source choices expose one database entry while existing types remain editable', async () => {
  const f = await fixture({ create: true })
  try {
    const selectableTypes = f.vm.selectableConnectorDefs.map((def: any) => def.type)
    // Retired from the "add" picker (kept editable for existing sources).
    for (const hidden of ['lark', 'seafile', 'feishu_drive', 'lark_drive', 'notion', 'confluence']) {
      assert.equal(selectableTypes.includes(hidden), false, `${hidden} should be hidden`)
    }
    // Redmine is followed by the unified database entry, not four engine/mode variants.
    assert.deepEqual(Array.from(selectableTypes.slice(0, 2)), ['redmine', 'database'])
    for (const hidden of ['postgres_database', 'mysql_database', 'postgres_dictionary', 'mysql_dictionary']) {
      assert.equal(selectableTypes.includes(hidden), false)
    }
    // Existing sources of retired types remain editable (def still present).
    assert.ok(f.vm.connectorDefs.find((def: any) => def.type === 'seafile'))
    assert.ok(f.vm.connectorDefs.find((def: any) => def.type === 'notion'))
  } finally { f.close() }
})

test('database engine and sync mode share the first connection step and submit allowlisted fields', async () => {
  const f = await fixture({ create: true })
  try {
    f.vm.selectType(f.vm.selectableConnectorDefs.find((def: any) => def.type === 'database'))
    assert.equal(f.vm.isUnifiedDatabase, true)
    assert.equal(f.vm.step, 1)
    assert.equal(f.vm.form.type, 'postgres_database')
    assert.equal(f.vm.stepTitles[0], 'datasource.database.connectionTitle')
    f.vm.databaseEngine = 'mysql'
    await f.vm.updateUnifiedDatabaseType()
    assert.equal(f.vm.form.type, 'mysql_database')
    assert.equal(f.vm.form.config.credentials.port, '3306')
    f.vm.databaseMode = 'dictionary'
    await f.vm.updateUnifiedDatabaseType()
    assert.equal(f.vm.form.type, 'mysql_dictionary')
    assert.equal(f.vm.form.config.credentials.port, '3306')
    f.vm.form.config.credentials = {
      host: '172.21.84.172', port: '3306', database: 'aimlink',
      username: 'mindbuild_reader', password: 'fixture-password',
    }
    await nextTick()
    await f.vm.nextStep()
    assert.equal(f.vm.step, 2)
    const validation = f.calls.find(call => call.method === 'validateCredentials')!
    assert.equal(validation.args[0], 'mysql_dictionary')
    assert.deepEqual(JSON.parse(JSON.stringify(validation.args[1])), {
      host: '172.21.84.172', port: '3306', database: 'aimlink',
      username: 'mindbuild_reader', password: 'fixture-password',
    })
    const created = f.calls.find(call => call.method === 'createDataSource')!
    assert.equal(created.args[0].type, 'mysql_dictionary')
    assert.deepEqual(created.args[0].config.credentials, validation.args[1])
  } finally { f.close() }
})

test('existing database sources use the unified engine view and accept direct allowlisted credential replacement', async () => {
  const f = await fixture({
    type: 'mysql_database',
    settings: { mappings: [] },
    dataSource: {
      id: 'existing-database', name: 'Existing database', type: 'mysql_database',
      credentials: { credentials: { configured: true } },
      config: { resource_ids: [], settings: { mappings: [] } },
      sync_schedule: '0 0 */6 * * *', sync_mode: 'incremental',
      conflict_strategy: 'overwrite', sync_deletions: true,
    },
  })
  try {
    assert.equal(f.vm.isUnifiedDatabase, true)
    assert.equal(f.vm.databaseEngine, 'mysql')
    assert.equal(f.vm.databaseMode, 'rows')
    assert.equal(f.vm.credentialsInputVisible, false)
    f.vm.enterReplaceCredentials()
    f.vm.form.config.credentials = {
      host: '172.21.84.172', port: '3306', database: 'aimlink',
      username: 'mindbuild_reader', password: 'rotated-db-password',
    }
    await nextTick()
    await f.vm.nextStep()
    const saved = f.calls.find(call => call.method === 'putDataSourceCredentials')!
    assert.deepEqual(JSON.parse(JSON.stringify(saved.args[1])), {
      host: '172.21.84.172', port: '3306', database: 'aimlink',
      username: 'mindbuild_reader', password: 'rotated-db-password',
    })
    assert.equal(f.vm.step, 2)
  } finally { f.close() }
})

test('Redmine projects are loaded from supplied credentials and saved as identifiers', async () => {
  const f = await fixture({ create: true })
  try {
    f.vm.selectType(f.vm.connectorDefs.find((def: any) => def.type === 'redmine'))
    f.vm.form.config.credentials = {
      base_url: 'https://redmine.example.com',
      api_key: 'redmine-key',
    }

    await f.vm.nextStep()
    await flush()
    assert.equal(f.vm.step, 2)
    assert.deepEqual(JSON.parse(JSON.stringify(f.calls.find(call => call.method === 'listRedmineProjects')?.args[0])), {
      credentials: { base_url: 'https://redmine.example.com', api_key: 'redmine-key' },
    })
    assert.deepEqual(
      JSON.parse(JSON.stringify(f.vm.redmineProjectOptions.map((project: any) => project.identifier))),
      ['shop', 'shop-api'],
    )

    f.vm.redmineSelectedProjects = ['shop-api']
    await f.vm.nextStep()
    assert.equal(f.vm.step, 3)
    assert.deepEqual(f.vm.form.config.settings.projects, ['shop-api'])
  } finally { f.close() }
})

test('Redmine edit mode uses saved credentials and preserves selections on load failure', async () => {
  const f = await fixture({
    type: 'redmine',
    settings: { projects: ['shop'], content_types: ['issues'] },
    redmineProjectError: 'Redmine API status 403',
    dataSource: {
      id: 'redmine-source', name: 'Redmine', type: 'redmine',
      credentials: { credentials: { configured: true } },
      config: { resource_ids: [], settings: { projects: ['shop'], content_types: ['issues'] } },
      sync_schedule: '0 0 */6 * * *', sync_mode: 'incremental',
      conflict_strategy: 'overwrite', sync_deletions: true,
    },
  })
  try {
    await f.vm.nextStep()
    await flush()
    assert.deepEqual(JSON.parse(JSON.stringify(f.calls.find(call => call.method === 'listRedmineProjects')?.args[0])), {
      data_source_id: 'redmine-source',
    })
    assert.deepEqual(f.vm.redmineSelectedProjects, ['shop'])
    assert.equal(f.vm.redmineProjectsError, 'Redmine API status 403')
  } finally { f.close() }
})

const seafileRepoA = '0f1e2d3c-4b5a-4968-8776-655443322110'
const seafileRepoB = 'ffffffff-0000-4000-8000-000000000001'

// A lazy Seafile tree: two libraries, one with a folder that holds a file.
const seafileResources = [
  { external_id: `${seafileRepoA}:/`, name: 'Docs', type: 'library', has_children: true },
  { external_id: `${seafileRepoB}:/`, name: 'Design', type: 'library', has_children: true },
  { external_id: `${seafileRepoA}:/guides`, name: 'guides', type: 'directory', parent_id: `${seafileRepoA}:/`, has_children: true },
  { external_id: `${seafileRepoA}:/guides/a.pdf`, name: 'a.pdf', type: 'file', parent_id: `${seafileRepoA}:/guides`, has_children: false },
]

// Opens a new Seafile data source on the picker step with the roots listed.
async function seafileFixture(resources = seafileResources) {
  const f = await fixture({ create: true, resources })
  f.vm.selectType(f.vm.connectorDefs.find((def: any) => def.type === 'seafile'))
  f.vm.form.config.credentials = { base_url: 'https://seafile.example.com', api_token: 'rotated-token' }
  f.vm.testResult = 'success'
  await f.vm.nextStep()
  await flush()
  return f
}

test('Seafile picker lists libraries lazily and shows the library icon', async () => {
  const f = await seafileFixture()
  try {
    assert.equal(f.vm.step, 2)
    assert.deepEqual(f.calls.map(call => call.method), ['createDataSource', 'listResources'])
    assert.deepEqual([...f.vm.resources].map((r: any) => r.external_id), [`${seafileRepoA}:/`, `${seafileRepoB}:/`])
    assert.equal(f.vm.resourceIconName(f.vm.resources[0]), 'root-list')
    assert.equal(f.vm.resourceTypeLabel('library'), 'datasource.resourceType.library')
    await f.vm.ensureChildrenLoaded(`${seafileRepoA}:/`)
    await f.vm.ensureChildrenLoaded(`${seafileRepoA}:/guides`)
    assert.equal(f.vm.resourceIconName(f.vm.resources.find((r: any) => r.name === 'guides')), 'folder')
    assert.equal(f.vm.resourceIconName(f.vm.resources.find((r: any) => r.name === 'a.pdf')), 'file')
  } finally { f.close() }
})

test('Seafile selection stays within one library until it is cleared', async () => {
  const f = await seafileFixture()
  try {
    await f.vm.ensureChildrenLoaded(`${seafileRepoA}:/`)
    await f.vm.ensureChildrenLoaded(`${seafileRepoA}:/guides`)
    f.vm.toggleResource(`${seafileRepoA}:/guides/a.pdf`)
    f.vm.toggleResource(`${seafileRepoB}:/`)
    assert.deepEqual([...f.vm.selectedResourceIds], [`${seafileRepoA}:/guides/a.pdf`])
    assert.deepEqual(f.warnings, ['datasource.seafile.singleLibraryOnly'])
    // Clearing library A first lets the user pick library B before saving.
    f.vm.toggleResource(`${seafileRepoA}:/guides/a.pdf`)
    f.vm.toggleResource(`${seafileRepoB}:/`)
    assert.deepEqual([...f.vm.selectedResourceIds], [`${seafileRepoB}:/`])
    assert.equal(f.warnings.length, 1)
  } finally { f.close() }
})

test('Seafile requires a selection before the strategy step', async () => {
  const f = await seafileFixture()
  try {
    await f.vm.nextStep()
    assert.equal(f.vm.step, 2)
    assert.deepEqual(f.warnings, ['datasource.seafile.selectionRequired'])
    f.vm.toggleResource(`${seafileRepoA}:/`)
    await f.vm.nextStep()
    assert.equal(f.vm.step, 3)
  } finally { f.close() }
})

test('a vanished saved Seafile selection is cleared by unchecking its library', async () => {
  const f = await fixture({ resources: seafileResources, dataSource: {
    id: 'source-one', name: 'Seafile', type: 'seafile',
    credentials: { credentials: { configured: true } },
    config: { resource_ids: [`${seafileRepoA}:/guides/vanished.pdf`], settings: {} },
    sync_schedule: '0 0 */6 * * *', sync_mode: 'incremental',
    conflict_strategy: 'overwrite', sync_deletions: true,
  } })
  try {
    await f.vm.nextStep()
    await flush()
    assert.equal(f.vm.step, 2)
    assert.deepEqual([...f.vm.selectedResourceIds], [`${seafileRepoA}:/guides/vanished.pdf`])
    // The stale path is invisible, so library B is refused until A is cleared.
    f.vm.toggleResource(`${seafileRepoB}:/`)
    assert.deepEqual(f.warnings, ['datasource.seafile.singleLibraryOnly'])
    // Checking then unchecking library A sweeps the stale path with it.
    f.vm.toggleResource(`${seafileRepoA}:/`)
    f.vm.toggleResource(`${seafileRepoA}:/`)
    assert.deepEqual([...f.vm.selectedResourceIds], [])
    f.vm.toggleResource(`${seafileRepoB}:/`)
    assert.deepEqual([...f.vm.selectedResourceIds], [`${seafileRepoB}:/`])
  } finally { f.close() }
})

test('the single-library guard leaves Feishu and Lark Drive selections alone', async () => {
  for (const type of ['feishu_drive', 'lark_drive']) {
    const f = await fixture({ create: true })
    try {
      f.vm.selectType(f.vm.connectorDefs.find((def: any) => def.type === type))
      // Drive IDs are "folderToken:fileToken"; roots under two folders must
      // both stay selectable.
      f.vm.resources = [
        { external_id: 'folderA:fileA', name: 'A', type: 'file', has_children: false },
        { external_id: 'folderB:fileB', name: 'B', type: 'file', has_children: false },
      ]
      await nextTick()
      f.vm.toggleResource('folderA:fileA')
      f.vm.toggleResource('folderB:fileB')
      assert.deepEqual([...f.vm.selectedResourceIds].sort(), ['folderA:fileA', 'folderB:fileB'], type)
      assert.deepEqual(f.warnings, [], type)
    } finally { f.close() }
  }
})

test('a new Yuque data source adopts the TOC folder layout, but not the filter', async () => {
  const f = await fixture({ create: true })
  try {
    assert.equal(f.vm.form.config.settings.folder_mode, undefined)
    f.vm.selectType(f.vm.connectorDefs.find((def: any) => def.type === 'yuque'))
    assert.equal(f.vm.form.config.settings.folder_mode, 'toc')
    // The layout is a presentation choice; toc_only decides what may enter the
    // knowledge base, so a new source is deliberately left without it.
    assert.equal(f.vm.form.config.settings.toc_only, undefined)
    assert.equal(f.vm.yuqueTOCOnly, false)
  } finally { f.close() }
})

test('an existing Yuque data source reports its admission filter', async () => {
  const f = await fixture({ type: 'yuque', settings: { folder_mode: 'toc', toc_only: true } })
  try {
    assert.equal(f.vm.yuqueTOCOnly, true)
  } finally { f.close() }
})

test('an existing Yuque data source is never switched to the TOC layout', async () => {
  const f = await fixture({ type: 'yuque', settings: {} })
  try {
    // Opening a source created before this control existed must not inject
    // folder_mode: the connector default (flat) has to stand, otherwise editing
    // an unrelated field would silently re-file the whole knowledge base.
    assert.equal(f.vm.form.config.settings.folder_mode, undefined)
    assert.equal(f.vm.yuqueFolderMode, 'none')
  } finally { f.close() }
})

test('an existing Yuque data source on the TOC layout reports it', async () => {
  const f = await fixture({ type: 'yuque', settings: { folder_mode: 'toc' } })
  try {
    assert.equal(f.vm.yuqueFolderMode, 'toc')
  } finally { f.close() }
})

test('a DingTalk data source reports the uploaded-file switch, defaulting to off', async () => {
  const off = await fixture({ type: 'dingtalk', settings: {} })
  try {
    // The connector treats a missing key as false, so an existing source that
    // predates this control must render as off — and stay untouched.
    assert.equal(off.vm.dingtalkIncludeUploadedFiles, false)
    assert.equal(off.vm.form.config.settings.include_uploaded_files, undefined)
  } finally { off.close() }

  const on = await fixture({ type: 'dingtalk', settings: { include_uploaded_files: true } })
  try {
    assert.equal(on.vm.dingtalkIncludeUploadedFiles, true)
  } finally { on.close() }

  const explicitOff = await fixture({ type: 'dingtalk', settings: { include_uploaded_files: false } })
  try {
    assert.equal(explicitOff.vm.dingtalkIncludeUploadedFiles, false)
  } finally { explicitOff.close() }
})

test('toggling the DingTalk uploaded-file switch writes the settings key', async () => {
  const f = await fixture({ type: 'dingtalk', settings: {} })
  try {
    f.vm.dingtalkIncludeUploadedFiles = true
    assert.equal(f.vm.form.config.settings.include_uploaded_files, true)
    f.vm.dingtalkIncludeUploadedFiles = false
    assert.equal(f.vm.form.config.settings.include_uploaded_files, false)
    // The switch is scoped to DingTalk: no other connector's key is written.
    assert.equal(f.vm.form.config.settings.include_sheets, undefined)
  } finally { f.close() }
})

test('Cloud hierarchy limitation stays visible after an empty space expansion', async () => {
  const f = await fixture()
  try {
    f.vm.resources = [{
      external_id: 'space-1',
      name: 'Cloud space',
      type: 'space',
      has_children: true,
      metadata: { hierarchy_limitation: 'cloud_top_level_containers' },
    }]
    f.vm.expandedResourceIds = new Set(['space-1'])
    await nextTick()
    assert.equal(f.vm.visibleTree.some((row: any) => row.noticeAfter), true)

    f.vm.expandedResourceIds = new Set()
    f.vm.loadedChildrenIds = new Set(['space-1'])
    f.vm.resources = [{ ...f.vm.resources[0], has_children: false }]
    await nextTick()
    assert.equal(f.vm.visibleTree.some((row: any) => row.noticeAfter), true)
  } finally { f.close() }
})

for (const type of ['feishu', 'lark', 'feishu_drive', 'lark_drive']) {
  test(`${type} preserves inherited parse mode when saving unrelated settings`, async () => {
    const settings = { timezone: 'Asia/Shanghai', resync_required: true }
    const f = await fixture({ type, settings })
    try {
      assert.equal(f.vm.feishuParseMode, '')
      assert.equal(f.vm.form.config.settings.parse_mode, undefined)
      f.vm.form.name = 'Renamed source'
      await f.vm.handleSubmit()
      const saved = f.calls.find(call => call.method === 'updateDataSource')
      assert.ok(saved)
      assert.deepEqual(saved.args[1].config.settings, settings)
      assert.equal('parse_mode' in settings, false, 'opening the editor must not mutate props')
    } finally { f.close() }
  })
}

test('Feishu explicit mode changes are saved without mutating the source configuration', async () => {
  const settings = { parse_mode: 'export', timezone: 'Asia/Shanghai' }
  const f = await fixture({ type: 'feishu', settings })
  try {
    assert.equal(f.vm.feishuParseMode, 'export')
    f.vm.feishuParseMode = 'blocks'
    assert.equal(settings.parse_mode, 'export')
    assert.equal(f.vm.buildConfigPayload().settings.parse_mode, 'blocks')
    f.vm.feishuParseMode = ''
    assert.deepEqual(JSON.parse(JSON.stringify(f.vm.buildConfigPayload().settings)), { timezone: 'Asia/Shanghai' })
    assert.equal(settings.parse_mode, 'export')
  } finally { f.close() }
})

test('new Feishu sources keep the blocks default and do not leak it to another connector', async () => {
  const f = await fixture({ create: true })
  try {
    f.vm.selectType(f.vm.connectorDefs.find((def: any) => def.type === 'feishu'))
    assert.equal(f.vm.feishuParseMode, 'blocks')
    f.vm.selectType(f.vm.connectorDefs.find((def: any) => def.type === 'gitlab'))
    assert.equal(f.vm.form.config.settings.parse_mode, undefined)
  } finally { f.close() }
})
