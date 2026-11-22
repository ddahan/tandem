<script setup lang="ts">
// Restoring a backup (Settings › Backup › Restore…): pick one from the bucket; the server
// restores it into a new folder next to the notes folder (never over it) and checks every file.
// Then switch to it as the notes folder, or open it in Finder yourself to take a few files back.
import { formatDateTime, formatSize, type BackupEntry } from '@tandem/shared'

const open = defineModel<boolean>('open', { default: false })

const api = useApi()
const entries = ref<BackupEntry[] | null>(null)
const selected = ref<string | undefined>()
const error = ref('')
const restoring = ref(false)
const switching = ref(false)
const restored = ref<{ path: string; pages: number; files: number } | null>(null)

watch(open, async (isOpen) => {
  if (!isOpen) return
  entries.value = null
  selected.value = undefined
  restored.value = null
  error.value = ''
  try {
    entries.value = await unwrap(api.backup.list.$get())
    selected.value = entries.value[0]?.key
  } catch (failure) {
    error.value = failure instanceof Error ? failure.message : String(failure)
  }
})

async function restore() {
  if (!selected.value) return
  restoring.value = true
  error.value = ''
  try {
    restored.value = await unwrap(api.backup.restore.$post({ json: { key: selected.value } }))
  } catch (failure) {
    error.value = failure instanceof Error ? failure.message : String(failure)
  } finally {
    restoring.value = false
  }
}

async function useRestored() {
  if (!restored.value) return
  switching.value = true
  try {
    await switchNotesFolder(restored.value.path)
  } catch (failure) {
    switching.value = false
    error.value = failure instanceof Error ? failure.message : String(failure)
  }
}

const TIERS = { daily: 'Daily', monthly: 'Monthly', yearly: 'Yearly' }
</script>

<template>
  <UModal
    v-model:open="open"
    title="Restore a backup"
    description="Into a new folder next to the notes folder: your current notes are not touched."
    :dismissible="!restoring && !switching"
    :ui="{ content: 'sm:max-w-xl' }"
  >
    <template #body>
      <div class="space-y-4 text-sm" data-testid="backup-restore">
        <template v-if="restored">
          <UAlert
            color="success"
            variant="subtle"
            icon="i-lucide-circle-check"
            title="Restored and checked"
            :description="`${restored.pages} pages and ${restored.files} files in all, each identical to the backup.`"
          />
          <p class="text-muted">
            In <code class="break-all text-highlighted">{{ restored.path }}</code
            >. Use it as the notes folder to work from it (the current folder stays as it is), or
            take files from it in Finder.
          </p>
        </template>
        <template v-else>
          <p v-if="!entries && !error" class="text-muted">Listing the backups…</p>
          <p v-else-if="entries && !entries.length" class="text-muted">
            No backup in the bucket yet.
          </p>
          <URadioGroup
            v-else-if="entries"
            v-model="selected"
            :items="
              entries.map((entry) => ({
                value: entry.key,
                label: formatDateTime(entry.createdAt),
                description: `${TIERS[entry.tier]} · ${formatSize(entry.size)}`,
              }))
            "
            class="max-h-80 overflow-y-auto"
            data-testid="backup-restore-list"
          />
        </template>
        <p
          v-if="error"
          class="flex items-start gap-1.5 text-error"
          data-testid="backup-restore-error"
        >
          <UIcon name="i-lucide-circle-alert" class="mt-0.5 size-4 shrink-0" /> {{ error }}
        </p>
      </div>
    </template>

    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton
          label="Close"
          color="neutral"
          variant="ghost"
          :disabled="restoring || switching"
          @click="open = false"
        />
        <UButton
          v-if="restored"
          label="Use as the notes folder"
          :loading="switching"
          @click="useRestored"
        />
        <UButton
          v-else
          label="Restore"
          :loading="restoring"
          :disabled="!selected"
          @click="restore"
        />
      </div>
    </template>
  </UModal>
</template>
