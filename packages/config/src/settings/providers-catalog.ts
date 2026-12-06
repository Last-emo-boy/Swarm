import type { ProviderDefinition } from "./types.js";

export function defaultProviderRegistry(): Record<string, ProviderDefinition> {
  return {
    openai: {
      id: "openai",
      name: "OpenAI",
      protocol: "openai-responses",
      baseURL: "https://api.openai.com/v1",
      modelListProtocol: "openai",
      modelListURL: "https://api.openai.com/v1/models",
      apiKeyEnv: "OPENAI_API_KEY",
      apiKeyRequired: true,
      auth: "bearer",
      models: {
        "gpt-5.5": { name: "GPT-5.5", default: true },
        "gpt-5.4": { name: "GPT-5.4" },
        "gpt-5.4-mini": { name: "GPT-5.4 Mini", small: true }
      }
    },
    anthropic: {
      id: "anthropic",
      name: "Anthropic",
      protocol: "anthropic-messages",
      baseURL: "https://api.anthropic.com/v1/messages",
      modelListProtocol: "anthropic",
      modelListURL: "https://api.anthropic.com/v1/models",
      apiKeyEnv: "ANTHROPIC_API_KEY",
      apiKeyRequired: true,
      auth: "x-api-key",
      headers: { "anthropic-version": "2023-06-01" },
      models: {
        "claude-sonnet-4-5": { name: "Claude Sonnet 4.5", default: true },
        "claude-haiku-4-5": { name: "Claude Haiku 4.5", small: true }
      }
    },
    gemini: {
      id: "gemini",
      name: "Google Gemini",
      protocol: "google-gemini",
      baseURL: "https://generativelanguage.googleapis.com/v1beta",
      modelListProtocol: "none",
      apiKeyEnv: "GEMINI_API_KEY",
      apiKeyRequired: true,
      auth: "query-key",
      models: {
        "gemini-2.5-pro": { name: "Gemini 2.5 Pro", default: true },
        "gemini-2.5-flash": { name: "Gemini 2.5 Flash", small: true }
      }
    },
    openrouter: {
      id: "openrouter",
      name: "OpenRouter",
      protocol: "openai-chat-completions",
      baseURL: "https://openrouter.ai/api/v1",
      modelListProtocol: "openai",
      modelListURL: "https://openrouter.ai/api/v1/models",
      apiKeyEnv: "OPENROUTER_API_KEY",
      apiKeyRequired: true,
      auth: "bearer",
      models: {
        "anthropic/claude-sonnet-4.5": { name: "Claude Sonnet 4.5" },
        "openai/gpt-5.1": { name: "GPT-5.1" },
        "google/gemini-2.5-pro": { name: "Gemini 2.5 Pro" }
      }
    },
    deepseek: {
      id: "deepseek",
      name: "DeepSeek",
      protocol: "openai-chat-completions",
      baseURL: "https://api.deepseek.com",
      apiKeyEnv: "DEEPSEEK_API_KEY",
      apiKeyRequired: true,
      auth: "bearer",
      models: {
        "deepseek-chat": { name: "DeepSeek Chat", default: true },
        "deepseek-reasoner": { name: "DeepSeek Reasoner" }
      }
    },
    xai: {
      id: "xai",
      name: "xAI",
      protocol: "openai-chat-completions",
      baseURL: "https://api.x.ai/v1",
      apiKeyEnv: "XAI_API_KEY",
      apiKeyRequired: true,
      auth: "bearer",
      models: {
        "grok-code-fast-1": { name: "Grok Code Fast 1", default: true },
        "grok-4": { name: "Grok 4" }
      }
    },
    groq: {
      id: "groq",
      name: "Groq",
      protocol: "openai-chat-completions",
      baseURL: "https://api.groq.com/openai/v1",
      apiKeyEnv: "GROQ_API_KEY",
      apiKeyRequired: true,
      auth: "bearer",
      models: {
        "qwen/qwen3-coder-480b-a35b-instruct": { name: "Qwen3 Coder 480B", default: true },
        "llama-3.3-70b-versatile": { name: "Llama 3.3 70B Versatile" }
      }
    },
    cerebras: {
      id: "cerebras",
      name: "Cerebras",
      protocol: "openai-chat-completions",
      baseURL: "https://api.cerebras.ai/v1",
      apiKeyEnv: "CEREBRAS_API_KEY",
      apiKeyRequired: true,
      auth: "bearer",
      models: {
        "qwen-3-coder-480b": { name: "Qwen 3 Coder 480B", default: true },
        "llama3.1-8b": { name: "Llama 3.1 8B" }
      }
    },
    together: {
      id: "together",
      name: "Together AI",
      protocol: "openai-chat-completions",
      baseURL: "https://api.together.xyz/v1",
      apiKeyEnv: "TOGETHER_API_KEY",
      apiKeyRequired: true,
      auth: "bearer",
      models: {
        "Qwen/Qwen3-Coder-480B-A35B-Instruct-FP8": { name: "Qwen3 Coder 480B", default: true },
        "meta-llama/Llama-3.3-70B-Instruct-Turbo": { name: "Llama 3.3 70B Turbo" }
      }
    },
    fireworks: {
      id: "fireworks",
      name: "Fireworks AI",
      protocol: "openai-chat-completions",
      baseURL: "https://api.fireworks.ai/inference/v1",
      apiKeyEnv: "FIREWORKS_API_KEY",
      apiKeyRequired: true,
      auth: "bearer",
      models: {
        "accounts/fireworks/models/qwen3-coder-480b-a35b-instruct": { name: "Qwen3 Coder 480B", default: true },
        "accounts/fireworks/models/llama-v3p3-70b-instruct": { name: "Llama 3.3 70B" }
      }
    },
    moonshot: {
      id: "moonshot",
      name: "Moonshot AI",
      protocol: "openai-chat-completions",
      baseURL: "https://api.moonshot.ai/v1",
      apiKeyEnv: "MOONSHOT_API_KEY",
      apiKeyRequired: true,
      auth: "bearer",
      models: {
        "kimi-k2-0711-preview": { name: "Kimi K2", default: true },
        "moonshot-v1-128k": { name: "Moonshot v1 128K" }
      }
    },
    "kimi-coding": {
      id: "kimi-coding",
      name: "Kimi Coding Plan",
      protocol: "openai-chat-completions",
      baseURL: "https://api.kimi.com/coding/v1",
      modelListProtocol: "openai",
      modelListURL: "https://api.kimi.com/coding/v1/models",
      apiKeyEnv: "KIMI_API_KEY",
      apiKeyRequired: true,
      auth: "bearer",
      models: {
        "kimi-for-coding": { name: "kimi-for-coding", default: true }
      }
    },
    mistral: {
      id: "mistral",
      name: "Mistral AI",
      protocol: "openai-chat-completions",
      baseURL: "https://api.mistral.ai/v1",
      apiKeyEnv: "MISTRAL_API_KEY",
      apiKeyRequired: true,
      auth: "bearer",
      models: {
        "codestral-latest": { name: "Codestral Latest", default: true },
        "mistral-large-latest": { name: "Mistral Large Latest" }
      }
    },
    siliconflow: {
      id: "siliconflow",
      name: "SiliconFlow",
      protocol: "openai-chat-completions",
      baseURL: "https://api.siliconflow.cn/v1",
      apiKeyEnv: "SILICONFLOW_API_KEY",
      apiKeyRequired: true,
      auth: "bearer",
      models: {
        "Qwen/Qwen3-Coder-480B-A35B-Instruct": { name: "Qwen3 Coder 480B", default: true },
        "deepseek-ai/DeepSeek-V3": { name: "DeepSeek V3" }
      }
    },
    dashscope: {
      id: "dashscope",
      name: "Alibaba DashScope",
      protocol: "openai-chat-completions",
      baseURL: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      apiKeyEnv: "DASHSCOPE_API_KEY",
      apiKeyRequired: true,
      auth: "bearer",
      models: {
        "qwen3-coder-plus": { name: "Qwen3 Coder Plus", default: true },
        "qwen-plus": { name: "Qwen Plus" }
      }
    },
    requesty: {
      id: "requesty",
      name: "Requesty",
      protocol: "openai-chat-completions",
      baseURL: "https://router.requesty.ai/v1",
      apiKeyEnv: "REQUESTY_API_KEY",
      apiKeyRequired: true,
      auth: "bearer",
      models: {}
    },
    helicone: {
      id: "helicone",
      name: "Helicone AI Gateway",
      protocol: "openai-chat-completions",
      baseURL: "https://ai-gateway.helicone.ai",
      apiKeyEnv: "HELICONE_API_KEY",
      apiKeyRequired: true,
      auth: "bearer",
      models: {}
    },
    ollama: {
      id: "ollama",
      name: "Ollama Local",
      protocol: "openai-chat-completions",
      baseURL: "http://127.0.0.1:11434/v1",
      apiKeyEnv: "OLLAMA_API_KEY",
      apiKeyRequired: false,
      auth: "none",
      models: {
        "qwen2.5-coder:latest": { name: "Qwen 2.5 Coder Local", default: true },
        "llama3.3:latest": { name: "Llama 3.3 Local" }
      }
    },
    lmstudio: {
      id: "lmstudio",
      name: "LM Studio Local",
      protocol: "openai-chat-completions",
      baseURL: "http://127.0.0.1:1234/v1",
      apiKeyEnv: "LMSTUDIO_API_KEY",
      apiKeyRequired: false,
      auth: "none",
      models: {}
    },
    vllm: {
      id: "vllm",
      name: "vLLM Local",
      protocol: "openai-chat-completions",
      baseURL: "http://127.0.0.1:8000/v1",
      apiKeyEnv: "VLLM_API_KEY",
      apiKeyRequired: false,
      auth: "none",
      models: {}
    },
    localai: {
      id: "localai",
      name: "LocalAI",
      protocol: "openai-chat-completions",
      baseURL: "http://127.0.0.1:8080/v1",
      apiKeyEnv: "LOCALAI_API_KEY",
      apiKeyRequired: false,
      auth: "none",
      models: {}
    }
  };
}
