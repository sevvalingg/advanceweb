import { test, expect } from '@grafana/plugin-e2e';

// Uses the provisioned mock-mode data source, so the tests do not depend on the mock server.
const MOCK_DS = { fileName: 'datasources.yml', name: 'telemetry (mock)' };

test('smoke: query editor shows the developer and the topic picker', async ({
  panelEditPage,
  readProvisionedDataSource,
}) => {
  const ds = await readProvisionedDataSource(MOCK_DS);
  await panelEditPage.datasource.set(ds.name);
  const row = panelEditPage.getQueryEditorRow('A');
  await expect(row.getByText('Developed by Meryem Esma Eröz')).toBeVisible();
  await expect(row.getByText('Topic')).toBeVisible();
});

test('default query returns the speed signal as a time series', async ({
  panelEditPage,
  readProvisionedDataSource,
}) => {
  const ds = await readProvisionedDataSource(MOCK_DS);
  await panelEditPage.datasource.set(ds.name);
  await panelEditPage.setVisualization('Table');
  await expect(panelEditPage.panel.fieldNames).toContainText(['Time', 'Speed']);
});
