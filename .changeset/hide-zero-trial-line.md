---
"sonilo-cli": patch
---

`sonilo account` no longer prints a "Free trial: text-to-music 0/0 left" line
when the account has no free calls. The line is still printed for any service
that does have them. The JSON on stdout is unchanged.
