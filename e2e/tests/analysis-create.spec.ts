import { expect, Locator, Page, Request, test } from '@playwright/test';
import { browsePages, openBrowsePage } from './browse-pages';
import { login, requireCredentials, waitForSpinner, watchChanges } from './helpers';

// Analysis › New Analysis (the Create Analysis dialog). Read-only: SaveAnalysis.gx is answered in the
// browser with an INVALID reply and never reaches the server, and each test leaves with Cancel.

const analysisMain = (page: Page) => page.getByRole('region', { name: 'Browse analysis' });

interface CreateAnalysis {
  form: Locator;
  group: Locator;
  analysisGroup: Locator;
  name: Locator;
  organism: Locator;
  visibility: Locator;
  /** The Genome Build(s) multi-select: a type-to-filter box and a list. */
  builds: Locator;
  save: Locator;
  cancel: Locator;
  /** SaveAnalysis.gx calls the browser answered (and so kept from the server). */
  saves: Request[];
}

/** Selects the first lab in the Analysis tree and opens New Analysis from the toolbar. */
async function openCreateAnalysis(page: Page): Promise<CreateAnalysis> {
  const saves: Request[] = [];
  await page.route('**/SaveAnalysis.gx*', async route => {
    saves.push(route.request());
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ result: 'INVALID', message: 'e2e: not saved' }) });
  });
  await login(page);
  await openBrowsePage(page, browsePages[1]);
  const main = analysisMain(page);
  // New Analysis stays off until a lab, group or analysis is selected; the first node is a lab.
  const lab = main.getByRole('tree', { name: 'Analysis groups and analyses' }).getByRole('treeitem').first();
  await lab.click();
  await waitForSpinner(page);
  // The lab overview has a New Analysis button of its own; use the toolbar's.
  await main.getByRole('toolbar', { name: 'Analysis actions' })
    .getByRole('button', { name: 'Create new analysis', exact: true }).click();
  await waitForSpinner(page);

  const form = page.getByRole('form', { name: 'Create analysis form' });
  await expect(form).toBeVisible();
  // Save and Cancel belong to the outer dialog container.
  const container = page.getByRole('dialog').filter({ has: form }).first();
  return {
    form,
    group: form.getByRole('combobox', { name: 'Group', exact: true }),
    analysisGroup: form.getByRole('combobox', { name: 'Analysis Group', exact: true }),
    name: form.getByRole('textbox', { name: 'Analysis Name', exact: true }),
    organism: form.getByRole('combobox', { name: 'Organism', exact: true }),
    visibility: form.getByRole('combobox', { name: 'Visibility', exact: true }),
    builds: form.getByRole('group').filter({ has: page.getByRole('listbox') }),
    save: container.getByRole('button', { name: 'Save', exact: true }),
    cancel: container.getByRole('button', { name: 'Cancel', exact: true }),
    saves,
  };
}

/** Lists a drop-down's real options (not "None" or "Loading..."), then closes it. */
async function optionsOf(page: Page, box: Locator): Promise<string[]> {
  await box.click();
  const real = page.getByRole('option').filter({ hasNotText: /^\s*(None|Loading\.\.\.)\s*$/ });
  await real.first().waitFor({ timeout: 15_000 }).catch(() => {});
  const texts = (await real.allInnerTexts()).map(t => t.trim());
  await page.keyboard.press('Escape');
  return texts;
}

/** Types into a custom-combo-box to narrow its (often long) list and picks the exact option. */
async function pick(page: Page, box: Locator, text: string): Promise<void> {
  await box.fill(text);
  await page.getByRole('option', { name: text, exact: true }).first().click();
  await expect(box).toHaveValue(text);
}

/** Picks the first analysis group the selected lab has; skips the test if it has none. */
async function pickFirstAnalysisGroup(page: Page, d: CreateAnalysis): Promise<string> {
  const groups = await optionsOf(page, d.analysisGroup);
  test.skip(!groups.length, 'the selected lab has no analysis groups');
  await pick(page, d.analysisGroup, groups[0]);
  return groups[0];
}

/** Fills everything but the genome builds. */
async function fillRequired(page: Page, d: CreateAnalysis, organism?: string): Promise<void> {
  if (await d.analysisGroup.isVisible() && !(await d.analysisGroup.inputValue())) {
    await pickFirstAnalysisGroup(page, d);
  }
  await d.name.fill(`e2e-never-saved-${Date.now()}`);
  if (organism) {
    await pick(page, d.organism, organism);
  } else if (!(await d.organism.inputValue())) {
    await pick(page, d.organism, (await optionsOf(page, d.organism))[0]);
  }
  await pick(page, d.visibility, (await optionsOf(page, d.visibility))[0]);
}

/** Opens the Genome Build(s) list and returns the options it offers (left open). */
async function openBuildList(page: Page, d: CreateAnalysis): Promise<Locator> {
  await d.builds.getByRole('listbox').click();
  const options = page.getByRole('option').filter({ hasNotText: /^\s*(None|Loading\.\.\.)\s*$/ });
  await options.first().waitFor();
  return options;
}

test.beforeEach(() => {
  requireCredentials();
});

test('New Analysis opens for the selected lab, with Save off until the form is complete', async ({ page }) => {
  const changes = watchChanges(page);
  const d = await openCreateAnalysis(page);

  await expect(d.group, 'the lab selected in the tree').not.toHaveValue('');
  await expect(d.name).toHaveValue('');
  await expect(d.save).toBeDisabled();

  await pickFirstAnalysisGroup(page, d);
  await expect(d.save).toBeDisabled();
  await d.name.fill(`e2e-never-saved-${Date.now()}`);
  await expect(d.save).toBeDisabled();
  await pick(page, d.organism, (await optionsOf(page, d.organism))[0]);
  await expect(d.save, 'Visibility is still missing').toBeDisabled();
  await pick(page, d.visibility, (await optionsOf(page, d.visibility))[0]);
  await expect(d.save).toBeEnabled();

  // An emptied name turns Save off again and says why.
  await d.name.fill('');
  await d.name.blur();
  await expect(d.save).toBeDisabled();
  await expect(d.form.getByRole('alert').filter({ hasText: 'Analysis Name is required' })).toBeVisible();

  await d.cancel.click();
  await expect(d.form).toBeHidden();
  expect(d.saves.map(r => r.url())).toEqual([]);
  expect(changes.map(r => r.url())).toEqual([]);
});

test('"New..." swaps the analysis group picker for a required new group name, and back', async ({ page }) => {
  const d = await openCreateAnalysis(page);
  const newGroupName = d.form.getByRole('textbox', { name: 'New Analysis Group Name', exact: true });

  await expect(d.analysisGroup).toBeVisible();
  await expect(newGroupName).toBeHidden();

  await d.form.getByRole('button', { name: 'Create new analysis group', exact: true }).click();
  await expect(d.analysisGroup).toBeHidden();
  await expect(newGroupName).toBeVisible();

  await fillRequired(page, d);
  await expect(d.save, 'the new group still needs a name').toBeDisabled();
  await newGroupName.fill(`e2e-never-saved-group-${Date.now()}`);
  await expect(d.save).toBeEnabled();

  // Back to choosing an existing group, which starts empty again.
  await d.form.getByRole('button', { name: 'Create new analysis group', exact: true }).click();
  await expect(newGroupName).toBeHidden();
  await expect(d.analysisGroup).toHaveValue('');
  await expect(d.save).toBeDisabled();

  await d.cancel.click();
  expect(d.saves.map(r => r.url())).toEqual([]);
});

test('switching the lab clears the chosen analysis group, and the message names the field', async ({ page }) => {
  const d = await openCreateAnalysis(page);
  const labs = await optionsOf(page, d.group);
  const current = await d.group.inputValue();
  const otherLab = labs.find(l => l !== current);
  test.skip(!otherLab, 'this user can create analyses in only one lab');

  await pickFirstAnalysisGroup(page, d);
  await pick(page, d.group, otherLab!);
  await waitForSpinner(page);

  await expect(d.analysisGroup, 'a group of the previous lab must not stay chosen').toHaveValue('');
  await expect(d.save).toBeDisabled();
  // The message used to be built from the placeholder, which here is "...": "... is required".
  const message = d.form.getByRole('alert').filter({ hasText: /is required/ });
  await expect(message).toHaveText('Analysis Group is required');

  await d.cancel.click();
  expect(d.saves.map(r => r.url())).toEqual([]);
});

test('Genome Build(s) is named for screen readers', async ({ page }) => {
  const d = await openCreateAnalysis(page);
  // Its filter box used to be named just "filter" and its list had no name at all.
  await expect(d.builds.getByRole('combobox')).toHaveAccessibleName(/Genome Build/);
  await expect(d.builds.getByRole('listbox')).toHaveAccessibleName(/Genome Build/);
  await d.cancel.click();
});

test('genome builds are the chosen organism\'s, and switching organism drops builds already picked', async ({ page }) => {
  const d = await openCreateAnalysis(page);
  const organisms = await optionsOf(page, d.organism);
  test.skip(!organisms.includes('Human') || !organisms.includes('Mouse'), 'needs the Human and Mouse organisms');

  await pick(page, d.organism, 'Human');
  const humanBuilds = await openBuildList(page, d);
  const names = (await humanBuilds.allInnerTexts()).map(t => t.trim());
  test.skip(!names.length, 'Human has no active genome builds here');
  for (const name of names) {
    expect(name, 'only human builds are offered for Human').toMatch(/H_sapiens|^hg\d/);
  }
  await humanBuilds.first().click();
  await page.keyboard.press('Escape');

  await fillRequired(page, d, 'Mouse');
  const mouseBuilds = await openBuildList(page, d);
  for (const name of (await mouseBuilds.allInnerTexts()).map(t => t.trim())) {
    expect(name, 'only mouse builds are offered for Mouse').toMatch(/M_musculus|^mm\d/);
  }
  await page.keyboard.press('Escape');

  // With the human build dropped, Save has no genome build and asks first. Before the fix the
  // human build was still chosen (unseen) and was saved with the mouse analysis.
  await d.save.click();
  const warning = page.getByRole('alertdialog').filter({ hasText: 'A genome build has not been specified' });
  const sent = d.saves.length ? decodeURIComponent(d.saves[0].postData() || '') : '';
  expect(sent, 'Save sent a genome build of the previous organism').not.toMatch(/H_sapiens/);
  await expect(warning).toBeVisible();
  await warning.getByRole('button', { name: 'No', exact: true }).click();
  await d.cancel.click();
  expect(d.saves.map(r => r.url())).toEqual([]);
});

test('Save without a genome build asks first, and No saves nothing', async ({ page }) => {
  const d = await openCreateAnalysis(page);
  await fillRequired(page, d);
  await expect(d.save).toBeEnabled();

  await d.save.click();
  const warning = page.getByRole('alertdialog').filter({ hasText: 'A genome build has not been specified' });
  await expect(warning).toBeVisible();
  await warning.getByRole('button', { name: 'No', exact: true }).click();
  await expect(warning).toBeHidden();
  await expect(d.form, 'No goes back to the form').toBeVisible();
  expect(d.saves.map(r => r.url())).toEqual([]);

  await d.cancel.click();
  await expect(d.form).toBeHidden();
});
