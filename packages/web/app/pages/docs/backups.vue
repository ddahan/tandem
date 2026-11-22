<script setup lang="ts">
// Docs › Backups: the whole backup and restore process, for people (Settings › Backup sets it
// up): what is backed up and when, the encryption and its key, the storage and how to set it
// up, the safety check, and restoring, on this Mac, on another, or without the app.
import { BACKUP_RETENTION_DAYS, backupAccessPolicy, backupLifecycleRules } from '@tandem/shared'

useHead({ title: 'Backups' })

const lifecycle = JSON.stringify(backupLifecycleRules('tandem'), null, 2)
const policy = JSON.stringify(backupAccessPolicy('my-tandem-backups', 'tandem'), null, 2)

const SECTIONS = [
  { id: 'why', title: 'Why backups, when the folder is synced' },
  { id: 'what', title: 'What a backup holds, and when' },
  { id: 'encryption', title: 'Encryption, and the key in Passwords' },
  { id: 'storage', title: 'Setting up the storage' },
  { id: 'check', title: 'The safety check' },
  { id: 'restore', title: 'Restoring' },
]

const CHECKS: { title: string; text: string }[] = [
  { title: 'Backups are set up', text: 'The storage, its credentials and the key are in place.' },
  {
    title: 'The notes folder is synced',
    text: 'Found from where it is (iCloud Drive, ~/Library/CloudStorage: Google Drive, OneDrive, Dropbox…), or as you said. A warning only.',
  },
  {
    title: 'The recovery key is saved elsewhere',
    text: 'As you confirmed, after saving the recovery kit. A warning only.',
  },
  {
    title: 'Backups run every day',
    text: 'The last backup is less than two days old. A Mac often off, or failing backups, show here.',
  },
  { title: 'The storage answers', text: 'The bucket is reached and listed with the credentials.' },
  {
    title: 'A new backup uploads',
    text: 'A real backup is made and sent, as the daily one (it counts as the day’s).',
  },
  {
    title: 'The backup downloads whole',
    text: 'It is downloaded back, and its SHA-256 compared with what was sent.',
  },
  {
    title: 'The backup is encrypted',
    text: 'The file is in the encrypted format, made with your key, holds no readable text, and a wrong key fails to open it.',
  },
  {
    title: 'The backup restores',
    text: 'Decrypted and unpacked into a temporary folder: every file compared with the list made while backing up, the database copy checked (SQLite’s integrity check). Your notes aren’t touched.',
  },
  {
    title: 'Backups can’t be deleted or overwritten',
    text: 'Versioning or Object Lock on the bucket, and credentials that can’t delete (Tandem tries, on a small test file). A warning only.',
  },
  {
    title: 'Old backups expire',
    text: 'The bucket’s lifecycle rules expire each tier, no sooner than planned. Credentials that can’t read them (Cloudflare R2’s tokens) can’t check them: tick “The bucket’s lifecycle rules are set” in Settings › Backup once they are, and the check takes your word. A warning only.',
  },
]
</script>

<template>
  <div class="space-y-10 text-sm" data-testid="docs-backups">
    <p class="text-muted">
      Tandem makes a backup of your notes every day, encrypts it on this Mac, and sends it to
      storage of yours (an S3 bucket) away from it. A safety check tries the whole chain for real,
      restoring included. Backups are part of the installed app (Docs › Install): turn them on in
      Settings › Features, then set them up in the Backup tab that appears. Turned off there,
      nothing is backed up any more.
    </p>

    <nav aria-label="On this page" class="flex flex-wrap gap-x-4 gap-y-1">
      <ULink
        v-for="section in SECTIONS"
        :key="section.id"
        :to="`#backups-${section.id}`"
        class="text-primary"
        >{{ section.title }}</ULink
      >
    </nav>

    <section id="backups-why" class="space-y-2">
      <h2 class="font-semibold text-highlighted">Why backups, when the folder is synced</h2>
      <p>
        A synced notes folder (iCloud Drive, Dropbox…) has a copy away from this Mac: losing the Mac
        loses nothing. But sync copies mistakes too: a note deleted or damaged here, by an app, an
        agent or by you, is deleted or damaged everywhere. A backup is a copy of a past day, which
        nothing on this Mac can change. Your notes are safe with both: a synced folder for the
        latest writing, backups for the past.
      </p>
    </section>

    <section id="backups-what" class="space-y-2">
      <h2 class="font-semibold text-highlighted">What a backup holds, and when</h2>
      <ul class="list-disc space-y-1 ps-5">
        <li>
          <strong>Everything:</strong> the notes folder (notes, their files, folders, and the hidden
          <code>.tandem</code> folder: history, trash, icons) and a fresh copy of Tandem’s database
          (ids, tags, order, authorship, databases, bookmarks, agenda), in one file. Inside, a list
          of every file with its SHA-256, so a restore proves it got everything back.
        </li>
        <li>
          <strong>Once a day:</strong> Tandem checks every hour and backs up when the day has none
          yet (and a minute after it starts). A Mac asleep or off catches up when it wakes. A failed
          backup is tried again an hour later; Settings › Backup shows the error.
        </li>
        <li>
          <strong>Kept by tier:</strong> the first backup of each year goes to <code>yearly/</code>,
          kept {{ BACKUP_RETENTION_DAYS.yearly }} days (3 years); the first of each month to
          <code>monthly/</code>, kept {{ BACKUP_RETENTION_DAYS.monthly }} days; the others to
          <code>daily/</code>, kept {{ BACKUP_RETENTION_DAYS.daily }} days. So any of the last 30
          days, any month of the last year, and any year of the last three can be restored, and the
          bucket stops growing.
        </li>
        <li>
          <strong>Tandem never deletes a backup.</strong> The bucket’s lifecycle rules (below)
          expire them. So Tandem’s credentials don’t need the right to delete: whoever takes control
          of this Mac (malware, a thief) can’t erase your backups with them.
        </li>
        <li><strong>“Back up now”</strong> makes one at once, besides the daily one.</li>
      </ul>
    </section>

    <section id="backups-encryption" class="space-y-2">
      <h2 class="font-semibold text-highlighted">Encryption, and the key in Passwords</h2>
      <p>
        Each backup is encrypted on this Mac before it is sent, with AES-256-GCM and a random
        256-bit key made by Tandem (“Generate a key”). The storage, its owner, or anyone who gets
        the file can’t read anything in it, and any change to the file is detected. The file’s name
        says only its date.
      </p>
      <p>
        The key and the storage’s credentials are kept in this Mac’s <strong>Keychain</strong>
        (items “Tandem backup”), never in the notes folder (it is synced) nor in a backup. Settings
        never shows the credentials again once saved.
      </p>
      <p>
        <strong>Save the recovery kit in the Passwords app</strong> (Settings › Backup › Show
        recovery kit): the recovery key (11 groups of 5 letters and digits, with a check against
        typos), the key’s fingerprint, and where the backups are with the credentials to read them.
        In Passwords: New Password (＋), title “Tandem backups”, the access key ID as user name, the
        recovery key as password, the whole kit in Notes. Then tick “I saved the recovery kit”.
      </p>
      <p>
        That entry alone restores everything on another Mac: Passwords syncs it, end-to-end
        encrypted, to your Apple devices, so losing this Mac doesn’t lose it. Without the key, no
        one can open the backups, you included: neither Tandem nor your storage can recover it.
      </p>
      <p>
        <strong>Replacing the key</strong> (“Replace with a new key…”) encrypts the next backups
        with a new one; earlier backups still need the old one, so keep its kit until they have
        expired (3 years at most). “Use another key…” takes a recovery key you have, e.g. on a new
        Mac.
      </p>
    </section>

    <section id="backups-storage" class="space-y-3">
      <h2 class="font-semibold text-highlighted">Setting up the storage</h2>
      <p>
        Any S3-compatible storage works: Amazon S3, Cloudflare R2, Backblaze B2, Scaleway, Wasabi,
        MinIO… Settings asks for its endpoint, region, bucket, a folder in the bucket (<code
          >tandem</code
        >
        by default) and an access key. Set the bucket up once, with your provider’s console, as an
        administrator:
      </p>
      <ol class="list-decimal space-y-2 ps-5">
        <li>
          <strong>A bucket of its own</strong>, private (no public access), in a region near you.
        </li>
        <li>
          <strong>Versioning on</strong> (or Object Lock): an overwritten or deleted backup keeps
          its earlier version, which the credentials Tandem has can’t remove.
        </li>
        <li>
          <strong>Lifecycle rules</strong>, one per tier (AWS: the bucket’s Management tab, or
          <code
            >aws s3api put-bucket-lifecycle-configuration --bucket … --lifecycle-configuration
            file://rules.json</code
          >):
          <pre
            class="mt-2 overflow-x-auto rounded-lg border border-default bg-muted p-3 text-xs text-highlighted"
            >{{ lifecycle }}</pre>
        </li>
        <li>
          <strong>An access key for Tandem that can’t delete:</strong> write, read and list, and
          read the bucket’s settings (for the safety check). On AWS, an IAM user with this policy
          (your bucket’s name in it), and its access key:
          <pre
            class="mt-2 overflow-x-auto rounded-lg border border-default bg-muted p-3 text-xs text-highlighted"
            >{{ policy }}</pre>
          Backblaze B2: an application key limited to the bucket with <em>listFiles</em>,
          <em>readFiles</em> and <em>writeFiles</em>, without <em>deleteFiles</em>. Cloudflare R2:
          an <em>Object Read &amp; Write</em> token limited to the bucket. Its tokens can always
          delete: add bucket lock rules (one per tier, same prefixes and days), which keep objects
          for a set time whatever the token, and the lifecycle rules in the bucket’s settings. Such
          a token can’t read the bucket’s settings, so the safety check can’t see either: tick “The
          bucket’s lifecycle rules are set” in Settings › Backup.
        </li>
      </ol>
      <p>
        Endpoints: Amazon <code>https://s3.&lt;region&gt;.amazonaws.com</code>; Cloudflare R2
        <code>https://&lt;account id&gt;.r2.cloudflarestorage.com</code> (region <code>auto</code>);
        Backblaze B2 <code>https://s3.&lt;region&gt;.backblazeb2.com</code>. Only https (except a
        storage on this Mac itself, for testing).
      </p>
    </section>

    <section id="backups-check" class="space-y-2">
      <h2 class="font-semibold text-highlighted">The safety check</h2>
      <p>
        “Check backup safety now” opens a panel listing each check, what it tests and why, then what
        it found: right, a warning (backups work, something weakens them), or a problem (your notes
        aren’t safely backed up). Settings shows the last result. In order:
      </p>
      <ol class="list-decimal space-y-1 ps-5">
        <li v-for="check in CHECKS" :key="check.title">
          <strong>{{ check.title }}:</strong> {{ check.text }}
        </li>
      </ol>
      <p>
        When the storage can’t be reached, the checks after it are skipped. From a terminal:
        <code>tandem backup-check</code> (Docs › Agents).
      </p>
    </section>

    <section id="backups-restore" class="space-y-2">
      <h2 class="font-semibold text-highlighted">Restoring</h2>
      <ul class="list-disc space-y-1 ps-5">
        <li>
          <strong>On this Mac:</strong> Settings › Backup › Restore…, pick a backup. Tandem restores
          it into a new folder next to the notes folder (“<em>Notes</em> restored
          <em>2026-11-22</em>”), never over it, and checks every file against the backup’s list.
          Then “Use as the notes folder” switches to it (the database comes back with it), or take a
          few files from it in Finder.
        </li>
        <li>
          <strong>On a new Mac:</strong> install Tandem (Docs › Install), turn on Backups in
          Settings › Features, then in Settings › Backup, from the recovery kit in Passwords: the
          storage, the credentials, and “Use a key I have” with the recovery key. Restore…, then Use
          as the notes folder.
        </li>
        <li>
          <strong>Without the app:</strong> download a backup file from your storage’s console, then
          <code>TANDEM_BACKUP_KEY='…' tandem backup-extract &lt;file&gt; &lt;new folder&gt;</code>.
          The file format is documented (docs/architecture.md › Backups): once decrypted, it is a
          gzipped tar archive any tool opens.
        </li>
      </ul>
    </section>
  </div>
</template>
