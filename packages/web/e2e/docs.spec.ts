// The Docs: the sidebar's entry, one address per tab, the blocks shown by the editor itself, and
// the agents' MCP command at Tandem's own address.
import { expect, test } from '@playwright/test'

test('opens the Docs from the sidebar, a tab per address', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('link', { name: 'Docs', exact: true }).first().click()
  await expect(page).toHaveURL(/\/docs\/install$/)

  const tabs = page.getByRole('navigation', { name: 'Docs' })
  await tabs.getByRole('link', { name: 'Concepts' }).click()
  await expect(page).toHaveURL(/\/docs\/concepts$/)
  await expect(page.getByTestId('concept').first()).toBeVisible()
  await expect(page).toHaveTitle(/^Concepts/)

  // Every feature, grouped; the optional ones say so; the buttons on top lead to each group.
  await expect(page.getByRole('heading', { name: 'Keep track' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Agents', exact: true })).toBeVisible()
  await expect(
    page
      .getByTestId('concept')
      .filter({ has: page.getByRole('heading', { name: 'Daily notes', exact: true }) })
      .getByText('Optional'),
  ).toBeVisible()
  await expect(
    page
      .getByTestId('concept')
      .filter({ has: page.getByRole('heading', { name: 'History', exact: true }) })
      .getByText('Optional'),
  ).toHaveCount(0)
  await page
    .getByRole('navigation', { name: 'Concepts' })
    .getByRole('link', { name: 'Plan' })
    .click()
  await expect(page).toHaveURL(/#concepts-plan$/)
  await expect(page.getByRole('heading', { name: 'Plan', exact: true })).toBeInViewport()

  // What doesn't exist yet has its own group, each card badged.
  const later = page.getByRole('region', { name: 'Not yet', exact: true }).getByTestId('concept')
  await expect(later.filter({ hasText: 'Templates' }).getByText('Not yet')).toBeVisible()
  await expect(later.filter({ hasText: 'Autosave' })).toHaveCount(0)

  await tabs.getByRole('link', { name: 'Security' }).click()
  await expect(page).toHaveURL(/\/docs\/security$/)
  await expect(page.getByTestId('security-risk')).toHaveCount(4)
  await expect(page.getByText('Advanced Data Protection').first()).toBeVisible()

  await tabs.getByRole('link', { name: 'Backups' }).click()
  await expect(page).toHaveURL(/\/docs\/backups$/)
  await expect(page.getByTestId('docs-backups')).toContainText('"Prefix": "tandem/yearly/"')
  await expect(page.getByTestId('docs-backups')).toContainText('tandem backup-extract')

  await tabs.getByRole('link', { name: 'Shortcuts' }).click()
  await expect(page.getByTestId('shortcut').first()).toBeVisible()
  // In a browser tab: not the keys the browser keeps (features.spec: the app's window).
  await expect(page.getByTestId('shortcuts-browser')).toBeVisible()
  await expect(page.getByTestId('shortcut').filter({ hasText: 'Close the tab' })).toHaveCount(0)
  await expect(
    page.getByTestId('shortcut').filter({ hasText: 'The next or previous day' }),
  ).toHaveCount(1)

  // The old address still leads there.
  await page.goto('/shortcuts')
  await expect(page).toHaveURL(/\/docs\/shortcuts$/)
})

test('shows every block in the read-only editor, next to its Markdown', async ({ page }) => {
  await page.goto('/docs/blocks')
  const block = (id: string) => page.locator(`#block-${id}`)

  await expect(block('callouts').locator('.callout')).toHaveCount(5)
  await expect(block('table').locator('.ProseMirror table')).toBeVisible()
  await expect(block('file').locator('a.file-chip')).toHaveCount(2)
  await expect(block('file').locator('p.file-card')).toHaveCount(1)
  await expect(block('wiki-links').locator('.wiki-link').first()).toBeVisible()
  // Diagrams are drawn, without their code (read-only: never in edit mode).
  await expect(block('mermaid').locator('svg').first()).toBeVisible()
  await expect(block('mermaid').locator('.ProseMirror pre')).toBeHidden()
  await expect(block('callouts').getByLabel('Markdown')).toContainText('> [!WARNING]')

  // Read-only.
  await expect(block('headings').locator('.ProseMirror')).toHaveAttribute(
    'contenteditable',
    'false',
  )
})

test('gives the update command, and the MCP command at Tandem’s own address', async ({
  page,
  baseURL,
}) => {
  await page.goto('/docs/install')
  await expect(page.getByTestId('update-command')).toContainText(
    'main.tar.gz | tar -xz -C /tmp && sh /tmp/tandem-main/app/install.sh',
  )
  await page.goto('/docs/agents')
  await expect(page.getByTestId('mcp-command')).toContainText(`${new URL(baseURL!).origin}/mcp`)
})
