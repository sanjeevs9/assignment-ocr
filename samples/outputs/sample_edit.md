# Sample Output — Operator Edit + Patterns Learned

> Shows the same Case Fact Summary after a partner has marked it up. Three
> distinct, reusable patterns were applied. The system mined all three from
> the diff in a single `submitOperatorEdit` call.

## Edited draft (excerpt)

```diff
- **Plaintiff:** Hardman Industries, Inc. ...
+ **Our client:** Hardman Industries, Inc. ...
...
- Compensatory damages of not less than USD 42,000,000 ...
+ Compensatory damages of not less than **USD 42,000,000** ...
...
  ## Background Facts
  ...
+ ## Key Risks
+ - Statute of limitations exposure for any claim accruing prior to 2 February 2022.
+ - Potential conflict from Defendant Hardman's prior C-suite role at our client.
+ - Discovery scope likely to provoke a protective-order motion from Zane.
+
  ## Claims / Causes of Action
```

## Patterns mined (real output of `submitOperatorEdit`)

```json
{
  "diff": { "similarity": 0.911, "addedSentences": 4, "removedSentences": 2 },
  "patternsExtracted": [
    {
      "category": "phrasing",
      "rule": "Refer to the plaintiff as 'our client' rather than 'Plaintiff' in case fact summaries.",
      "examples": ["Plaintiff -> our client (multiple occurrences)"],
      "observations": 1
    },
    {
      "category": "style",
      "rule": "Bold every monetary amount (e.g., **USD 42,000,000**) so partners can scan numbers quickly.",
      "examples": ["USD 42,000,000 -> **USD 42,000,000**"],
      "observations": 1
    },
    {
      "category": "structure",
      "rule": "Insert a '## Key Risks' section after Background Facts in case fact summaries.",
      "examples": ["new section added between Background Facts and Claims"],
      "observations": 1
    }
  ]
}
```

## Active patterns now feeding the next draft

After this single edit the next time a `case_fact_summary` draft is requested,
the prompt builder injects the following rule block (grouped by category):

```
### PHRASING
1. (from prior edits, ×1) Refer to the plaintiff as 'our client' rather than 'Plaintiff' in case fact summaries.

### STYLE
2. (from prior edits, ×1) Bold every monetary amount (e.g., **USD 42,000,000**) so partners can scan numbers quickly.

### STRUCTURE
3. (from prior edits, ×1) Insert a '## Key Risks' section after Background Facts in case fact summaries.
```

A second edit that re-applies the same patterns *reinforces* (observations
becomes 2) rather than duplicating — fuzzy matching on rule text catches
"prefer X over Y" vs "use X not Y" rewrites of the same intent.
