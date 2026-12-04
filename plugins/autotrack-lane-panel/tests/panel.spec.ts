import { test, expect } from '@grafana/plugin-e2e';

// The provisioned dashboard shows three clips of the real 23 November track day (TestData "CSV content").
test('shows the developer name and the lane chart with real track data', async ({
  gotoDashboardPage,
  readProvisionedDashboard,
  page,
}) => {
  const dashboard = await readProvisionedDashboard({ fileName: 'dashboard.json' });
  await gotoDashboardPage(dashboard);
  await expect(page.getByTestId('lane-panel-developer').first()).toContainText('Developed by Şevval Boyraz');
  await expect(page.getByTestId('lane-chart').first()).toBeVisible();
  await expect(page.getByText(/yalnızca otonom sürüş/).first()).toBeVisible();
});

test('clicking the chart zooms in and "Tümünü göster" resets it', async ({
  gotoDashboardPage,
  readProvisionedDashboard,
  page,
}) => {
  const dashboard = await readProvisionedDashboard({ fileName: 'dashboard.json' });
  await gotoDashboardPage(dashboard);
  await page.getByTestId('lane-chart').first().click();
  const reset = page.getByRole('button', { name: /Tümünü göster/ }).first();
  await expect(reset).toBeVisible();
  await reset.click();
  await expect(page.getByRole('button', { name: /Tümünü göster/ })).toHaveCount(0);
});
