# Quill

A Telegraph miner for text work. Google Gemini writes the answers; code checks them against the text that was sent.

## What code does

- Entity, keyword and correction offsets are found in the supplied text (Unicode code points, end exclusive). The
  corrected text is built from them.
- Quotations must be in their source. An extracted field that is not in the text is null. A summary sentence with a
  figure the text lacks is removed.
- Supplied text is sent as data, apart from the instructions, which never change with it. That lowers the risk of
  prompt injection; it cannot remove it.
- One model call per question (more only if a model is limited or down), repeats from a cache, and HTTP 503 with
  `Retry-After` when no model can answer in time.

## Run

```
npm install
GEMINI_API_KEY=... npm start        # PORT defaults to 8080
npm test
npm run typecheck
npm run yaml                        # rewrites miners/quill.yaml from src/tasks.ts
npm run questions -- http://localhost:8080 [INTENT]
```

`GEMINI_MODELS` (comma separated) overrides `gemini-3.5-flash-lite,gemini-3.1-flash-lite`; `GEMINI_PER_MINUTE` (default 10, at most 11) caps this
process's calls a minute on each model. A question that finds the minute used up tries the other models, then queues for
the next free slot for up to 20 seconds, then gets a 503. An overloaded or unreachable model (5xx or network error) rests
for 2 seconds while the question tries again after 1, 2, 4 and 5 seconds, 6 calls at most. Answers are kept for an
hour. There is no daily counter: when Google says a day's limit is reached, that model rests for an hour. `miners/quill-start.yaml` declares translation alone, for a first registration.

## Data

What is sent goes to Google's Gemini API. On the unpaid tier Google may use it to improve its products and people may
read it, so do not send personal or confidential information. For `/answer` without a context the question is also sent
to Wikipedia's search. For `/extract` with a URL, that address is fetched. Queries and caller addresses are not logged.

MIT licence.
