import { test, expect } from '@grafana/plugin-e2e';

// A data source created by createDataSourceConfigPage has empty settings, so it starts in mock mode
// (data generated in the browser) and needs no mock server.

const saveAndTestButton = (page: import('@playwright/test').Page) =>
  page.getByRole('button', { name: /save (&|and) test/i });

test('smoke: config editor shows the developer and the source modes', async ({
  createDataSourceConfigPage,
  readProvisionedDataSource,
  page,
}) => {
  const ds = await readProvisionedDataSource({ fileName: 'datasources.yml' });
  await createDataSourceConfigPage({ type: ds.type });
  await expect(page.getByText('Developed by Meryem Esma Eröz')).toBeVisible();
  await expect(page.getByText('Mock (browser)')).toBeVisible();
  await expect(page.getByText('AutoTrack server')).toBeVisible();
});

test('"Save & test" succeeds in mock mode', async ({ createDataSourceConfigPage, readProvisionedDataSource, page }) => {
  const ds = await readProvisionedDataSource({ fileName: 'datasources.yml' });
  const configPage = await createDataSourceConfigPage({ type: ds.type });
  await saveAndTestButton(page).click();
  await expect(configPage).toHaveAlert('success', { hasText: 'Mock mode' });
});

test('"Save & test" explains the problem when the AutoTrack server cannot be reached', async ({
  createDataSourceConfigPage,
  readProvisionedDataSource,
  page,
}) => {
  const ds = await readProvisionedDataSource({ fileName: 'datasources.yml' });
  const configPage = await createDataSourceConfigPage({ type: ds.type });
  // Grafana's radio buttons ignore a click on their text; check the radio input itself.
  await page.getByRole('radio', { name: 'AutoTrack server' }).check({ force: true });
  await expect(page.getByPlaceholder('http://localhost:8080')).toBeVisible();
  // Nothing listens on port 9, so the connection is refused.
  await page.getByPlaceholder('http://localhost:8080').fill('http://localhost:9');
  await saveAndTestButton(page).click();
  await expect(configPage).toHaveAlert('error', { hasText: 'Cannot reach the AutoTrack server' });
});
