<script setup lang="ts">
// The backups' encryption key (Settings › Backup › Encryption key): generates one, takes one
// written down before (to open backups made elsewhere), or shows the recovery kit to save in
// the Passwords app. The kit is everything needed to restore on another Mac: the key, where
// the backups are, and the credentials to read them.
import { recoveryKitText, type RecoveryKit } from '@tandem/shared'

const props = defineProps<{
  mode: 'new' | 'existing' | 'kit'
  /** Replacing the key in place (one exists). */
  replace: boolean
  keySaved: boolean
}>()
const open = defineModel<boolean>('open', { default: false })
const emit = defineEmits<{ changed: [] }>()

const api = useApi()
const kit = ref<RecoveryKit | null>(null)
const typed = ref('')
const error = ref('')
const busy = ref(false)
const saved = ref(false)
const copied = ref(false)

watch(open, (isOpen) => {
  if (!isOpen) return
  kit.value = null
  typed.value = ''
  error.value = ''
  copied.value = false
  saved.value = props.keySaved
  if (props.mode === 'kit') void loadKit()
})

async function loadKit() {
  try {
    kit.value = await unwrap(api.backup['recovery-kit'].$post())
  } catch (failure) {
    error.value = failure instanceof Error ? failure.message : String(failure)
  }
}

async function generate() {
  busy.value = true
  error.value = ''
  try {
    await unwrap(api.backup.key.$post({ json: { replace: props.replace } }))
    saved.value = false
    emit('changed')
    await loadKit()
  } catch (failure) {
    error.value = failure instanceof Error ? failure.message : String(failure)
  } finally {
    busy.value = false
  }
}

async function useTyped() {
  busy.value = true
  error.value = ''
  try {
    await unwrap(
      api.backup.key.$post({ json: { recoveryKey: typed.value, replace: props.replace } }),
    )
    emit('changed')
    open.value = false
  } catch (failure) {
    error.value = failure instanceof Error ? failure.message : String(failure)
  } finally {
    busy.value = false
  }
}

const text = computed(() => (kit.value ? recoveryKitText(kit.value) : ''))

async function copy() {
  copied.value = await copyText(text.value)
}

async function done() {
  if (saved.value !== props.keySaved) {
    await unwrap(api.backup.$patch({ json: { keySaved: saved.value } })).catch(() => null)
    emit('changed')
  }
  open.value = false
}

const title = computed(() =>
  kit.value
    ? 'Recovery kit'
    : props.mode === 'existing'
      ? 'Use a key you have'
      : props.replace
        ? 'Replace the key'
        : 'Generate a key',
)
</script>

<template>
  <UModal v-model:open="open" :title="title" :ui="{ content: 'sm:max-w-xl' }">
    <template #body>
      <div class="space-y-4 text-sm" data-testid="backup-key-modal">
        <template v-if="kit">
          <p class="text-muted">
            Everything needed to restore your notes on another Mac, if this one is lost. Save it in
            the <strong class="text-highlighted">Passwords app</strong> now: New Password (＋),
            title “Tandem backups”, the access key ID as user name, the recovery key as password,
            and this whole text in Notes. Passwords syncs it to your other Apple devices, end-to-end
            encrypted.
          </p>
          <pre
            class="rounded-lg border border-default bg-muted p-3 text-xs break-all whitespace-pre-wrap text-highlighted select-all"
            data-testid="backup-kit"
            >{{ text }}</pre>
          <div class="flex items-center gap-3">
            <UButton
              :label="copied ? 'Copied' : 'Copy'"
              :icon="copied ? 'i-lucide-check' : 'i-lucide-copy'"
              color="neutral"
              variant="outline"
              @click="copy"
            />
            <span class="text-xs text-muted"
              >Copied text stays on the clipboard: copy something else afterwards.</span
            >
          </div>
          <UCheckbox
            v-model="saved"
            label="I saved it in the Passwords app (or another safe place away from this Mac)"
            data-testid="backup-kit-saved"
          />
        </template>

        <template v-else-if="mode === 'existing'">
          <p class="text-muted">
            The recovery key of backups made before (on this Mac or another): 11 groups of 5 letters
            and digits, from your Passwords app.
            <template v-if="replace"
              >Backups made with the current key will need the current key to restore: keep it
              too.</template
            >
          </p>
          <UTextarea
            v-model="typed"
            class="w-full font-mono"
            :rows="2"
            placeholder="ABCDE-FGHIJ-…"
            autocomplete="off"
            data-testid="backup-key-input"
          />
        </template>

        <template v-else>
          <p class="text-muted">
            Tandem makes a random 256-bit key and keeps it in this Mac's Keychain; you then save its
            recovery kit in the Passwords app.
          </p>
          <UAlert
            v-if="replace"
            color="warning"
            variant="subtle"
            icon="i-lucide-triangle-alert"
            title="Backups already made keep needing the current key"
            description="Keep the current recovery kit in Passwords until those backups have expired (up to 3 years)."
          />
        </template>

        <p v-if="error" class="flex items-start gap-1.5 text-error" data-testid="backup-key-error">
          <UIcon name="i-lucide-circle-alert" class="mt-0.5 size-4 shrink-0" /> {{ error }}
        </p>
      </div>
    </template>

    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <template v-if="kit">
          <UButton label="Done" @click="done" />
        </template>
        <template v-else>
          <UButton label="Cancel" color="neutral" variant="ghost" @click="open = false" />
          <UButton
            v-if="mode === 'existing'"
            label="Use this key"
            :loading="busy"
            :disabled="!typed.trim()"
            @click="useTyped"
          />
          <UButton
            v-else-if="mode === 'new'"
            :label="replace ? 'Replace the key' : 'Generate'"
            :color="replace ? 'warning' : 'primary'"
            :loading="busy"
            @click="generate"
          />
        </template>
      </div>
    </template>
  </UModal>
</template>
