<script setup lang="ts">
// Settings › Features: optional parts of the app (types.ts says what "off" keeps). Backups are
// one too, kept with their own settings (useBackupStatus): on, the Backup tab sets them up.
import { keysText } from '~/utils/platform-keys'

const { settings } = useSettings()
const set = useSettingsSave()
useHead({ title: 'Features' })

const backup = useBackupStatus()
onMounted(backup.refresh)
const backupDescription = computed(() => {
  const status = backup.status.value
  if (status && !status.available) return status.reason ?? ''
  return 'A backup of your notes every day, encrypted on this Mac and sent to storage of yours, with a safety check that tries it all. On, the Backup tab sets it up. Off, nothing is sent; its settings and key are kept.'
})

const features: {
  key: 'tags' | 'trash' | 'todos' | 'bookmarks' | 'daily' | 'favorites' | 'spellcheck'
  label: string
  description: string
}[] = [
  {
    key: 'tags',
    label: 'Tags',
    description: 'Tag pages, and find them by tag. Off, existing tags are kept, only hidden.',
  },
  {
    key: 'trash',
    label: 'Trash',
    description:
      'Deleted pages wait in the trash, to restore. Off, deleting asks first, then deletes forever.',
  },
  {
    key: 'todos',
    label: 'TODOs',
    description: 'Highlight TODO: lines in notes, and list them on a TODOs page.',
  },
  {
    key: 'bookmarks',
    label: 'Bookmarks',
    description:
      'Links to websites, shown in notes as cards (/bookmark) and in the side panel; saved from Chrome with Tandem’s extension at the end of the Unsorted note, to sort into other notes. Off, cards already in notes still show.',
  },
  {
    key: 'daily',
    label: 'Daily notes',
    description:
      'A note for each day, opened from Today in the sidebar (⌘T in the installed app) or the calendar, with its agenda (/event). Off, they show in the tree, in Calendar.',
  },
  {
    key: 'favorites',
    label: 'Favorites',
    description:
      'Shortcuts to the pages you use most, above the pages: drag a page or folder there, or pick Add to favorites in its menu; drag them to reorder. Off, they are kept for when it is back on.',
  },
  {
    key: 'spellcheck',
    label: 'Spell check',
    description: "Underline misspelled words while typing, with the browser's checker.",
  },
]
</script>

<template>
  <div class="space-y-10" data-testid="features">
    <p class="text-sm text-muted">
      Show only what you use. Turning one off hides it and keeps its data: turn it back on to find
      everything as it was.
    </p>
    <template v-for="(feature, index) in features" :key="feature.key">
      <USeparator v-if="index" />
      <SettingsSection
        :title="feature.label"
        :description="keysText(feature.description)"
        :for="`feature-${feature.key}`"
      >
        <template #action>
          <USwitch
            :id="`feature-${feature.key}`"
            :model-value="settings[feature.key]"
            @update:model-value="(value) => set({ [feature.key]: value })"
          />
        </template>
      </SettingsSection>
      <template v-if="feature.key === 'daily' && settings.daily">
        <USeparator />
        <SettingsSection
          title="Calendar feeds"
          description="Calendars whose events show in the agenda, read-only: an .ics address (Google: Secret address in iCal format; iCloud: a shared calendar’s link). Read every half hour."
        >
          <SettingsFeeds />
        </SettingsSection>
      </template>
    </template>
    <USeparator />
    <SettingsSection title="Backups" :description="backupDescription" for="feature-backups">
      <template #action>
        <USwitch
          id="feature-backups"
          :model-value="!!backup.status.value?.config.enabled"
          :disabled="!backup.status.value?.available"
          @update:model-value="backup.setEnabled"
        />
      </template>
    </SettingsSection>
  </div>
</template>
