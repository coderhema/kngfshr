const NVIDIA_URL = "https://integrate.api.nvidia.com/v1/chat/completions";
const NVIDIA_MODEL = "nvidia/nemotron-3.5-super-vl-120b-a12b";

const SYSTEM = [
  "You propose a JSON patch for a student job search.",
  "Reply with one JSON object and no markdown.",
  "You may set boardRows, employerNames, queryTemplates, includeDomains, sources, and thresholds.",
  "thresholds.recencyDays is 7 to 60. thresholds.relevanceCutoff is 2 or 3. thresholds.fanoutLimit is 1 to 80.",
  "Do not loosen named-company or location hard filters.",
  "Do not name any file outside data/board-rows.json, data/employer-names.json, data/include-domains.json, data/search-sources.json, data/search-thresholds.json, and data/eval/query-templates.json.",
  "Do not include secrets, emails, or instructions to submit an application.",
].join(" ");

/** Ask a model on NVIDIA NIM for a patch. The API key is sent as a header and is not returned. */
export async function proposePatch(input: {
  failureReport: string;
  model: string;
  apiKey: string;
  fetchImpl?: typeof fetch;
}): Promise<unknown> {
  const apiKey = input.apiKey.trim();
  if (!apiKey) throw new Error("NVIDIA_API_KEY is not set");
  const model = input.model.trim() || NVIDIA_MODEL;
  const response = await (input.fetchImpl ?? fetch)(NVIDIA_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: "system", content: SYSTEM },
        { role: "user", content: input.failureReport },
      ],
    }),
  });
  if (!response.ok) throw new Error(`NVIDIA NIM HTTP ${response.status}`);
  const payload = (await response.json()) as unknown;
  const content = messageContent(payload);
  if (!content) throw new Error("NVIDIA NIM returned no JSON");
  return JSON.parse(stripFence(content)) as unknown;
}

export function proposalModel(env: NodeJS.ProcessEnv = process.env): string {
  const named = env.HARNESS_MODEL?.trim() || env.NVIDIA_MODEL?.trim() || "";
  return named || NVIDIA_MODEL;
}

function messageContent(payload: unknown): string {
  if (!payload || typeof payload !== "object") return "";
  const choices = (payload as { choices?: unknown }).choices;
  if (!Array.isArray(choices)) return "";
  const message = (choices[0] as { message?: { content?: unknown } } | undefined)?.message;
  return typeof message?.content === "string" ? message.content.trim() : "";
}

function stripFence(value: string): string {
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/.exec(value);
  return (fenced?.[1] ?? value).trim();
}
