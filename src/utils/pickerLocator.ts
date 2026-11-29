import { filterStyles, getLayoutsForKind } from './promptEngine';
import type { ColorPaletteItem, LayoutItem, PurposeKind, StyleItem } from '../types';

export type PickerSlotKind = 'layout' | 'style' | 'color';
export type PickerStyleTab = 'recommended' | 'all' | 'favorites' | 'recent';

export interface PickerLocateResult {
  styleTab: PickerStyleTab;
  page: number;
  index: number;
  found: boolean;
}

export function locateSelectedPickerPosition(params: {
  slot: PickerSlotKind;
  selectedId: string;
  kind: PurposeKind;
  styles: StyleItem[];
  layouts: LayoutItem[];
  colors: ColorPaletteItem[];
  pageSize: number;
}): PickerLocateResult {
  const { slot, selectedId, kind, styles, layouts, colors, pageSize } = params;
  const safePageSize = Math.max(1, Math.floor(pageSize));
  const cleanId = selectedId.trim();

  if (!cleanId) {
    return { styleTab: 'recommended', page: 0, index: -1, found: false };
  }

  if (slot === 'style') {
    const recommendedList = filterStyles(styles, {
      category: 'all',
      sceneKind: kind,
      query: '',
    });
    const recIdx = recommendedList.findIndex((s) => s.id === cleanId);
    if (recIdx >= 0) {
      return {
        styleTab: 'recommended',
        page: Math.floor(recIdx / safePageSize),
        index: recIdx,
        found: true,
      };
    }

    const allList = filterStyles(styles, {
      category: 'all',
      sceneKind: 'all',
      query: '',
    });
    const allIdx = allList.findIndex((s) => s.id === cleanId);
    if (allIdx >= 0) {
      return {
        styleTab: 'all',
        page: Math.floor(allIdx / safePageSize),
        index: allIdx,
        found: true,
      };
    }

    return { styleTab: 'recommended', page: 0, index: -1, found: false };
  }

  if (slot === 'layout') {
    const layoutList = getLayoutsForKind(kind, layouts);
    const idx = layoutList.findIndex((item) => item.id === cleanId);
    if (idx >= 0) {
      return {
        styleTab: 'recommended',
        page: Math.floor(idx / safePageSize),
        index: idx,
        found: true,
      };
    }
    return { styleTab: 'recommended', page: 0, index: -1, found: false };
  }

  const colorIdx = colors.findIndex((c) => c.id === cleanId);
  if (colorIdx >= 0) {
    return {
      styleTab: 'recommended',
      page: Math.floor(colorIdx / safePageSize),
      index: colorIdx,
      found: true,
    };
  }
  return { styleTab: 'recommended', page: 0, index: -1, found: false };
}
