import type { ServerProviderSkill } from "@t3tools/contracts/server";
import { SKILL_MENTION_PATTERN } from "./composerInlineTokens.ts";

export type InlineSkill = Pick<ServerProviderSkill, "name" | "displayName">;

export function formatProviderSkillDisplayName(
  skill: Pick<ServerProviderSkill, "name"> & { readonly displayName?: string | null | undefined },
): string {
  return skill.displayName?.trim() || skill.name;
}

/** Every token the skill chip parser looks up, whether or not a skill has its name. */
export function* matchInlineSkillTokens(text: string) {
  for (const match of text.matchAll(SKILL_MENTION_PATTERN)) {
    const start = match.index + (match[1]?.length ?? 0);
    yield { start, end: match.index + match[0].length, name: match[2] ?? "" };
  }
}

/** For rendered text, whose code elements the caller skips. A backtick left in it is literal. */
export function* matchInlineSkills<Skill extends InlineSkill>(
  text: string,
  skills: readonly Skill[],
) {
  const byName = new Map<string, Skill | undefined>();
  for (const { start, end, name } of matchInlineSkillTokens(text)) {
    if (!byName.has(name)) {
      byName.set(
        name,
        skills.find((candidate) => candidate.name === name),
      );
    }
    const skill = byName.get(name);
    if (!skill) continue;
    yield { start, end, skill, rawText: `$${name}` };
  }
}
