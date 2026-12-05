import { PanelPlugin } from '@grafana/data';
import { SummaryOptions } from './types';
import { SummaryPanel } from './components/SummaryPanel';

export const plugin = new PanelPlugin<SummaryOptions>(SummaryPanel).setPanelOptions((builder) => {
  return builder
    .addBooleanSwitch({
      path: 'showState',
      name: 'Durum değişimlerini göster',
      description: 'Karar düğümünün durum değişimleri (DRIVE → STOP gibi), gerekçeleriyle',
      defaultValue: true,
      category: ['Olay türleri'],
    })
    .addBooleanSwitch({
      path: 'showLane',
      name: 'Şerit kayıplarını göster',
      description: 'En az 0,3 s süren şerit kayıpları, aralık olarak',
      defaultValue: true,
      category: ['Olay türleri'],
    })
    .addBooleanSwitch({
      path: 'showDetections',
      name: 'Tespitleri göster',
      description: 'Bir nesne sınıfının ilk görüldüğü anlar',
      defaultValue: true,
      category: ['Olay türleri'],
    })
    .addNumberInput({
      path: 'maxItems',
      name: 'Listelenecek olay sayısı',
      defaultValue: 8,
      settings: { min: 0, max: 50, integer: true },
    })
    .addNumberInput({
      path: 'zoomSeconds',
      name: 'Yakınlaşma (s)',
      description: 'Bir olaya tıklanınca öncesinde ve sonrasında gösterilecek süre',
      defaultValue: 10,
      settings: { min: 1, max: 600 },
    });
});
