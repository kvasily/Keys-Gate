// Character encodings a session can use for what it sends and receives. UTF-8 is the default.
// Only encodings that keep ASCII as-is are offered, so escape sequences still work.

export interface EncodingChoice {
  id: string;
  label: string;
}

export const DEFAULT_ENCODING = 'utf-8';

export const ENCODINGS: EncodingChoice[] = [
  { id: 'utf-8', label: 'UTF-8' },
  { id: 'iso-8859-1', label: 'Western (ISO-8859-1, Latin-1)' },
  { id: 'iso-8859-15', label: 'Western with euro (ISO-8859-15)' },
  { id: 'windows-1252', label: 'Western (Windows-1252)' },
  { id: 'iso-8859-2', label: 'Central European (ISO-8859-2)' },
  { id: 'windows-1250', label: 'Central European (Windows-1250)' },
  { id: 'iso-8859-5', label: 'Cyrillic (ISO-8859-5)' },
  { id: 'windows-1251', label: 'Cyrillic (Windows-1251)' },
  { id: 'koi8-r', label: 'Cyrillic (KOI8-R)' },
  { id: 'koi8-u', label: 'Ukrainian (KOI8-U)' },
  { id: 'cp866', label: 'Cyrillic DOS (CP866)' },
  { id: 'iso-8859-7', label: 'Greek (ISO-8859-7)' },
  { id: 'windows-1253', label: 'Greek (Windows-1253)' },
  { id: 'iso-8859-9', label: 'Turkish (ISO-8859-9)' },
  { id: 'windows-1254', label: 'Turkish (Windows-1254)' },
  { id: 'iso-8859-8', label: 'Hebrew (ISO-8859-8)' },
  { id: 'windows-1255', label: 'Hebrew (Windows-1255)' },
  { id: 'iso-8859-6', label: 'Arabic (ISO-8859-6)' },
  { id: 'windows-1256', label: 'Arabic (Windows-1256)' },
  { id: 'iso-8859-4', label: 'Baltic (ISO-8859-4)' },
  { id: 'windows-1257', label: 'Baltic (Windows-1257)' },
  { id: 'windows-1258', label: 'Vietnamese (Windows-1258)' },
  { id: 'windows-874', label: 'Thai (Windows-874)' },
  { id: 'cp437', label: 'DOS US (CP437, box drawing)' },
  { id: 'cp850', label: 'DOS Western (CP850)' },
  { id: 'shift_jis', label: 'Japanese (Shift JIS)' },
  { id: 'euc-jp', label: 'Japanese (EUC-JP)' },
  { id: 'euc-kr', label: 'Korean (EUC-KR)' },
  { id: 'gbk', label: 'Chinese Simplified (GBK)' },
  { id: 'gb18030', label: 'Chinese Simplified (GB18030)' },
  { id: 'big5', label: 'Chinese Traditional (Big5)' },
];

export function isDefaultEncoding(id: string | undefined): boolean {
  return !id || id.toLowerCase().replace(/[^a-z0-9]/g, '') === 'utf8';
}
