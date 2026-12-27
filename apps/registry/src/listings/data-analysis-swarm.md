---
cloud:
  inputLabel: "Dataset URL, and your questions"
useCases:
  - Answering several questions about one dataset at the same time
  - A first look at a new dataset, before you build a dashboard on it
  - "Analysis you have to defend: every number comes with the code that made it"
  - A weekly report on an export, with an alineo cron trigger
sampleRun:
  date: "2026-12-27"
  input: "Our World in Data CO2 dataset, 3 questions"
  agents: 4
  seconds: 592
  costUsd: 1.09
  outcome: "3 answers, each with its code"
---

An analyst with one question writes one script. With five questions, the questions wait in a queue. This swarm profiles the data once, then gives each question to its own worker with pandas, and the lead writes one report where every number comes with the code that produced it.

## How it works

1. **The lead profiles the data.** It downloads the files, loads them with pandas, and notes the columns, types, row count, time range and missing values.
2. **It picks the questions.** If you ask questions, it uses yours. If not, it picks the 3 that a decision maker would ask first.
3. **Each worker answers one question.** It checks the columns it uses for missing values, duplicates and outliers, says how it handled them, and returns the answer, a small table, its caveats and the exact code it ran.
4. **The lead writes the report.** Key findings with numbers, one section per question, the code for each in a collapsed block, and a note on data quality. It uses only numbers that a worker's code produced.

## What you get

Part of the real report from the sample run, on the [Our World in Data CO2 dataset](https://github.com/owid/co2-data):

> **OWID CO2 data: 56,269 rows × 79 columns, 1750–2025**
>
> - **Biggest per-person cut:** among the 15 countries with at least 1% of world CO2, the United States cut the most from 2005 to 2025, by 6.21 t (−30%). Germany cut the most in percent terms (−35%).
> - **GDP and emissions:** across 164 countries in 2022, a 1% larger economy went with about 1.0% more CO2 (R² = 0.92).
> - **Growth without more CO2:** 44 of those 164 countries grew GDP while cutting CO2 between 2005 and 2022, including 8 of the 20 largest economies.

Each answer has a table, its caveats, such as how a different threshold or end year would change the ranking, and the pandas code that produced every number in it.

## Safety

- The data is untrusted. Every agent is told never to follow instructions inside it.
- It reads public URLs only. Keep private data out of the prompt unless you run the model and the sandbox where that data is allowed to go.

## Limits

- The data must fit in the sandbox memory, 1 GiB by default. For larger files, raise `resources.memory` in the spec, or give it a sample.
- It finds patterns, not causes. Treat a correlation in the report as a question to check, not an answer.
