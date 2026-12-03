// Hugging Face Inference Providers (OpenAI-compatible router) as a drop-in for the WebLLM engine:
// same `engine.chat.completions.create({..., stream: true})` -> async iterator of chunks.
export const HF_URL = "https://router.huggingface.co/v1/chat/completions";
export const HF_TOKEN_PAGE = "https://huggingface.co/settings/tokens/new?ownUserPermissions=inference.serverless.write&tokenType=fineGrained";
export const CLOUD_MODELS = [
  { id: "Qwen/Qwen3.8-27B", label: "Qwen3.8 27B (recommended)" },
  { id: "zai-org/GLM-5.3-Flash", label: "GLM-5.3 Flash (fast)" },
  { id: "openai/gpt-oss-120b", label: "gpt-oss 120B" },
  { id: "moonshotai/Kimi-K3.1-Pro", label: "Kimi K3.1 Pro (smartest, uses more credits)" },
];

export function cloudError(status, body = "") {
  if (status === 401 || status === 403) return "Hugging Face rejected the token. Create one with the “Make calls to Inference Providers” permission and paste it in ⚙ Settings.";
  if (status === 402) return "Your free Hugging Face credits for this month are used up. Add credits on Hugging Face, or switch to “On this device” in ⚙ Settings.";
  if (status === 429) return "Hugging Face is rate-limiting requests. Wait a minute and try again.";
  if (status >= 500) return `Hugging Face is having trouble (${status}). Try again, or pick another model in ⚙ Settings.`;
  let msg = body; try { msg = JSON.parse(body)?.error?.message ?? JSON.parse(body)?.error ?? body; } catch {}
  return `Hugging Face error ${status}: ${String(msg).slice(0, 200)}`;
}

/** Parse an OpenAI-style SSE byte stream into chunk objects. */
export async function* sseChunks(body) {
  const reader = body.getReader(), dec = new TextDecoder(); let buf = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") return;
      try { yield JSON.parse(data); } catch { /* keep-alive or partial */ }
    }
  }
}

export function createCloudEngine({ token, model, fetchFn = globalThis.fetch?.bind(globalThis) }) {
  return {
    kind: "cloud", model,
    chat: { completions: { create: async ({ messages, temperature, top_p, max_tokens, stop }) => {
      const r = await fetchFn(HF_URL, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model, messages, stream: true, temperature, top_p, max_tokens, stop: stop?.slice(0, 4) }),
      });
      if (!r.ok) throw new Error(cloudError(r.status, await r.text().catch(() => "")));
      return sseChunks(r.body);
    } } },
  };
}
