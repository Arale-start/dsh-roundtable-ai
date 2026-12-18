// Public surface of the core. Shells (the standalone dev server today, a DSH
// plugin later) import only from here.

export {
  COLORS,
  DEFAULT_PROVIDERS,
  LIMITS as ROSTER_LIMITS,
  addProvider,
  defaultRoster,
  describe,
  keyHintFor,
  normalizeRoster,
  removeProvider,
  selectProviders,
  updateProvider,
  validateProviderFields,
} from './roster.js'
export { canonicalEndpoint } from './endpoints.js'
export { LIMITS, ask, callProvider, normalizeUsage, sanitizeMessages } from './chat.js'
export { askStream, streamProvider } from './stream.js'
export {
  PROJECT_CONTEXT,
  PROJECT_LIMITS,
  assignTasks,
  historyText,
  normalizeCards,
  parsePlan,
  planWithLead,
  runProjectStream,
} from './project.js'
export { HISTORY_LIMITS, messagesForSeat, roundTableSystemPrompt } from './roundtable.js'
export { fetchModels, modelsUrlFor, parseModelList, parseModelCapacities } from './models.js'
export { CONFIG_VERSION, createConfigStore } from './config.js'
export { createApp, DEFAULT_PORT } from './server.js'
export {
  DSH_EXE,
  DSH_CLI,
  DSH_PROVIDER,
  parseHarnessLine,
  runHarnessAgent,
  summarizeHarnessEvents,
  writeModelPatch,
} from './harness.js'
export { matchCapacity, resolveCapacity, MODEL_CAPACITY_TABLE, DEFAULT_CAPACITY } from './model-capacity.js'
export { memoryPromptBlock, MEMORY_LIMITS } from './memory.js'
export { normalizeSkills, pickSkills, skillsByIds, skillsPromptBlock, SKILL_LIMITS, PRESET_SKILLS } from './skills.js'
