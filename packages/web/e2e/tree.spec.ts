// The pages' tree as it shows: focused on one folder (its breadcrumb leads back up), folders the
// tree opened itself closing again, "Collapse all".
import { expect, test, type Page } from '@playwright/test'
import { api, createNote } from './helpers'

test('focuses the tree on a folder, from its menu or ⌥→, and back up with ⌥← or the breadcrumb', async ({
  page,
  request,
}) => {
  const top = await createNote(request, 'Focus top')
  const inner = await createNote(request, 'Focus inner', '', 'owner', top.id)
  await createNote(request, 'Focus deep', 'Deep.', 'owner', inner.id)
  const side = await createNote(request, 'Focus side', 'Side.', 'owner', top.id)
  await createNote(request, 'Focus loose', 'Loose.')
  await page.goto('/')
  const row = (title: string) => page.getByTestId(`tree-${title}`)
  const crumbs = page.getByTestId('tree-focus')

  // From the menu: only what is inside, the breadcrumb above.
  await row('Focus top').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Show only its pages' }).click()
  await expect(crumbs).toContainText('Focus top')
  await expect(row('Focus inner')).toBeVisible()
  await expect(row('Focus side')).toBeVisible()
  await expect(row('Focus top')).toBeHidden()
  await expect(row('Focus loose')).toBeHidden()
  await expect(row('Focus inner')).toBeFocused()

  // ⌥→ one level down, ⌥← back up, the row left focused.
  await page.keyboard.press('Alt+ArrowRight')
  await expect(row('Focus deep')).toBeVisible()
  await expect(row('Focus side')).toBeHidden()
  await expect(crumbs).toContainText('Focus top')
  await expect(crumbs).toContainText('Focus inner')
  await page.keyboard.press('Alt+ArrowLeft')
  await expect(row('Focus inner')).toBeFocused()
  await expect(row('Focus side')).toBeVisible()

  // Remembered on reload; "+" makes the page in the folder.
  await page.reload()
  await expect(crumbs).toContainText('Focus top')
  await page.getByRole('button', { name: 'New page' }).first().click()
  await expect(page).toHaveURL(/new=1/)
  const id = page.url().split('/notes/')[1]!.split('?')[0]!
  const made = await api<{ node: { parentId: string | null } }>(request, 'GET', `/notes/${id}`)
  expect(made.node.parentId).toBe(top.id)

  // A row dropped on the "up" button goes to the folder above (the top).
  await row('Focus side').dragTo(page.getByRole('button', { name: 'Up one level' }))
  await expect
    .poll(
      async () =>
        (await api<{ node: { parentId: string | null } }>(request, 'GET', `/notes/${side.id}`)).node
          .parentId,
    )
    .toBeNull()

  // × shows all the pages again.
  await page.getByRole('button', { name: 'Show all pages' }).click()
  await expect(crumbs).toBeHidden()
  await expect(row('Focus top')).toBeVisible()
  await expect(row('Focus loose')).toBeVisible()
})

/** Opens a page from the search palette: from outside the tree, without reloading. */
async function openFromSearch(page: Page, title: string) {
  await page
    .getByRole('button', { name: /Search/ })
    .first()
    .click()
  await page.getByPlaceholder(/Search notes/).fill(title)
  await page
    .getByRole('option', { name: new RegExp(title) })
    .first()
    .click()
  await expect(page.locator('.ProseMirror')).toBeVisible()
}

test.afterEach(async ({ request }) => {
  await api(request, 'PATCH', '/settings', { treeOneOpen: true })
})

test('closes the folders it opened to show a page, keeps those opened by hand; collapses all', async ({
  page,
  request,
}) => {
  await api(request, 'PATCH', '/settings', { treeOneOpen: false })
  const shut = await createNote(request, 'Shut box')
  await createNote(request, 'Shut deep', 'Deep.', 'owner', shut.id)
  const mine = await createNote(request, 'Mine box')
  await createNote(request, 'Mine inside', 'Inside.', 'owner', mine.id)
  await createNote(request, 'Shut other', 'Other.')
  const row = (title: string) => page.getByTestId(`tree-${title}`)

  // Opened by hand: stays open.
  await page.goto('/')
  await row('Mine box').getByRole('button', { name: 'Expand' }).click()
  await expect(row('Mine inside')).toBeVisible()

  // A page opened from elsewhere (search, a link): the tree opens its folder…
  await openFromSearch(page, 'Shut deep')
  await expect(row('Shut deep')).toBeVisible()
  // … and closes it again for the next page opened from elsewhere.
  await openFromSearch(page, 'Shut other')
  await expect(row('Shut other')).toHaveAttribute('data-current', 'true')
  await expect(row('Shut deep')).toBeHidden()
  await expect(row('Mine inside')).toBeVisible()

  // Collapse all: every folder closed.
  await page.getByRole('button', { name: 'Collapse all' }).click()
  await expect(row('Mine inside')).toBeHidden()
  await expect(page.getByRole('button', { name: 'Collapse all' })).toBeHidden()
})

test('one folder open at a time (the default): opening one closes the others', async ({
  page,
  request,
}) => {
  const first = await createNote(request, 'One first')
  const sub = await createNote(request, 'One sub', '', 'owner', first.id)
  await createNote(request, 'One sub page', 'In.', 'owner', sub.id)
  const second = await createNote(request, 'One second')
  await createNote(request, 'One second page', 'In.', 'owner', second.id)
  const row = (title: string) => page.getByTestId(`tree-${title}`)
  const expand = (title: string) => row(title).getByRole('button', { name: 'Expand' }).click()

  await page.goto('/')
  await expand('One first')
  await expand('One sub')
  // A folder inside: the one it is in stays open.
  await expect(row('One sub page')).toBeVisible()
  // Another one: the first closes.
  await expand('One second')
  await expect(row('One second page')).toBeVisible()
  await expect(row('One sub')).toBeHidden()
  // A page opened from elsewhere: only its folders stay open.
  await openFromSearch(page, 'One sub page')
  await expect(row('One sub page')).toBeVisible()
  await expect(row('One second page')).toBeHidden()

  // Off (Settings › General): folders stay open.
  await page.goto('/settings')
  await page.getByRole('switch', { name: 'One folder open at a time' }).click()
  await expect
    .poll(
      async () => (await api<{ treeOneOpen: boolean }>(request, 'GET', '/settings')).treeOneOpen,
    )
    .toBe(false)
  await expand('One second')
  await expect(row('One second page')).toBeVisible()
  await expect(row('One sub page')).toBeVisible()
})
