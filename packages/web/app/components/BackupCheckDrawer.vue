<script setup lang="ts">
// The backup safety check (Settings › Backup › Check backup safety now): opening the panel
// starts the check, then each step shows what it tests and why, then what it found. The server
// does the work (a real backup, downloaded, restored in a temporary folder); this panel follows.
import { formatDateTime, type BackupCheck, type BackupStepStatus } from '@tandem/shared'

const open = defineModel<boolean>('open', { default: false })
const emit = defineEmits<{ finished: [] }>()

const api = useApi()
const check = ref<BackupCheck | null>(null)
const error = ref('')
let timer: ReturnType<typeof setTimeout> | null = null

const running = computed(() => !!check.value && !check.value.result)

async function follow() {
  try {
    check.value = await unwrap(api.backup.check.$get())
  } catch (failure) {
    error.value = failure instanceof Error ? failure.message : String(failure)
    return
  }
  if (check.value && !check.value.result) {
    timer = setTimeout(() => void follow(), 400)
  } else {
    emit('finished')
  }
}

async function start() {
  error.value = ''
  try {
    check.value = await unwrap(api.backup.check.$post())
  } catch (failure) {
    // One already runs (the scheduled backup, or a check opened before): follow it instead.
    error.value = failure instanceof Error ? failure.message : String(failure)
  }
  await follow()
}

watch(open, (isOpen) => {
  if (timer) clearTimeout(timer)
  timer = null
  if (isOpen) void start()
})
onBeforeUnmount(() => timer && clearTimeout(timer))

const ICONS: Record<BackupStepStatus, { icon: string; class: string; label: string }> = {
  pending: { icon: 'i-lucide-circle-dashed', class: 'text-dimmed', label: 'Waiting' },
  running: { icon: 'i-lucide-loader-circle', class: 'animate-spin text-primary', label: 'Running' },
  ok: { icon: 'i-lucide-circle-check', class: 'text-success', label: 'Right' },
  warning: { icon: 'i-lucide-triangle-alert', class: 'text-warning', label: 'Warning' },
  error: { icon: 'i-lucide-circle-x', class: 'text-error', label: 'Problem' },
  skipped: { icon: 'i-lucide-circle-minus', class: 'text-dimmed', label: 'Skipped' },
}

const summary = computed(() => {
  const value = check.value
  if (!value) return ''
  if (!value.result) return 'Checking… A real backup is made and restored: it can take a minute.'
  const counts = (status: BackupStepStatus) =>
    value.steps.filter((step) => step.status === status).length
  const when = formatDateTime(value.finishedAt ?? value.startedAt)
  if (value.result === 'ok') return `All ${value.steps.length} checks are right (${when}).`
  if (value.result === 'warning') {
    return `Backups work, with ${counts('warning')} warning${counts('warning') === 1 ? '' : 's'} to look at (${when}).`
  }
  return `${counts('error')} problem${counts('error') === 1 ? '' : 's'}: your notes are not safely backed up (${when}).`
})
</script>

<template>
  <USlideover
    v-model:open="open"
    title="Backup safety check"
    description="Everything that makes a backup worth having, tried for real."
    :ui="{ content: 'sm:max-w-xl' }"
  >
    <template #body>
      <div class="space-y-4" data-testid="backup-check">
        <UAlert
          v-if="check"
          :color="
            !check.result
              ? 'neutral'
              : check.result === 'ok'
                ? 'success'
                : check.result === 'warning'
                  ? 'warning'
                  : 'error'
          "
          variant="subtle"
          :icon="running ? 'i-lucide-loader-circle' : 'i-lucide-shield-check'"
          :title="summary"
          data-testid="backup-check-summary"
        />
        <p v-else-if="error" class="text-sm text-error">{{ error }}</p>

        <ol v-if="check" class="space-y-3">
          <li
            v-for="step in check.steps"
            :key="step.id"
            class="flex gap-3 rounded-lg border border-default p-3"
            :data-testid="`backup-step-${step.id}`"
            :data-status="step.status"
          >
            <UIcon
              :name="ICONS[step.status].icon"
              class="mt-0.5 size-5 shrink-0"
              :class="ICONS[step.status].class"
              :aria-label="ICONS[step.status].label"
            />
            <div class="min-w-0 space-y-1">
              <p class="font-medium text-highlighted">{{ step.title }}</p>
              <p class="text-sm text-muted">{{ step.explanation }}</p>
              <p
                v-if="step.detail"
                class="text-sm break-words"
                :class="{
                  'text-error': step.status === 'error',
                  'text-warning': step.status === 'warning',
                  'text-default': step.status === 'ok' || step.status === 'skipped',
                }"
              >
                {{ step.detail }}
              </p>
            </div>
          </li>
        </ol>
      </div>
    </template>

    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton label="Close" color="neutral" variant="ghost" @click="open = false" />
        <UButton
          label="Check again"
          icon="i-lucide-refresh-cw"
          :disabled="running"
          @click="start"
        />
      </div>
    </template>
  </USlideover>
</template>
