# Quick Fix Grammar Changelog

## [Initial Version] - {PR_MERGE_DATE}

- Fix and Improve Text: fix spelling and grammar in place, with a `Fix only` / `Fix + Improve` level.
- Review Text: see suggested improvements one by one and apply only the ones you accept.
- Shorten Text: make the selected text more concise.
- Change Tone: Professional, Friendly, Casual, Confident, Direct; the last tone used is shown first.
- Translate Text: English to Romanian, any other language to English, or a configurable target language.
- A transient provider failure (network error, 429, 5xx) is retried once before an error is shown.
- `Fix + Improve` now also repairs awkward sentences and improves word choice.
- Default models are now `gpt-6-luna` (OpenAI, replacing the retired GPT-5 mini) and Claude Haiku 5.5 (Anthropic).
- Bring your own API key: OpenRouter (default, using GPT-6 Luna with Claude Haiku 5.5 as backup), OpenAI, Anthropic or any OpenAI-compatible endpoint.
