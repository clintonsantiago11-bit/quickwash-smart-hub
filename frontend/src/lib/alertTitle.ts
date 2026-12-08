const alertTitles: Record<string, string> = {
  CAMERA_UNAVAILABLE: 'Camera unavailable',
  DEVICE_OFFLINE: 'Equipment offline',
  JAM_ERROR: 'Equipment jam',
  LOW_SOAP: 'Low soap',
  LOW_WATER: 'Low water',
  SYSTEM_ALERT: 'System alert',
};

export function alertTitle(type: string): string {
  return alertTitles[type] ?? type.toLowerCase().replaceAll('_', ' ').replace(/^./, letter => letter.toUpperCase());
}
