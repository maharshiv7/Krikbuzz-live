export const DEFAULT_LLM_TIMEOUT_MS = 1500;
export const MIN_FALLBACK_BUDGET_MS = 350;
export const DEFAULT_GROQ_MODEL = "openai/gpt-oss-20b";
export const DEFAULT_GEMINI_MODEL = "gemini-4-hydrogen";

export function resolveLlmConfigs(env = process.env) {
  const llmKey = env.LLM_API_KEY?.trim();
  const groqKey = env.GROQ_API_KEY?.trim();
  const geminiKey = env.GEMINI_API_KEY?.trim();

  const configs = [];

  if (llmKey) {
    const explicitProvider = env.LLM_PROVIDER?.trim().toLowerCase();
    let provider;
    if (explicitProvider === "groq" || explicitProvider === "gemini") {
      provider = explicitProvider;
    } else if (llmKey.startsWith("AIza") || llmKey.startsWith("AQ.")) {
      provider = "gemini";
    } else {
      provider = "groq";
    }
    configs.push({
      provider,
      apiKey: llmKey,
      model:
        env.LLM_MODEL?.trim() ||
        (provider === "groq"
          ? env.GROQ_MODEL?.trim() || DEFAULT_GROQ_MODEL
          : env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL),
    });
    return configs;
  }

  if (groqKey) {
    configs.push({
      provider: "groq",
      apiKey: groqKey,
      model: env.GROQ_MODEL?.trim() || DEFAULT_GROQ_MODEL,
    });
  }

  if (geminiKey) {
    configs.push({
      provider: "gemini",
      apiKey: geminiKey,
      model: env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL,
    });
  }

  if (env.LLM_PROVIDER?.trim().toLowerCase() === "gemini" && configs.length > 1) {
    configs.reverse();
  }

  return configs;
}

export function extractJsonObject(rawText) {
  if (!rawText || typeof rawText !== "string") {
    throw new Error("Empty LLM response");
  }
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  const match = cleaned.match(/\{[\s\S]*\}/);
  return JSON.parse(match ? match[0] : cleaned);
}

async function callSingleProvider({
  provider,
  apiKey,
  model,
  systemPrompt,
  userPrompt,
  timeoutMs,
  maxCompletionTokens = 150,
  maxOutputTokens = 256,
  reasoningEffort = "low",
  responseMimeType = "application/json",
  fetchImpl = fetch,
}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    if (provider === "groq") {
      const payload = {
        model,
        temperature: 0,
        max_completion_tokens: maxCompletionTokens,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
      };
      if (reasoningEffort && /gpt-oss|qwen/i.test(model)) {
        payload.reasoning_effort = reasoningEffort;
      }

      const response = await fetchImpl(
        "https://api.groq.com/openai/v1/chat/completions",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(payload),
          signal: controller.signal,
        }
      );

      if (!response.ok) {
        throw new Error(`Groq HTTP ${response.status}`);
      }
      const data = await response.json();
      const content = data?.choices?.[0]?.message?.content;
      if (!content || typeof content !== "string") {
        throw new Error("Empty Groq response");
      }
      return { rawText: content, provider, model };
    }

    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model
    )}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const generationConfig = {
      temperature: 0,
      maxOutputTokens,
    };
    if (responseMimeType) {
      generationConfig.responseMimeType = responseMimeType;
    }

    const response = await fetchImpl(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: systemPrompt }],
        },
        contents: [
          {
            role: "user",
            parts: [{ text: userPrompt }],
          },
        ],
        generationConfig,
      }),
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error(`Gemini HTTP ${response.status}`);
    }
    const data = await response.json();
    const content = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!content || typeof content !== "string") {
      throw new Error("Empty Gemini response");
    }
    return { rawText: content, provider, model };
  } finally {
    clearTimeout(timer);
  }
}

export async function runLlmWithFallback({
  systemPrompt,
  userPrompt,
  env = process.env,
  timeoutMs = Number(env?.LLM_TIMEOUT_MS || DEFAULT_LLM_TIMEOUT_MS),
  maxCompletionTokens = 150,
  maxOutputTokens = 256,
  reasoningEffort = "low",
  responseMimeType = "application/json",
  fetchImpl = fetch,
  customCall = null,
}) {
  const configs = resolveLlmConfigs(env);
  if (!customCall && configs.length === 0) {
    return null;
  }

  const deadlineMs = Date.now() + timeoutMs;

  const runWithRemainingBudget = async (fn) => {
    const remainingMs = deadlineMs - Date.now();
    if (remainingMs <= 0) {
      throw new Error("LLM budget exceeded");
    }
    let timer;
    try {
      return await Promise.race([
        fn(remainingMs),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("LLM timed out")), remainingMs);
        }),
      ]);
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
  };

  if (customCall) {
    return runWithRemainingBudget((remainingMs) =>
      customCall({ systemPrompt, userPrompt, timeoutMs: remainingMs })
    );
  }

  let lastError = null;
  for (let idx = 0; idx < configs.length; idx += 1) {
    const remainingMs = deadlineMs - Date.now();
    if (idx > 0 && remainingMs < MIN_FALLBACK_BUDGET_MS) {
      break;
    }
    try {
      const config = configs[idx];
      return await runWithRemainingBudget((budgetMs) =>
        callSingleProvider({
          ...config,
          systemPrompt,
          userPrompt,
          timeoutMs: budgetMs,
          maxCompletionTokens,
          maxOutputTokens,
          reasoningEffort,
          responseMimeType,
          fetchImpl,
        })
      );
    } catch (error) {
      lastError = error;
    }
  }

  throw lastError || new Error("All LLM providers failed");
}
