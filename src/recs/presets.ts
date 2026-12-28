export const PRESET_LIMITS = {
  maxPresetsPerUser: 30,
  maxNameLength: 60,
  maxPresetIdLength: 100,
} as const;

export interface CriteriaPreset {
  id: string;
  name: string;
  criteria: string;
  createdAt: string;
  updatedAt: string;
}
