// Central configuration for LLM provider settings.
// All tunable parameters live here 
// Future phases can add per-tenant model overrides here.

export const LLM_PROVIDERS = {
  anthropic: {
    model: process.env.ANTHROPIC_MODEL || 'claude-sonnet-4-20250514',
    maxTokens: 300,
    // Anthropic uses top_p differently; temperature=0 is sufficient for determinism
    temperature: 0,
  },
  openai: {
    model: process.env.OPENAI_MODEL || 'gpt-4o',
    maxTokens: 300,
    temperature: 0,
    topP: 0.1,
  },
};

// Active provider is driven by env var — no code changes needed to switch
export const ACTIVE_PROVIDER = process.env.LLM_PROVIDER || 'anthropic';

export const getProviderConfig = () => {
  const config = LLM_PROVIDERS[ACTIVE_PROVIDER];
  if (!config) {
    throw new Error(
      `Unknown LLM_PROVIDER: "${ACTIVE_PROVIDER}". Valid values: ${Object.keys(LLM_PROVIDERS).join(', ')}`
    );
  }
  return config;
};
