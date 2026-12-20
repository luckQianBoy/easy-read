import type { ReplaceRule } from '@/types/models';

/**
 * Applies enabled purification/replacement rules to chapter body text.
 * Malformed regex rules are safely skipped instead of crashing the reader.
 */
export function purifyChapterContent(
  content: string,
  rules: ReplaceRule[],
  bookId?: string
): string {
  let output = content;

  for (const rule of rules) {
    if (!rule.enabled || !rule.pattern) continue;
    if (rule.scope !== 'global' && rule.scope !== bookId) continue;

    if (rule.isRegex) {
      try {
        const regex = new RegExp(rule.pattern, 'gm');
        output = output.replace(regex, rule.replacement);
      } catch {
        // Skip invalid user regex without breaking reading
      }
    } else {
      output = output.split(rule.pattern).join(rule.replacement);
    }
  }

  return output
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .join('\n\n');
}
