/** The miner's YAML, written from the task table so that the two cannot drift apart. `npm run yaml` writes the file. */
import { MAX_LENGTH } from "./app.ts";
import { TASKS } from "./tasks.ts";

/** An example per intent, taken from the network's own definition where it gives one. */
export const EXAMPLES: Record<string, string> = {
  LANGUAGE_TRANSLATION_GENERAL: "Translate this sentence into French: 'Where is the nearest train station?'",
  SENTIMENT_ANALYSIS_GENERAL: "What's the sentiment of this review: 'The product broke after one day, terrible quality.'?",
  TEXT_CLASSIFICATION_GENERAL: "Classify this support ticket as billing, technical, or account issue: 'I can't log into my account.'",
  TEXT_SUMMARIZATION_GENERAL: "Summarize this: 'The council voted 7 to 2 on Tuesday to close the Elm Street bridge for repairs. Work starts in March and will take about five months. Buses will be diverted over Mill Road.'",
  KEYWORD_EXTRACTION_GENERAL: "Extract the keywords from this text: 'Solar panels and home batteries let households store cheap daytime power for the evening peak.'",
  ENTITY_EXTRACTION_GENERAL: "List the named entities in: 'Ada Okafor joined Siemens in Lagos on 3 March 2024.'",
  GRAMMAR_SPELL_CHECK_GENERAL: "Check the grammar and spelling: 'She dont have no idea wher the reciept is.'",
  CONTENT_EXTRACTION_GENERAL: "Here's a receipt: 'Blue Finch Cafe, 14 May 2026, latte 4.50, total 4.50', extract the merchant name, date, and total amount.",
  CONTENT_MODERATION_GENERAL: "Does this comment violate community guidelines: 'You're an idiot and should quit.'?",
  QUESTION_ANSWERING_GENERAL: "Who wrote the novel Things Fall Apart, and when was it first published?",
  CHAT_COMPLETION_GENERAL: "Why is the sky blue?",
  TEXT_GENERATION_GENERAL: "Write a short poem about autumn.",
  CONTRACT_OBLIGATION_AUDIT_GENERAL: "Extract every deliverable, due date and payment milestone from this contract: 'Vendor shall deliver the design report by 1 March 2026. Client shall pay USD 5,000 within 30 days of delivery.'",
  CUSTOMER_TICKET_RESOLUTION_GENERAL: "Here is a support thread: 'Customer: I was charged twice. Agent: I have refunded the second charge. Customer: Thanks, I see it.' Was the issue resolved, and did the agent follow refund policy?",
  LLM_OUTPUT_EVALUATION_GENERAL: "Rate this model answer for accuracy and hallucination: 'Prompt: When did the Berlin Wall fall? Answer: It fell in 1991 after a UN vote.'",
  TASK_EXECUTION_QUALITY_GENERAL: "Score this output against the task: 'Task: return three fruit names as a JSON array. Output: [\"apple\", \"pear\"]'",
  CODE_GENERATION_GENERAL: "Write a TypeScript function that returns the nth Fibonacci number without recursion.",
  CODE_REVIEW_GENERAL: "Review this code for maintainability: 'function f(a){var x=0;for(var i=0;i<a.length;i++){x=x+a[i].p*a[i].q};return x}'",
  SEMANTIC_SIMILARITY_GENERAL: "How similar are 'The cat sat on the mat.' and 'A cat was sitting on a rug.'?",
  LANGUAGE_GENERATION_GENERAL: "Explain how transformer-based language generation models decide the next word.",
  AGENT_TASK_GENERAL: "How does an AI agent decide when to call a tool versus answering directly?",
  TASK_COMPLETION_GENERAL: "Book me a flight to New York and then reserve a hotel near the airport for those dates.",
  CHATBOT_CONVERSATION_GENERAL: "I've been on hold twice today and my order still hasn't moved. I'm really fed up.",
};

const q = (s: string) => JSON.stringify(s);
const TYPES: Record<string, string> = { string: "string", number: "number", boolean: "boolean", array: "array", object: "object" };

export function yaml(only?: string): string {
  const tasks = only ? TASKS.filter((t) => t.intent === only) : TASKS;
  const one = only ? tasks[0]! : undefined;
  const how = (task: (typeof TASKS)[number], i: number) =>
    i ? task.params[i]!.description : `${task.params[0]!.description}. Pass the whole request verbatim, including any text it quotes; never shorten or summarise it.`;
  const properties = new Map<string, { type: string; description: string }>();
  for (const t of tasks)
    for (const [name, f] of Object.entries(t.fields)) if (!properties.has(name)) properties.set(name, f);
  const inputs = new Map<string, string>();
  for (const t of tasks) for (const p of t.params) if (!inputs.has(p.name)) inputs.set(p.name, p.description);

  return `version: "1"
kind: miner
id: 7310433
slug: quill
protocol: generic
name: Quill Text Desk
description: >
  ${one ? `${one.about} Google Gemini writes the answers, and when no model can answer you get a 503, never a stand-in answer.` : `Text work on whatever you send: translation, sentiment, classification, summaries, keywords, entities with character
  offsets, grammar with correction offsets, field extraction, moderation, question answering and writing, and more.
  Google Gemini writes the answers. Code then checks them against your text: offsets, corrections and quotations are
  found by code, an extracted field that is not in the text is null, and when no model can answer you get a 503, never
  a stand-in answer.`}
base_url: https://quill.up.railway.app

rate_limit_per_sec: 3
cache_ttl_sec: 0
circuit_threshold: 5
circuit_cooldown_seconds: 30

docs:
  website: https://quill.up.railway.app/

limitations:
  - code: MODEL_READER
    message: >
      What you send${one ? "" : " (and, for open questions, the encyclopedia passages read)"} goes to Google's Gemini API, which writes
      the answers. On Google's unpaid tier it may be used to improve its products and be read by human reviewers, so do
      not send personal or confidential information.${one ? "" : ` An open question without context is also sent to Wikipedia search,
      and a URL given to /extract is fetched.`}
  - code: SHARED_FREE_LIMIT
    message: the free model allowance is small and shared; when it is used up the answer is HTTP 503 with a Retry-After.
  - code: MODEL_JUDGEMENT
    message: ${one ? "a model can mistranslate, and a translation cannot be checked by code." : "a model can misjudge or mistranslate; code checks only what can be checked against the text. Code is not compiled or run, and no action is ever carried out."}
  - code: MAX_PARAM_LENGTH
    message: each parameter is read up to ${MAX_LENGTH} characters; longer ones are refused
    param: ${one ? one.params[0]!.name : "text"}
    property: length
    value_num: ${MAX_LENGTH}
    operator: lte

endpoints:
${tasks.map(
  (t) => `  - path: ${t.path}
    external_path: ${t.path}
    method: GET
    description: >
      ${t.intent}. ${t.about} Example: ${EXAMPLES[t.intent]}
    intents: [${t.intent}]
    params:
      query:
${[true, false]
  .map((required) => {
    const set = t.params.map((p, i) => ({ p, i })).filter(({ p }) => Boolean(p.required) === required);
    return set.length ? `        ${required ? "required" : "optional"}:\n${set.map(({ p, i }) => `          - name: ${p.name}\n            type: string\n            intents: ["*"]\n            description: ${q(how(t, i))}`).join("\n")}\n` : "";
  })
  .join("")}`,
).join("")}
input_schema:
  type: object
  properties:
${[...inputs].map(([name, description]) => `    ${name}:\n      type: string\n      description: ${q(description)}`).join("\n")}

output_schema:
  type: object
  required: [answer, brief, confidence, reason]
  properties:
    answer:
      type: string
      description: The result in words.
    brief:
      type: string
      description: One plain line of at most 80 characters.
    confidence:
      type: number
      description: A fixed heuristic for how far the answer could be checked, not a probability (classification reports the model's own).
    reason:
      type: string
      description: The grounds, or how the answer was checked.
${[...properties].filter(([n]) => n !== "reason").map(([name, f]) => `    ${name}:\n      type: ${TYPES[f.type]}\n      description: ${q(f.description)}`).join("\n")}

semantics:
  signal_mapping:
    label_field: answer
    confidence_field: confidence
    reason_field: reason
  supported_intents:
${tasks.map((t) => `    - ${t.intent}`).join("\n")}

intent_mapping:
${tasks.map(
  (t) => `  ${t.intent}:
    endpoint: ${t.path}
    input:
${t.params.map((p, i) => `      ${p.name}: { from: ${p.name}, how: ${q(how(t, i))} }`).join("\n")}
    output:
${["answer", "brief", "confidence", "reason", ...Object.keys(t.fields).filter((n) => n !== "reason")].map((n) => `      ${n}: { path: ${n} }`).join("\n")}
`,
).join("")}`;
}
