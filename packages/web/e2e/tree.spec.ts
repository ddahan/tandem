// The pages' tree as it shows: focused on one folder (its breadcrumb leads back up), folders the
// tree opened itself closing again, "Collapse all".
import { expect, test } from '@playwright/test'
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

test('closes the folders it opened to show a page, keeps those opened by hand; collapses all', async ({
  page,
  request,
}) => {
  const shut = await createNote(request, 'Shut box')
  const deep = await createNote(request, 'Shut deep', 'Deep.', 'owner', shut.id)
  const mine = await createNote(request, 'Mine box')
  await createNote(request, 'Mine inside', 'Inside.', 'owner', mine.id)
  const other = await createNote(request, 'Shut other', 'Other.')
  const row = (title: string) => page.getByTestId(`tree-${title}`)

  // Opened by hand: stays open.
  await page.goto('/')
  await row('Mine box').getByRole('button', { name: 'Expand' }).click()
  await expect(row('Mine inside')).toBeVisible()

  // A page opened from elsewhere (a link, search): the tree opens its folder…
  await page.goto(`/notes/${deep.id}`)
  await expect(row('Shut deep')).toBeVisible()
  // … and closes it again for the next page opened from elsewhere.
  await page.goto(`/notes/${other.id}`)
  await expect(row('Shut other')).toHaveAttribute('data-current', 'true')
  await expect(row('Shut deep')).toBeHidden()
  await expect(row('Mine inside')).toBeVisible()

  // Collapse all: every folder closed.
  await page.getByRole('button', { name: 'Collapse all' }).click()
  await expect(row('Mine inside')).toBeHidden()
  await expect(page.getByRole('button', { name: 'Collapse all' })).toBeHidden()
})
