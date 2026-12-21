import * as Speech from 'expo-speech';

export interface SystemVoiceOption {
  identifier: string;
  name: string;
  language: string;
  isEnhanced: boolean;
}

export function isUsableSystemVoiceId(identifier: string | null | undefined): boolean {
  if (!identifier) return false;
  // iOS reports `super-compact` catalog voices that throw InvalidVoiceException in AVSpeechSynthesisVoice(identifier:)
  if (/super-compact/i.test(identifier)) return false;
  return true;
}

/**
 * Loads usable Chinese system voices on iOS/Android/Web, filtering out iOS
 * `super-compact` identifiers that cannot be instantiated by `AVSpeechSynthesisVoice`.
 * Always prepends a safe "系统默认" option (identifier = '') that relies on `language: 'zh-CN'`.
 */
export async function loadUsableChineseSystemVoices(): Promise<SystemVoiceOption[]> {
  const defaultOption: SystemVoiceOption = {
    identifier: '',
    name: '系统默认',
    language: 'zh-CN',
    isEnhanced: false,
  };

  try {
    const voices = await Speech.getAvailableVoicesAsync();
    const seen = new Set<string>();
    const zh = voices
      .filter((v) => /^zh/i.test(v.language || '') && isUsableSystemVoiceId(v.identifier))
      .filter((v) => {
        if (seen.has(v.identifier)) return false;
        seen.add(v.identifier);
        return true;
      })
      .map((v) => ({
        identifier: v.identifier,
        name: v.name || v.identifier,
        language: v.language || 'zh-CN',
        isEnhanced:
          v.quality === Speech.VoiceQuality.Enhanced ||
          /enhanced|premium|siri/i.test(`${v.identifier} ${v.name}`),
      }))
      .sort((a, b) => {
        const aCn = /^zh[-_]cn/i.test(a.language) ? 1 : 0;
        const bCn = /^zh[-_]cn/i.test(b.language) ? 1 : 0;
        if (bCn !== aCn) return bCn - aCn;
        return Number(b.isEnhanced) - Number(a.isEnhanced);
      });

    return [defaultOption, ...zh];
  } catch {
    return [defaultOption];
  }
}
