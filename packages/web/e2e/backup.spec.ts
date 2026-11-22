// Settings › Features › Backups, then Settings › Backup, against a fake S3 bucket (server/scripts/fake-s3.ts): set up, the recovery
// kit, the safety check step by step, and a restore. The secrets go to a file here (the
// installed app keeps them in the Keychain).
import { expect, test } from '@playwright/test'
import { api } from './helpers'

test('sets up backups, checks their safety and restores one', async ({ page }) => {
  test.setTimeout(60_000)
  // Off at first: no Backup tab, and its page says where to turn them on.
  await page.goto('/settings/features')
  const tabs = page.getByRole('navigation', { name: 'Settings' })
  await expect(tabs.getByRole('link', { name: 'Features' })).toBeVisible()
  await expect(tabs.getByRole('link', { name: 'Backup' })).toHaveCount(0)
  await page.getByRole('switch', { name: 'Backups' }).click()
  await tabs.getByRole('link', { name: 'Backup' }).click()
  await expect(page).toHaveURL(/\/settings\/backup$/)

  const storage = page.getByTestId('backup-storage')
  await storage.getByLabel('Endpoint').fill('http://localhost:3022')
  await storage.getByLabel('Region').fill('auto')
  await storage.getByLabel('Bucket', { exact: true }).fill('tandem-test')
  await storage.getByRole('button', { name: 'Save storage' }).click()
  await expect(storage.getByRole('button', { name: 'Save storage' })).toBeDisabled()

  const credentials = page.getByTestId('backup-credentials')
  await credentials.getByLabel('Access key ID').fill('TESTKEYID0000000')
  await credentials.getByLabel('Secret access key').fill('test/secret+key')
  await credentials.getByRole('button', { name: 'Save credentials' }).click()
  await expect(credentials).toContainText('access key TEST…0000')
  // Saved: no fields (the secret is never shown again), a button to type new ones.
  await expect(credentials.getByLabel('Secret access key')).toHaveCount(0)
  await credentials.getByRole('button', { name: 'Replace key' }).click()
  await expect(credentials.getByLabel('Secret access key')).toHaveValue('')
  await credentials.getByRole('button', { name: 'Cancel' }).click()
  await expect(credentials.getByRole('button', { name: 'Replace key' })).toBeVisible()

  // Lifecycle rules the credentials can't read: the owner's word (here they can).
  const rules = page.getByTestId('backup-rules').getByRole('checkbox')
  await rules.click()
  await expect(rules).toBeChecked()

  // A new key, and its recovery kit to save in Passwords.
  await page.getByRole('button', { name: 'Generate a key' }).click()
  await page.getByRole('button', { name: 'Generate', exact: true }).click()
  const kit = page.getByTestId('backup-kit')
  await expect(kit).toContainText(/Recovery key: ([A-Z2-7]{5}-){10}[A-Z2-7]{5}/)
  await expect(kit).toContainText('Secret access key: test/secret+key')
  await page.getByTestId('backup-kit-saved').click()
  await page.getByRole('button', { name: 'Done' }).click()
  await expect(page.getByTestId('backup-key')).toContainText(/Key [0-9a-f]{4}-[0-9a-f]{4}/)
  await expect(page.getByTestId('backup-key').getByRole('checkbox')).toBeChecked()

  // The check: each step says what it tests, then what it found.
  await page.getByRole('button', { name: 'Check backup safety now' }).click()
  const check = page.getByTestId('backup-check')
  await expect(page.getByTestId('backup-check-summary')).toContainText('warning', {
    timeout: 20_000,
  })
  await expect(page.getByTestId('backup-step-restore')).toHaveAttribute('data-status', 'ok')
  await expect(page.getByTestId('backup-step-restore')).toContainText(
    /files restored and identical/,
  )
  await expect(page.getByTestId('backup-step-encrypted')).toContainText('AES-256-GCM')
  // Not synced here (a temporary folder): a warning, which the owner can answer.
  await expect(page.getByTestId('backup-step-synced')).toHaveAttribute('data-status', 'warning')
  await expect(check.locator('[data-status="error"]')).toHaveCount(0)
  await page.getByRole('button', { name: 'Close', exact: true }).last().click()
  await expect(page.getByTestId('backup-last')).not.toHaveText('None yet')
  await expect(page.getByTestId('backup-last-check')).toContainText('with warnings')

  // Restore: into a new folder next to the notes folder, checked file by file.
  await page.getByRole('button', { name: 'Restore…' }).click()
  const restore = page.getByTestId('backup-restore')
  await expect(page.getByTestId('backup-restore-list').getByRole('radio')).toHaveCount(1)
  await page.getByRole('button', { name: 'Restore', exact: true }).click()
  await expect(restore).toContainText('Restored and checked')
  await expect(restore).toContainText(/restored \d{4}-\d{2}-\d{2}/)
})

test('turning backups off hides the Backup tab, and its page says where they are', async ({
  page,
  request,
}) => {
  await api(request, 'PATCH', '/backup', { enabled: true })
  await page.goto('/settings/features')
  const tabs = page.getByRole('navigation', { name: 'Settings' })
  await expect(tabs.getByRole('link', { name: 'Backup' })).toBeVisible()
  await page.getByRole('switch', { name: 'Backups' }).click()
  await expect(tabs.getByRole('link', { name: 'Backup' })).toHaveCount(0)
  await page.goto('/settings/backup')
  await expect(page.getByTestId('backup-off')).toContainText('Settings › Features')
})
