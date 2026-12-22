export interface AzureVoicePreset {
  id: string;
  label: string;
  desc: string;
  gender: 'female' | 'male';
  styles: string[];
}

export const AZURE_VOICE_PRESETS: AzureVoicePreset[] = [
  {
    id: 'zh-CN-XiaoxiaoNeural',
    label: '晓晓',
    desc: '温柔自然女声 · 网文人气首选',
    gender: 'female',
    styles: ['narration-relaxed', 'general', 'affectionate', 'gentle', 'cheerful', 'calm', 'sad', 'whispering'],
  },
  {
    id: 'zh-CN-YunxiNeural',
    label: '云希',
    desc: '阳光自然男声 · 小说旁白',
    gender: 'male',
    styles: ['narration-relaxed', 'general', 'cheerful', 'calm', 'serious', 'sad'],
  },
  {
    id: 'zh-CN-YunjianNeural',
    label: '云健',
    desc: '浑厚播音男声 · 玄幻/历史说书',
    gender: 'male',
    styles: ['narration-relaxed', 'general', 'serious', 'sports-commentary'],
  },
  {
    id: 'zh-CN-XiaoyiNeural',
    label: '晓伊',
    desc: '灵动清甜女声 · 都市言情',
    gender: 'female',
    styles: ['general', 'gentle', 'cheerful', 'affectionate', 'sad'],
  },
  {
    id: 'zh-CN-YunyangNeural',
    label: '云扬',
    desc: '沉稳专业男声 · 纪实/科幻',
    gender: 'male',
    styles: ['narration-professional', 'general', 'customerservice', 'newscast-casual'],
  },
  {
    id: 'zh-CN-YunxiaNeural',
    label: '云夏',
    desc: '清亮少年男声 · 轻小说/校园',
    gender: 'male',
    styles: ['general', 'cheerful', 'calm', 'sad'],
  },
  {
    id: 'zh-CN-liaoning-XiaobeiNeural',
    label: '晓北',
    desc: '东北方言女声 · 趣味听书',
    gender: 'female',
    styles: ['general'],
  },
  {
    id: 'zh-CN-shaanxi-XiaoniNeural',
    label: '晓妮',
    desc: '陕西方言女声 · 特色听书',
    gender: 'female',
    styles: ['general'],
  },
];

export const AZURE_STYLE_LABELS: Record<string, string> = {
  'narration-relaxed': '有声书旁白',
  'narration-professional': '专业播讲',
  general: '默认自然',
  affectionate: '深情温柔',
  gentle: '轻柔舒缓',
  cheerful: '轻松愉快',
  calm: '沉稳平静',
  serious: '严肃凝重',
  sad: '低沉伤感',
  whispering: '轻声耳语',
  'sports-commentary': '激昂解说',
  customerservice: '亲切自然',
  'newscast-casual': '随性播报',
};

export const AZURE_REGION_PRESETS = [
  { id: 'eastasia', label: '香港 (eastasia)', recommended: true },
  { id: 'japaneast', label: '日本东部 (japaneast)', recommended: true },
  { id: 'southeastasia', label: '新加坡 (southeastasia)', recommended: false },
  { id: 'eastus', label: '美国东部 (eastus)', recommended: false },
  { id: 'westus2', label: '美国西部 (westus2)', recommended: false },
] as const;

export function getAzureVoicePreset(voiceId: string): AzureVoicePreset {
  return (
    AZURE_VOICE_PRESETS.find((v) => v.id === voiceId) ?? AZURE_VOICE_PRESETS[0]
  );
}

export function resolveSupportedStyle(voiceId: string, requestedStyle: string): string {
  const preset = getAzureVoicePreset(voiceId);
  if (preset.styles.includes(requestedStyle)) return requestedStyle;
  return preset.styles[0] ?? 'general';
}

export function escapeSsmlXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function formatProsodyRate(rate: number): string {
  const clamped = Math.max(0.5, Math.min(2.5, rate));
  const pct = Math.round((clamped - 1.0) * 100);
  return `${pct >= 0 ? '+' : ''}${pct}%`;
}

export function buildAzureTtsEndpoint(region: string): string {
  const clean = region.trim().toLowerCase().replace(/[^a-z0-9-]/g, '');
  return `https://${clean || 'eastasia'}.tts.speech.microsoft.com/cognitiveservices/v1`;
}

export function buildAzureSsml(params: {
  text: string;
  voice: string;
  style?: string;
  rate?: number;
}): string {
  const voice = params.voice.trim() || 'zh-CN-XiaoxiaoNeural';
  const style = resolveSupportedStyle(voice, params.style || 'general');
  const rateStr = formatProsodyRate(params.rate ?? 1.0);
  const safeText = escapeSsmlXml(params.text);
  const inner = `<prosody rate='${rateStr}'>${safeText}</prosody>`;
  const content =
    style && style !== 'general'
      ? `<mstts:express-as style='${style}'>${inner}</mstts:express-as>`
      : inner;

  return `<speak version='1.0' xml:lang='zh-CN' xmlns='http://www.w3.org/2001/10/synthesis' xmlns:mstts='https://www.w3.org/2001/mstts'><voice name='${voice}'>${content}</voice></speak>`;
}
