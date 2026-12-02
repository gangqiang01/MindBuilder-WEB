<script setup lang="ts">
import { ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { MessagePlugin } from 'tdesign-vue-next'
import { generateDatabaseSQL, queryDatabaseSource } from '@/api/datasource'

const props = defineProps<{ sourceId: string }>()
const visible = defineModel<boolean>('visible', { default: false })
const { t } = useI18n()
const question = ref('')
const sql = ref('')
const output = ref('')
const busy = ref(false)
const generation = ref(0)

async function generateSQL() {
  if (busy.value || !question.value.trim()) return
  busy.value = true
  sql.value = ''
  output.value = ''
  const version = generation.value
  try {
    const response = await generateDatabaseSQL(props.sourceId, question.value)
    if (version !== generation.value) return
    const draft = response?.data ?? response
    if (typeof draft?.sql !== 'string' || !draft.sql.trim()) throw new Error(t('datasource.database.generateFailed'))
    sql.value = draft.sql
  } catch (error: unknown) {
    if (version === generation.value) MessagePlugin.error(error instanceof Error ? error.message : t('datasource.database.generateFailed'))
  } finally {
    busy.value = false
  }
}

function onQuestionKeydown(event: KeyboardEvent) {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  void generateSQL()
}

async function run(schemaOnly = false) {
  if (busy.value || (!schemaOnly && (!question.value.trim() || !sql.value.trim()))) return
  busy.value = true
  output.value = ''
  const version = generation.value
  try {
    const response = await queryDatabaseSource(props.sourceId, schemaOnly ? '' : sql.value, question.value)
    if (version !== generation.value) return
    output.value = JSON.stringify(response?.data ?? response, null, 2)
  } catch (error: unknown) {
    if (version === generation.value) MessagePlugin.error(error instanceof Error ? error.message : t('datasource.database.queryFailed'))
  } finally {
    busy.value = false
  }
}

watch([visible, () => props.sourceId, question], () => {
  generation.value++
  sql.value = ''
  output.value = ''
}, { flush: 'sync' })

watch(sql, () => {
  output.value = ''
})

watch(visible, (open) => {
  if (open) question.value = ''
})
</script>

<template>
  <t-dialog v-model:visible="visible" :header="t('datasource.database.queryTitle')" width="800px" :footer="false">
    <p>{{ t('datasource.database.queryHint') }}</p>
    <t-button :loading="busy" @click="run(true)">{{ t('datasource.database.loadSchema') }}</t-button>
    <label class="query-label">{{ t('datasource.database.question') }}</label>
    <div @keydown="onQuestionKeydown">
      <t-textarea v-model="question" :maxlength="4000" :placeholder="t('datasource.database.questionHint')" :autosize="{ minRows: 2, maxRows: 4 }" />
    </div>
    <p>{{ t('datasource.database.questionHint') }}</p>
    <t-button theme="primary" :loading="busy" :disabled="busy || !question.trim()" @click="generateSQL">
      {{ t('datasource.database.generateSQL') }}
    </t-button>
    <label class="query-label">SQL</label>
    <t-textarea v-model="sql" :readonly="busy" :maxlength="16000" :autosize="{ minRows: 4, maxRows: 10 }" />
    <p>{{ t('datasource.database.reviewSQL') }}</p>
    <t-button theme="primary" :loading="busy" :disabled="busy || !question.trim() || !sql.trim()" @click="run(false)">
      {{ t('datasource.database.execute') }}
    </t-button>
    <pre v-if="output" class="query-result">{{ output }}</pre>
  </t-dialog>
</template>

<style scoped>
.query-label { display: block; margin: 16px 0 8px; }
.query-result { max-height: 360px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
