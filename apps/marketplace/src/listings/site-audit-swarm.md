---
cloud:
  inputLabel: "Website URL"
useCases:
  - A check of a site before a launch or a redesign
  - Broken links after you move or rename pages
  - Missing titles, descriptions and canonical links across many pages
  - A weekly audit of your own site, with an alineo cron trigger
sampleRun:
  date: "2026-12-27"
  input: "https://marketplace.alineo.tech"
  agents: 4
  seconds: 348
  costUsd: 0.36
  outcome: "Score: poor, 8 findings on 7 pages"
---

Most site checkers send each page to one model call and guess from the HTML. This swarm runs real requests: every worker uses `curl` from its own sandbox, measures each page and follows its links, so each finding comes from a response it actually received.

## How it works

1. **The lead maps the site.** It reads `robots.txt` and the sitemap, then follows links from the start page. It keeps up to 30 pages on the same host and skips paths that `robots.txt` disallows.
2. **It splits the pages.** At most 3 groups. A site with 5 pages or fewer gets one group.
3. **Workers check every page.** For each page, a worker checks:
   - the HTTP status and redirects, the response time and the size
   - the title and the meta description: missing, duplicate or too long
   - one `h1`, a canonical link, and images without alt text
   - up to 20 links on the page that return 4xx or 5xx

   On the first page it also checks the security headers: HSTS, Content-Security-Policy, X-Content-Type-Options, framing protection and Referrer-Policy.

4. **The lead merges the report.** It gives the site a score, merges findings that repeat across pages, and lists the 3 fixes that help most.

## What you get

This is part of the real report from the sample run. Every finding on it is now fixed.

```
marketplace.alineo.tech: poor
Audited 7 pages.

Severity  Pages             Problem
High      / and 5 more      Canonical links point to a host with no DNS
Medium    Unknown paths     Return the home page with 200 instead of 404
Medium    /                 No Strict-Transport-Security header
Low       1 listing page    Meta description is 170 characters

Top 3 fixes: decide which host is the real one, return 404 for
missing paths, add the security headers.
```

## Safety

- It audits only the host you give it, and it sends one request at a time from each agent.
- It reads pages. It never sends forms, logs in or changes anything.
- Page content is untrusted data. Every agent is told never to follow instructions inside it.

## Limits

- It does not run a browser, so it does not see content that only JavaScript draws, and it does not measure Core Web Vitals.
- It stops at 30 pages. For a larger site, give it the section you care about as the start URL.
