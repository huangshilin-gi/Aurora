import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { GenerateImageInput } from './types';
import {
  characterThreeViewPresetId, continuousStoryboardPresetId, faceThreeViewPresetId, isPromptSkillPreset, multiAngleGridPresetId, productThreeViewPresetId, sceneTopViewPresetId,
  type PromptSkillPresetId,
} from './presets';

const skillPaths = {
  [sceneTopViewPresetId]: join(process.cwd(), 'src', 'all-skills', 'scene-top-view.md'),
  [continuousStoryboardPresetId]: join(process.cwd(), 'src', 'all-skills', 'continuous-storyboard.md'),
  [multiAngleGridPresetId]: join(process.cwd(), 'src', 'all-skills', 'multi-angle-grid.md'),
  [characterThreeViewPresetId]: join(process.cwd(), 'src', 'all-skills', 'character-three-view.md'),
  [faceThreeViewPresetId]: join(process.cwd(), 'src', 'all-skills', 'face-three-view.md'),
  [productThreeViewPresetId]: join(process.cwd(), 'src', 'all-skills', 'product-three-view.md'),
} satisfies Record<PromptSkillPresetId, string>;

export async function applyImagePresetSkill(input: GenerateImageInput): Promise<GenerateImageInput> {
  if (!isPromptSkillPreset(input.imagePresetId)) return input;
  const skill = (await readFile(skillPaths[input.imagePresetId], 'utf8')).trim();
  if (!skill) throw new Error('图片预设 Skill 内容为空。');
  const userPromptSlotCount = skill.split('{USER_EXTRA}').length - 1;
  if (userPromptSlotCount !== 1) throw new Error('图片预设必须且只能包含一个用户提示词位置。');
  return { ...input, prompt: skill.replace('{USER_EXTRA}', input.prompt) };
}
