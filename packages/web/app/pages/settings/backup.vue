<script setup lang="ts">
// Settings › Backup: setting up daily encrypted backups to an S3 bucket (the standalone app's),
// their safety checklist, and restoring. The tab shows once backups are on (Settings ›
// Features). How it works: Docs › Backups. Secrets go to the server, which
// keeps them in the Keychain; they never come back, except in the recovery kit (BackupKeyModal).
import { formatDateTime, formatSize, type BackupStorage } from '@tandem/shared'

useHead({ title: 'Backup' })
const api = useApi()
const showError = useApiErrorToast()
const toast = useToast()

const { status, refresh } = useBackupStatus()
onMounted(refresh)

const config = computed(() => status.value?.config)

async function patch(json: Parameters<typeof api.backup.$patch>[0]['json'], failure: string) {
  try {
    status.value = await unwrap(api.backup.$patch({ json }))
    return true
  } catch (error) {
    showError(error, failure)
    return false
  }
}

const setKeySaved = (value: boolean | 'indeterminate') =>
  patch({ keySaved: value === true }, "Can't save this")
const setRulesConfirmed = (value: boolean | 'indeterminate') =>
  patch({ rulesConfirmed: value === true }, "Can't save this")
const setFolderSynced = (value: boolean | 'indeterminate') =>
  patch({ folderSynced: value === true ? true : null }, "Can't save this")

// --- Storage ---------------------------------------------------------------------------------
const storage = reactive<BackupStorage>({ endpoint: '', region: '', bucket: '', prefix: 'tandem' })
watch(
  () => config.value?.storage,
  (saved) => saved && Object.assign(storage, saved),
  { immediate: true },
)
const storageChanged = computed(() => {
  const saved = config.value?.storage
  return (
    !saved ||
    (['endpoint', 'region', 'bucket', 'prefix'] as const).some((key) => saved[key] !== storage[key])
  )
})
async function saveStorage() {
  if (await patch({ storage: { ...storage } }, "Can't save the storage")) {
    toast.add({ title: 'Storage saved', icon: 'i-lucide-check' })
  }
}

const accessKeyId = ref('')
const secretAccessKey = ref('')
/** Saved credentials show as a line and a button; the fields only to type new ones. */
const replacingCredentials = ref(false)
function cancelCredentials() {
  replacingCredentials.value = false
  accessKeyId.value = ''
  secretAccessKey.value = ''
}

async function saveCredentials() {
  try {
    status.value = await unwrap(
      api.backup.credentials.$put({
        json: { accessKeyId: accessKeyId.value, secretAccessKey: secretAccessKey.value },
      }),
    )
    cancelCredentials()
    toast.add({ title: 'Credentials saved in the Keychain', icon: 'i-lucide-key-round' })
  } catch (error) {
    showError(error, "Can't save the credentials")
  }
}

// --- Key -------------------------------------------------------------------------------------
const keyModal = ref<{ open: boolean; mode: 'new' | 'existing' | 'kit'; replace: boolean }>({
  open: false,
  mode: 'kit',
  replace: false,
})
function openKey(mode: 'new' | 'existing' | 'kit', replace = false) {
  keyModal.value = { open: true, mode, replace }
}

// --- Actions ---------------------------------------------------------------------------------
const backingUp = ref(false)
async function backUpNow() {
  backingUp.value = true
  try {
    const entry = await unwrap(api.backup.run.$post())
    toast.add({
      title: 'Backed up',
      description: `${entry.key} (${formatSize(entry.size)})`,
      icon: 'i-lucide-check',
    })
  } catch (error) {
    showError(error, 'The backup failed')
  } finally {
    backingUp.value = false
    await refresh()
  }
}
const checkOpen = ref(false)
const restoreOpen = ref(false)

const ready = computed(
  () => !!config.value?.storage && !!status.value?.accessKeyHint && !!status.value?.keyFingerprint,
)

const syncLabel = computed(() => {
  const value = status.value
  if (!value) return ''
  if (value.detectedSync) return `Synced by ${value.detectedSync}, found from where the folder is.`
  return 'No sync service found from where the folder is.'
})

const lastCheckLabel = computed(() => {
  const last = status.value?.lastCheck
  if (!last) return 'Never checked'
  const words = { ok: 'all good', warning: 'with warnings', error: 'with problems' }
  return `Checked ${formatDateTime(last.at)}: ${words[last.result]}`
})
const lastCheckColor = computed(() => {
  const result = status.value?.lastCheck?.result
  return result === 'ok'
    ? 'success'
    : result === 'warning'
      ? 'warning'
      : result
        ? 'error'
        : 'neutral'
})
</script>

<template>
  <div class="space-y-10" data-testid="backup-settings">
    <p class="text-sm text-muted">
      Notes deleted or damaged, here or by a sync, are gone for good without a backup. Tandem makes
      one a day, encrypted, and sends it to storage of yours away from this Mac. How it works, and
      how to set up the storage:
      <ULink to="/docs/backups" class="text-primary">Docs › Backups</ULink>.
    </p>

    <UAlert
      v-if="status && !status.available"
      color="neutral"
      variant="subtle"
      icon="i-lucide-info"
      title="Not in this version of Tandem"
      :description="status.reason ?? ''"
      data-testid="backup-unavailable"
    />

    <UAlert
      v-else-if="status && config && !config.enabled"
      color="neutral"
      variant="subtle"
      icon="i-lucide-toggle-right"
      title="Backups are off"
      data-testid="backup-off"
    >
      <template #description>
        Turn them on in
        <ULink to="/settings/features" class="text-primary">Settings › Features</ULink>.
      </template>
    </UAlert>

    <template v-else-if="status && config">
      <template v-if="config.enabled">
        <SettingsSection
          title="Safety"
          description="What protects your notes now. The check tries everything: a real backup, sent, downloaded, opened and restored."
        >
          <div class="space-y-3" data-testid="backup-safety">
            <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
              <dt class="text-muted">Last backup</dt>
              <dd class="text-highlighted" data-testid="backup-last">
                {{
                  status.lastBackup
                    ? `${formatDateTime(status.lastBackup.at)} (${formatSize(status.lastBackup.size)})`
                    : 'None yet'
                }}
              </dd>
              <template v-if="status.lastAttempt?.error">
                <dt class="text-muted">Last try</dt>
                <dd class="text-error">
                  {{ formatDateTime(status.lastAttempt.at) }}: {{ status.lastAttempt.error }}
                </dd>
              </template>
              <dt class="text-muted">Next backup</dt>
              <dd class="text-highlighted">
                {{
                  status.nextBackupAt
                    ? status.nextBackupAt <= Date.now()
                      ? 'Within the hour'
                      : formatDateTime(status.nextBackupAt)
                    : 'Once set up below'
                }}
              </dd>
              <dt class="text-muted">Safety check</dt>
              <dd>
                <UBadge :color="lastCheckColor" variant="subtle" data-testid="backup-last-check">{{
                  lastCheckLabel
                }}</UBadge>
              </dd>
            </dl>
            <div class="flex flex-wrap gap-2">
              <UButton
                label="Check backup safety now"
                icon="i-lucide-shield-check"
                :disabled="status.busy && !checkOpen"
                @click="checkOpen = true"
              />
              <UButton
                label="Back up now"
                icon="i-lucide-cloud-upload"
                color="neutral"
                variant="outline"
                :loading="backingUp"
                :disabled="!ready || status.busy"
                @click="backUpNow"
              />
              <UButton
                label="Restore…"
                icon="i-lucide-history"
                color="neutral"
                variant="outline"
                :disabled="!ready || status.busy"
                @click="restoreOpen = true"
              />
            </div>
          </div>
        </SettingsSection>

        <USeparator />

        <SettingsSection
          title="Storage"
          description="An S3 bucket: Amazon S3, Cloudflare R2, Backblaze B2, Scaleway, MinIO… Give Tandem credentials that can write and read, not delete."
        >
          <form class="space-y-3" data-testid="backup-storage" @submit.prevent="saveStorage">
            <UFormField label="Endpoint" help="e.g. https://s3.eu-west-3.amazonaws.com">
              <UInput v-model="storage.endpoint" class="w-full" placeholder="https://…" />
            </UFormField>
            <div class="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <UFormField label="Region" help="auto on R2">
                <UInput v-model="storage.region" class="w-full" placeholder="eu-west-3" />
              </UFormField>
              <UFormField label="Bucket">
                <UInput v-model="storage.bucket" class="w-full" />
              </UFormField>
              <UFormField label="Folder in the bucket">
                <UInput v-model="storage.prefix" class="w-full" />
              </UFormField>
            </div>
            <UButton type="submit" label="Save storage" :disabled="!storageChanged" />
          </form>

          <div class="mt-6 space-y-3" data-testid="backup-credentials">
            <p class="text-sm text-muted">
              <UIcon name="i-lucide-key-round" class="me-1 size-4 align-[-3px]" />
              <template v-if="status?.accessKeyHint"
                >Credentials saved in the Keychain (access key
                {{ status?.accessKeyHint }}).</template
              >
              <template v-else
                >Kept in this Mac's Keychain, never in the notes folder; Tandem never shows them
                again.</template
              >
            </p>
            <UButton
              v-if="status?.accessKeyHint && !replacingCredentials"
              label="Replace key"
              color="neutral"
              variant="outline"
              @click="replacingCredentials = true"
            />
            <form v-else class="space-y-3" @submit.prevent="saveCredentials">
              <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <UFormField label="Access key ID">
                  <UInput v-model="accessKeyId" class="w-full" autocomplete="off" />
                </UFormField>
                <UFormField label="Secret access key">
                  <UInput
                    v-model="secretAccessKey"
                    type="password"
                    class="w-full"
                    autocomplete="new-password"
                  />
                </UFormField>
              </div>
              <div class="flex gap-2">
                <UButton
                  type="submit"
                  label="Save credentials"
                  :disabled="!accessKeyId.trim() || !secretAccessKey.trim()"
                />
                <UButton
                  v-if="status?.accessKeyHint"
                  label="Cancel"
                  color="neutral"
                  variant="ghost"
                  @click="cancelCredentials"
                />
              </div>
            </form>
          </div>

          <div class="mt-6 space-y-1" data-testid="backup-rules">
            <UCheckbox
              :model-value="!!config?.rulesConfirmedAt"
              label="The bucket's lifecycle rules are set: daily 30 days, monthly 1 year (365 days), yearly 3 years (1096 days)"
              @update:model-value="setRulesConfirmed"
            />
            <p class="ps-6 text-xs text-muted">
              For credentials that can't read them (Cloudflare R2's tokens): the safety check then
              takes your word. Credentials that can read them are checked instead. The rules:
              <ULink to="/docs/backups#backups-storage" class="text-primary">Docs › Backups</ULink>.
            </p>
          </div>
        </SettingsSection>

        <USeparator />

        <SettingsSection
          title="Encryption key"
          description="Backups are encrypted (AES-256) before they leave this Mac: without the key, nobody can read them, the storage's owner included. Lose the key, and they can't be opened either."
        >
          <div class="space-y-3" data-testid="backup-key">
            <template v-if="status?.keyFingerprint">
              <p class="text-sm">
                Key <code class="text-highlighted">{{ status?.keyFingerprint }}</code> (its
                fingerprint), in the Keychain.
              </p>
              <UCheckbox
                :model-value="!!config?.keySavedAt"
                label="I saved the recovery kit in the Passwords app (or another safe place away from this Mac)"
                data-testid="backup-key-saved"
                @update:model-value="setKeySaved"
              />
              <div class="flex flex-wrap gap-2">
                <UButton
                  label="Show recovery kit"
                  icon="i-lucide-file-key"
                  color="neutral"
                  variant="outline"
                  @click="openKey('kit')"
                />
                <UButton
                  label="Use another key…"
                  color="neutral"
                  variant="ghost"
                  @click="openKey('existing', true)"
                />
                <UButton
                  label="Replace with a new key…"
                  color="neutral"
                  variant="ghost"
                  @click="openKey('new', true)"
                />
              </div>
            </template>
            <div v-else class="flex flex-wrap gap-2">
              <UButton label="Generate a key" icon="i-lucide-key-round" @click="openKey('new')" />
              <UButton
                label="Use a key I have"
                color="neutral"
                variant="outline"
                @click="openKey('existing')"
              />
            </div>
          </div>
        </SettingsSection>

        <USeparator />

        <SettingsSection title="Notes folder sync" :description="syncLabel">
          <UCheckbox
            v-if="!status?.detectedSync"
            :model-value="!!config?.folderSynced"
            label="A sync service (Dropbox, Nextcloud, Syncthing…) syncs the notes folder"
            data-testid="backup-folder-synced"
            @update:model-value="setFolderSynced"
          />
        </SettingsSection>
      </template>

      <BackupCheckDrawer v-model:open="checkOpen" @finished="refresh" />
      <BackupKeyModal
        v-model:open="keyModal.open"
        :mode="keyModal.mode"
        :replace="keyModal.replace"
        :key-saved="!!config?.keySavedAt"
        @changed="refresh"
      />
      <BackupRestoreModal v-model:open="restoreOpen" />
    </template>
  </div>
</template>
