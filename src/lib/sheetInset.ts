import { Platform } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

/**
 * Bottom space for a sheet that sits on the screen's bottom edge.
 * Android draws the app behind its navigation bar, and the three-button bar is
 * 48 tall, so a fixed space can leave the sheet's last button under it.
 * On iPhone this is the sheet's own fixed space, unchanged.
 */
export function useSheetBottom(base: number): number {
  const insets = useSafeAreaInsets();
  return Platform.OS === 'android' ? Math.max(base, insets.bottom + 16) : base;
}
